import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { blinkitRestricted, channelRestrictions, setRestrictionChannels } from '@/lib/services/restrictions';
import { amazonFeed, computePlan } from '@/lib/services/planning';
import { listLogs } from '@/lib/services/logs';
import { loadSettings } from '@/lib/services/settings';

const ACTOR = '88888888-8888-8888-8888-888888888888';

describe('restrictions per channel, and the activity log', () => {
  let db: Db; let id: string;
  const amazonReq = async () => (await db.tx(null, tx => computePlan(tx, '2026-12-22'))).rows.find(r => r.sku === 'R-1')!;
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, full_name, role) values ($1::uuid, 'b@y.z', 'Asha', 'super_admin')`, [ACTOR]);
    id = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty, sold_on_amazon) values ('R-1','R-1','r',1,true) returning id`))[0].id;
    await db.query(`insert into amazon_sales_snapshots (product_id, snapshot_date, sales_7d, sales_15d, sales_30d) values ($1::uuid,'2026-12-20',70,150,300)`, [id]);
  }, 60000);

  it('a Blinkit-only restriction does not remove the Amazon requirement; an Amazon one does', async () => {
    const open = (await amazonReq()).amazonRequirement;
    expect(open).toBeGreaterThan(0);
    await db.tx(ACTOR, tx => setRestrictionChannels(tx, ACTOR, [id], { amazon: true, blinkit: false }, 'from workbook'));
    expect((await amazonReq()).amazonRequirement).toBe(0);
    await db.tx(ACTOR, tx => setRestrictionChannels(tx, ACTOR, [id], { amazon: false, blinkit: true }, 'only Blinkit'));
    expect((await amazonReq()).amazonRequirement).toBe(open);
    expect(await db.tx(null, tx => channelRestrictions(tx))).toMatchObject([{ sku: 'R-1', amazon: false, blinkit: true }]);
    await db.tx(ACTOR, tx => setRestrictionChannels(tx, ACTOR, [id], { amazon: false, blinkit: false }, null));
    expect((await db.tx(null, tx => blinkitRestricted(tx))).size).toBe(0);
    expect(await db.tx(null, tx => channelRestrictions(tx))).toEqual([]);
    await db.tx(null, tx => loadSettings(tx));              // the extra settings row does not break settings
    expect(await db.tx(null, tx => amazonFeed(tx))).toMatchObject({ salesDate: '2026-12-20', salesSkus: 1, fbaDate: null });
  });

  it('lists the changes with SKU and person, filtered by type, hiding private entries from admins', async () => {
    const r = await db.tx(null, tx => listLogs(tx, { type: 'restrictions', page: 1, superAdmin: false }));
    expect(r.rows.length).toBeGreaterThanOrEqual(2);
    expect(r.rows[0]).toMatchObject({ who: 'Asha', record: 'R-1', action: 'update' });
    expect(r.rows[0].change).toContain('reason');
    const all = await db.tx(null, tx => listLogs(tx, { page: 1, superAdmin: false }));
    expect(all.rows.some(x => x.what === 'Setting' || x.what === 'profiles')).toBe(false);
    const found = await db.tx(null, tx => listLogs(tx, { q: 'r-1', page: 1, superAdmin: true }));
    expect(found.rows.length).toBeGreaterThan(0);
  });
});
