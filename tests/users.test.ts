import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { insertProfile, listUsers, saveUser } from '@/lib/services/users';
import { can, type AppUser } from '@/lib/auth/permissions';
import { saveSettings, loadSettings, listSettingRows } from '@/lib/services/settings';

const SA = '11111111-aaaa-aaaa-aaaa-111111111111', SA2 = '22222222-aaaa-aaaa-aaaa-222222222222', TM = '33333333-aaaa-aaaa-aaaa-333333333333';

describe('user management guard rails', () => {
  let db: Db;
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.tx(SA, async tx => { await insertProfile(tx, SA, 'sa@x.test', 'Super', 'super_admin'); await insertProfile(tx, TM, 'tm@x.test', 'Team', 'team_member'); });
  });
  const asUser = async (id: string): Promise<AppUser> => { const u = (await db.tx(null, tx => listUsers(tx))).find(x => x.id === id)!; return { id: u.id, email: u.email, fullName: u.fullName, role: u.role, active: u.active, access: u.access }; };

  it('a team member starts with read-only channel access and cannot approve planning even if granted', async () => {
    let tm = await asUser(TM);
    expect(can(tm, 'amazon', 'read')).toBe(true); expect(can(tm, 'amazon', 'write')).toBe(false); expect(can(tm, 'planning', 'read')).toBe(false); expect(can(tm, 'settings', 'read')).toBe(false);
    await db.tx(SA, tx => saveUser(tx, SA, TM, { fullName: 'Team', role: 'team_member', active: true, grants: { planning: { write: true, approve: true }, amazon: { write: true, approve: false } } }));
    tm = await asUser(TM);
    expect(can(tm, 'planning', 'write')).toBe(true); expect(can(tm, 'planning', 'approve')).toBe(false);
    expect(can(tm, 'amazon', 'write')).toBe(true); expect(can(tm, 'blinkit', 'read')).toBe(false);          // grants are replaced, not merged
  });
  it('cannot lock yourself out or remove the last Super Admin', async () => {
    await expect(db.tx(SA, tx => saveUser(tx, SA, SA, { role: 'admin', active: true, grants: {} }))).rejects.toThrow(/your own/);
    await expect(db.tx(SA, tx => saveUser(tx, SA, SA, { role: 'super_admin', active: false, grants: {} }))).rejects.toThrow(/your own/);
    await db.tx(SA, tx => insertProfile(tx, SA2, 'sa2@x.test', null, 'super_admin'));
    await db.tx(SA, tx => saveUser(tx, SA, SA2, { role: 'admin', active: true, grants: {} }));           // fine: another super admin remains
    await expect(db.tx(SA2, tx => saveUser(tx, SA2, SA, { role: 'admin', active: true, grants: {} }))).rejects.toThrow(/at least one active Super Admin/);
  });
  it('a deactivated user has no access at all', async () => {
    await db.tx(SA, tx => saveUser(tx, SA, TM, { role: 'team_member', active: false, grants: { amazon: { write: true, approve: false } } }));
    const tm = await asUser(TM); expect(can(tm, 'amazon', 'read')).toBe(false);
  });
  it('settings: unknown keys and weights that do not sum to 1 are rejected; valid changes are audited', async () => {
    await expect(db.tx(SA, tx => saveSettings(tx, SA, { 'nope.key': 1 }))).rejects.toThrow(/Unknown setting/);
    await expect(db.tx(SA, tx => saveSettings(tx, SA, { 'velocity.weight_7d': 0.9 }))).rejects.toThrow(/add up to 1/);
    await db.tx(SA, tx => saveSettings(tx, SA, { 'velocity.weight_7d': 0.5, 'velocity.weight_30d': 0.1 }));
    const s = await db.tx(null, tx => loadSettings(tx)); expect(s.velocity).toEqual({ w7: 0.5, w15: 0.4, w30: 0.1 });
    const audit = await db.query<any>(`select count(*)::int n from audit_logs where entity='planning_settings' and actor=$1::uuid`, [SA]); expect(audit[0].n).toBe(2);
    expect((await db.tx(null, tx => listSettingRows(tx))).length).toBeGreaterThan(20);
  });
});
