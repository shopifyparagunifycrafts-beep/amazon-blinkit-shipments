import type { Tx } from '../db/types';
import { MODULES, defaultAccess, type Grant, type Module, type Role } from '../auth/permissions';

export interface UserRow { id: string; email: string; fullName: string | null; role: Role; active: boolean; createdAt: string; access: Partial<Record<Module, Grant>> }
export const GRANTABLE: Module[] = MODULES.filter(m => !['settings', 'users', 'overview'].includes(m));

export async function listUsers(tx: Tx): Promise<UserRow[]> {
  const us = await tx.query<any>(`select id, email, full_name, role::text, active, created_at::text from profiles order by created_at`);
  const ac = await tx.query<any>(`select user_id, module::text, can_write, can_approve from user_module_access`);
  return us.map((u: any) => ({ id: u.id, email: u.email, fullName: u.full_name, role: u.role, active: u.active, createdAt: u.created_at,
    access: Object.fromEntries(ac.filter((a: any) => a.user_id === u.id).map((a: any) => [a.module, { write: a.can_write, approve: a.can_approve }])) }));
}

async function superAdminCount(tx: Tx) { return (await tx.query<{ n: number }>(`select count(*)::int n from profiles where role = 'super_admin' and active`))[0].n; }

/** Guard rails: you cannot lock yourself out, and the last active Super Admin can never be removed. */
export async function saveUser(tx: Tx, actorId: string, userId: string, o: { fullName?: string | null; role: Role; active: boolean; grants: Partial<Record<Module, Grant>> }) {
  if (!['super_admin', 'admin', 'team_member'].includes(o.role)) throw new Error('Invalid role');
  const [u] = await tx.query<{ role: Role; active: boolean }>(`select role::text role, active from profiles where id = $1::uuid for update`, [userId]);
  if (!u) throw new Error('User not found');
  if (userId === actorId && (o.role !== 'super_admin' || !o.active)) throw new Error('You cannot remove your own Super Admin access or deactivate yourself');
  const wasSuper = u.role === 'super_admin' && u.active, willBeSuper = o.role === 'super_admin' && o.active;
  if (wasSuper && !willBeSuper && (await superAdminCount(tx)) <= 1) throw new Error('There must always be at least one active Super Admin');
  await tx.query(`update profiles set full_name = $2, role = $3::user_role, active = $4 where id = $1::uuid`, [userId, o.fullName?.trim() || null, o.role, o.active]);
  await tx.query(`delete from user_module_access where user_id = $1::uuid`, [userId]);
  if (o.role !== 'super_admin') {
    for (const m of GRANTABLE) {
      const g = o.grants[m]; if (!g) continue;
      const approve = g.approve && !(o.role === 'team_member' && ['planning', 'manufacturing'].includes(m));
      await tx.query(`insert into user_module_access (user_id, module, can_write, can_approve) values ($1::uuid,$2::module_key,$3,$4)`, [userId, m, g.write || approve, approve]);
    }
  } else for (const [m, g] of Object.entries(defaultAccess('super_admin'))) await tx.query(`insert into user_module_access (user_id, module, can_write, can_approve) values ($1::uuid,$2::module_key,$3,$4)`, [userId, m, g!.write, g!.approve]);
}

/** Arbitrary constant key for the first-user lock (pg_advisory_xact_lock takes a bigint). */
const FIRST_USER_LOCK = 727401;

/**
 * The first person ever to sign in becomes Super Admin; everyone else must be created from the Users page.
 * Returns true when `id` has a profile afterwards (just created, or already there), false when someone else got in first.
 *
 * "Is the table empty?" followed by an insert is a check-then-act race: two simultaneous first sign-ins both read zero
 * and both become Super Admin, and two requests from the SAME person make the second insert fail on the primary key.
 * The advisory lock makes concurrent claims queue up; the second one then sees the first one's committed row.
 * The lock is released automatically when the transaction ends, so it works through a transaction pooler.
 */
export async function claimFirstSuperAdmin(tx: Tx, id: string, email: string, fullName: string | null): Promise<boolean> {
  await tx.query(`select pg_advisory_xact_lock($1::bigint)`, [FIRST_USER_LOCK]);
  const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from profiles`);
  if (n > 0) return (await tx.query(`select 1 from profiles where id = $1::uuid`, [id])).length > 0;
  await insertProfile(tx, id, email, fullName, 'super_admin');
  return true;
}

export async function insertProfile(tx: Tx, id: string, email: string, fullName: string | null, role: Role) {
  await tx.query(`insert into profiles (id, email, full_name, role) values ($1::uuid,$2,$3,$4::user_role)`, [id, email, fullName, role]);
  const g = defaultAccess(role);
  for (const [m, v] of Object.entries(g)) await tx.query(`insert into user_module_access (user_id, module, can_write, can_approve) values ($1::uuid,$2::module_key,$3,$4)`, [id, m, v!.write, v!.approve]);
}
