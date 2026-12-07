import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { getDb } from '@/lib/db';
import { supabaseServer } from '@/lib/supabase/server';
import { isOpenAccess, OPEN_USER_ID } from './open';
import { AccessError, assertCan, defaultAccess, type AppUser, type Level, type Module, type Role } from './permissions';

/** The signed-in application user (profile + module grants), or null. Cached per request. */
export const getCurrentUser = cache(async (): Promise<AppUser | null> => {
  if (isOpenAccess()) return { id: OPEN_USER_ID, email: 'open@parage.local', fullName: 'Parage Ops', role: 'super_admin', active: true, access: defaultAccess('super_admin') };
  if (process.env.PARAGE_DEV_AUTH === '1' && process.env.NODE_ENV !== 'production') {
    // development only: fixed Super Admin so the app can be explored without Supabase Auth
    return { id: '00000000-0000-0000-0000-00000000dev0'.replace('dev0', '0001'), email: 'dev@local', fullName: 'Local developer', role: 'super_admin', active: true, access: defaultAccess('super_admin') };
  }
  const sb = await supabaseServer();
  const { data } = await sb.auth.getUser();
  const au = data.user;
  if (!au?.email) return null;
  const db = getDb();
  let rows = await db.query<{ id: string; email: string; full_name: string | null; role: Role; active: boolean }>(
    `select id, email, full_name, role, active from profiles where id = $1::uuid`, [au.id]);
  if (!rows.length) {
    // First person ever to sign in becomes Super Admin. Everyone else must be created from the Users page.
    const created = await db.tx(au.id, async tx => {
      const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from profiles`);
      if (n > 0) return null;
      await tx.query(`insert into profiles (id, email, full_name, role) values ($1::uuid,$2,$3,'super_admin')`, [au.id, au.email, au.user_metadata?.full_name ?? null]);
      const g = defaultAccess('super_admin');
      for (const [m, v] of Object.entries(g)) await tx.query(`insert into user_module_access (user_id, module, can_write, can_approve) values ($1::uuid,$2::module_key,$3,$4)`, [au.id, m, v!.write, v!.approve]);
      return true;
    });
    if (!created) return null;
    rows = await db.query(`select id, email, full_name, role, active from profiles where id = $1::uuid`, [au.id]);
  }
  const p = rows[0];
  const acc = await db.query<{ module: Module; can_write: boolean; can_approve: boolean }>(`select module, can_write, can_approve from user_module_access where user_id = $1::uuid`, [au.id]);
  return { id: p.id, email: p.email, fullName: p.full_name, role: p.role, active: p.active, access: Object.fromEntries(acc.map(a => [a.module, { write: a.can_write, approve: a.can_approve }])) };
});

/** For pages: redirect to login if signed out, show "no access" if the grant is missing. */
export async function requireUser(): Promise<AppUser> {
  const u = await getCurrentUser();
  if (!u || !u.active) redirect('/login');
  return u;
}

/** For pages AND server actions. Throws AccessError (rendered as 403 by the page error boundary). */
export async function requireAccess(module: Module, level: Level = 'read'): Promise<AppUser> {
  const u = await requireUser();
  assertCan(u, module, level);
  return u;
}
export { AccessError };

/** Standard shape for server-action results so the UI can show errors without throwing across the boundary. */
export type ActionResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
export async function guarded<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try { return { ok: true, data: await fn() }; }
  catch (e: any) {
    if (e?.digest?.startsWith?.('NEXT_REDIRECT')) throw e;
    const msg = e instanceof AccessError ? e.message : e?.message ?? 'Unexpected error';
    return { ok: false, error: msg };
  }
}
