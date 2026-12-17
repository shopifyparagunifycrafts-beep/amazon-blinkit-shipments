import 'server-only';
import { cache } from 'react';
import { redirect, unstable_rethrow } from 'next/navigation';
import { publicMessage } from '@/lib/safe-error';
import { getDb } from '@/lib/db';
import { claimFirstSuperAdmin } from '@/lib/services/users';
import { supabaseServer } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { isOpenAccess, openVisitorAllowed, OPEN_COOKIE, OPEN_USER_ID } from './open';
import { AccessError, assertCan, defaultAccess, type AppUser, type Level, type Module, type Role } from './permissions';

/** The Supabase Auth identity (proves who you are, says nothing about access), or null. Cached per request so it is fetched once. */
const getAuthUser = cache(async () => {
  const sb = await supabaseServer();
  const { data } = await sb.auth.getUser();
  return data.user;
});

/** The signed-in application user (profile + module grants), or null. Cached per request. */
export const getCurrentUser = cache(async (): Promise<AppUser | null> => {
  if (isOpenAccess()) {
    // the proxy redirect is only optimistic: the shared-password cookie is verified here, for pages, server actions and exports alike
    if (!(await openVisitorAllowed((await cookies()).get(OPEN_COOKIE)?.value))) return null;
    return { id: OPEN_USER_ID, email: 'open@parage.local', fullName: 'Parage Ops', role: 'super_admin', active: true, access: defaultAccess('super_admin') };
  }
  if (process.env.PARAGE_DEV_AUTH === '1' && process.env.NODE_ENV !== 'production') {
    // development only: fixed Super Admin so the app can be explored without Supabase Auth
    return { id: '00000000-0000-0000-0000-00000000dev0'.replace('dev0', '0001'), email: 'dev@local', fullName: 'Local developer', role: 'super_admin', active: true, access: defaultAccess('super_admin') };
  }
  const au = await getAuthUser();
  if (!au?.email) return null;
  const db = getDb();
  let rows = await db.query<{ id: string; email: string; full_name: string | null; role: Role; active: boolean }>(
    `select id, email, full_name, role, active from profiles where id = $1::uuid`, [au.id]);
  if (!rows.length) {
    // First person ever to sign in becomes Super Admin. Everyone else must be created from the Users page.
    const email = au.email, fullName: string | null = au.user_metadata?.full_name ?? null;
    if (!(await db.tx(au.id, tx => claimFirstSuperAdmin(tx, au.id, email, fullName)))) return null;
    rows = await db.query(`select id, email, full_name, role, active from profiles where id = $1::uuid`, [au.id]);
  }
  const p = rows[0];
  const acc = await db.query<{ module: Module; can_write: boolean; can_approve: boolean }>(`select module, can_write, can_approve from user_module_access where user_id = $1::uuid`, [au.id]);
  return { id: p.id, email: p.email, fullName: p.full_name, role: p.role, active: p.active, access: Object.fromEntries(acc.map(a => [a.module, { write: a.can_write, approve: a.can_approve }])) };
});

/**
 * For pages: redirect to login if signed out, to /no-access if signed in but there is no active profile.
 * Never send a signed-in visitor to /login: the proxy bounces them straight back to "/", which loops forever.
 */
export async function requireUser(): Promise<AppUser> {
  const u = await getCurrentUser();
  if (!u) redirect(!isOpenAccess() && (await getAuthUser())?.email ? '/no-access' : '/login'); // open access has no Supabase Auth to ask
  if (!u.active) redirect('/no-access');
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
  catch (e) {
    unstable_rethrow(e); // redirects, not-found and other framework control flow must keep going
    return { ok: false, error: publicMessage(e) }; // never the raw message: it can hold SQL, table names or connection details
  }
}
