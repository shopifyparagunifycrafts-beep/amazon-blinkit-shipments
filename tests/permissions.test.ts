import { describe, it, expect } from 'vitest';
import { can, canDelete, defaultAccess, MODULES, assertCan, canChangeRestriction, type AppUser, type Role } from '@/lib/auth/permissions';

const user = (role: Role, access: AppUser['access'] = defaultAccess(role), active = true): AppUser => ({ id: 'u', email: 'e', fullName: null, role, active, access });

describe('role-based permissions (server-side rules)', () => {
  it('super admin can do everything, including delete and settings', () => {
    const u = user('super_admin');
    for (const m of MODULES) for (const l of ['read', 'write', 'approve'] as const) expect(can(u, m, l)).toBe(true);
    expect(canDelete(u)).toBe(true);
  });
  it('admin and team member can never reach settings or user management, whatever is granted', () => {
    const all = Object.fromEntries(MODULES.map(m => [m, { write: true, approve: true }]));
    for (const role of ['admin', 'team_member'] as Role[]) for (const m of ['settings', 'users'] as const)
      for (const l of ['read', 'write', 'approve'] as const) expect(can(user(role, all), m, l)).toBe(false);
  });
  it('only a super admin may delete records', () => {
    expect(canDelete(user('admin'))).toBe(false); expect(canDelete(user('team_member'))).toBe(false);
  });
  it('no grant means no access — not even read', () => {
    const u = user('team_member', {});
    expect(can(u, 'amazon', 'read')).toBe(false);
    expect(can(u, 'planning', 'read')).toBe(false);
  });
  it('team member sees confidential planning only if explicitly granted, and can never approve there', () => {
    expect(can(user('team_member'), 'planning')).toBe(false);
    const u = user('team_member', { planning: { write: true, approve: true } });
    expect(can(u, 'planning', 'read')).toBe(true);
    expect(can(u, 'planning', 'approve')).toBe(false);
    expect(can(u, 'manufacturing', 'approve')).toBe(false);
  });
  it('admin can approve planning only when granted', () => {
    expect(can(user('admin'), 'planning', 'approve')).toBe(false);
    expect(can(user('admin', { planning: { write: true, approve: true } }), 'planning', 'approve')).toBe(true);
  });
  it('write and approve are separate rights', () => {
    const u = user('admin', { amazon: { write: true, approve: false } });
    expect(can(u, 'amazon', 'write')).toBe(true); expect(can(u, 'amazon', 'approve')).toBe(false);
    expect(canChangeRestriction(u)).toBe(false);
    expect(canChangeRestriction(user('admin', { amazon: { write: true, approve: true } }))).toBe(true);
  });
  it('deactivated users and anonymous callers have no access at all', () => {
    expect(can(user('super_admin', defaultAccess('super_admin'), false), 'overview')).toBe(false);
    expect(can(null, 'overview')).toBe(false); expect(can(undefined, 'amazon')).toBe(false);
  });
  it('assertCan throws for the missing right', () => {
    expect(() => assertCan(user('team_member'), 'amazon', 'write')).toThrow(/Not permitted/);
    expect(() => assertCan(user('team_member'), 'amazon', 'read')).not.toThrow();
  });
  it('every active user can see the overview', () => {
    expect(can(user('team_member', {}), 'overview')).toBe(true);
  });
});
