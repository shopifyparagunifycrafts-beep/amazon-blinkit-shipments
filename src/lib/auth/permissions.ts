/**
 * Role & module permission rules. Pure functions so they can be tested exhaustively.
 * They are enforced on the SERVER (every page and server action calls requireAccess); hiding buttons is only cosmetic.
 */
export const MODULES = ['overview', 'amazon', 'blinkit', 'planning', 'sku_master', 'warehouse', 'inward', 'manufacturing', 'reports', 'settings', 'users', 'import'] as const;
export type Module = (typeof MODULES)[number];
export type Role = 'super_admin' | 'admin' | 'team_member';
export type Level = 'read' | 'write' | 'approve';

export interface Grant { write: boolean; approve: boolean }
export interface AppUser { id: string; email: string; fullName: string | null; role: Role; active: boolean; access: Partial<Record<Module, Grant>> }

/** Modules that only a Super Admin may ever touch, whatever grants exist. */
const SUPER_ONLY: Module[] = ['settings', 'users'];
/** Confidential management decisions: never granted to a Team Member's approve right. */
const NO_TEAM_APPROVE: Module[] = ['planning', 'manufacturing'];

export function can(user: AppUser | null | undefined, module: Module, level: Level = 'read'): boolean {
  if (!user || !user.active) return false;
  if (user.role === 'super_admin') return true;
  if (SUPER_ONLY.includes(module)) return false;
  if (module === 'overview') return level === 'read';
  const g = user.access[module];
  if (!g) return false;                       // no grant = no access, not even read
  if (level === 'read') return true;
  if (level === 'write') return g.write;
  // approve
  if (user.role === 'team_member' && NO_TEAM_APPROVE.includes(module)) return false;
  return g.approve;
}

/** Deleting business records is a Super Admin power. */
export const canDelete = (user: AppUser | null | undefined) => !!user && user.active && user.role === 'super_admin';

/** Lifting an Amazon restriction needs approve right on the Amazon module (authorised user). */
export const canChangeRestriction = (user: AppUser | null | undefined) => can(user, 'amazon', 'approve');

/** Sensible starting grants when a user is created; the Super Admin can edit them afterwards. */
export function defaultAccess(role: Role): Partial<Record<Module, Grant>> {
  if (role === 'super_admin') return Object.fromEntries(MODULES.map(m => [m, { write: true, approve: true }])) as any;
  if (role === 'admin') {
    const g = (write: boolean, approve = false): Grant => ({ write, approve });
    return { amazon: g(true, true), blinkit: g(true, true), warehouse: g(true), inward: g(true), sku_master: g(true), import: g(true), reports: g(false), planning: g(false), manufacturing: g(true) };
  }
  return { amazon: { write: false, approve: false }, blinkit: { write: false, approve: false }, warehouse: { write: false, approve: false } };
}

export class AccessError extends Error {
  constructor(public module: Module, public level: Level) { super(`Not permitted: ${level} access to ${module}`); this.name = 'AccessError'; }
}
export function assertCan(user: AppUser | null | undefined, module: Module, level: Level = 'read'): asserts user is AppUser {
  if (!can(user, module, level)) throw new AccessError(module, level);
}
