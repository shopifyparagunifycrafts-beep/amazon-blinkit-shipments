import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { createSto, lineFiltersFromParams, listStoLines, stoSummary, stosWithDispatches } from '@/lib/services/blinkit';
import { deleteView, listViews, saveView } from '@/lib/services/views';
import { createShipment, deletePlan, savePlan } from '@/lib/services/amazon';
import { editShipmentLine } from '@/lib/services/shipments';
import { toHHMM } from '@/lib/import/planner-file';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';

const ACTOR = '55555555-5555-5555-5555-555555555555';

describe('manual STO, dispatch summary, filters', () => {
  let db: Db; let wh: string; const pid: Record<string, string> = {};
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('BLR1','Bengaluru 1','blinkit_wh') returning id`))[0].id;
    pid.A = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty, box_l, box_b, box_h, box_weight) values ('A1','A1','A one',10,12,10,8,5) returning id`))[0].id;
    pid.B = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty) values ('B1','B1','B one',6) returning id`))[0].id;
  }, 60000);

  it('creates an STO with planned lines, merges repeated SKUs, and refuses duplicates and unknown SKUs', async () => {
    const r = await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-9', warehouseId: wh, createdDate: '2026-12-01', expectedDate: '2026-12-10', priority: 'High', items: [{ sku: 'a1', qty: 30 }, { sku: 'A1', qty: 10 }, { sku: 'B1', qty: 12 }] }));
    expect(r.lines).toBe(2);
    const { rows } = await db.tx(null, tx => listStoLines(tx, { ros: ['RO-9'] }, 1, 50));
    expect(rows.map((x: any) => [x.sku, x.qty_required, x.status])).toEqual([['A1', 40, 'planned'], ['B1', 12, 'planned']]);
    await expect(db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-9', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'A1', qty: 1 }] }))).rejects.toThrow(/already exists/);
    await expect(db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-10', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'NOPE', qty: 1 }] }))).rejects.toThrow(/Not in the SKU Master: NOPE/);
    expect((await db.query(`select 1 from blinkit_stos where ro_number = 'RO-10'`)).length).toBe(0);          // nothing half-created
    await expect(db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-11', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'A1', qty: 0 }] }))).rejects.toThrow(/quantity above zero/);
  });

  it('dispatch summary lists only dispatched lines, with carton size and short quantity', async () => {
    await db.query(`update blinkit_sto_items set status='dispatched', qty_dispatched = 35, short_dispatch = 5, dispatch_date='2026-12-03' where line_key = 'A1'`);
    const opts = await db.tx(null, tx => stosWithDispatches(tx));
    expect(opts.map(o => [o.ro, o.lines, o.units])).toEqual([['RO-9', 1, 35]]);
    const s = await db.tx(null, tx => stoSummary(tx, 'RO-9'));
    expect(s).toEqual({ ro: 'RO-9', warehouse: 'Bengaluru 1', lines: [{ sku: 'A1', qty: 35, short: 5, boxQty: 10, l: 12, b: 10, h: 8, w: 5 }] });
    expect(await db.tx(null, tx => stoSummary(tx, 'nope'))).toBeNull();
  });

  it('advanced filters read from the URL and narrow the lines', async () => {
    const f = lineFiltersFromParams(k => ({ st: 'dispatched,bogus', skus: 'a1, b1', qmin: '20', short: '1', expFrom: '2026-12-01', from: 'garbage', wh: 'x' } as Record<string, string>)[k]);
    expect(f).toMatchObject({ statuses: ['dispatched'], skus: ['a1', 'b1'], qtyMin: 20, shortOnly: true, expFrom: '2026-12-01', from: undefined, warehouseId: undefined });
    const { rows } = await db.tx(null, tx => listStoLines(tx, f, 1, 50));
    expect(rows.map((x: any) => x.sku)).toEqual(['A1']);
    expect((await db.tx(null, tx => listStoLines(tx, { statuses: ['planned'], qtyMax: 12 }, 1, 50))).rows.map((x: any) => x.sku)).toEqual(['B1']);
  });
});

describe('shared saved views', () => {
  let db: Db;
  beforeAll(async () => { db = (await makeTestDb()).db; }, 60000);
  it('saves, replaces by name (case-insensitive), lists per screen and deletes', async () => {
    const cfg = { q: 'x', filters: {}, conds: [], sort: null };
    await db.tx(ACTOR, tx => saveView(tx, ACTOR, 'Asha', 'amazon-plan', 'Needs shipping', cfg));
    await db.tx(ACTOR, tx => saveView(tx, ACTOR, 'Ravi', 'amazon-plan', 'needs shipping', { ...cfg, q: 'y' }));
    await db.tx(ACTOR, tx => saveView(tx, ACTOR, 'Ravi', 'planner', 'Other screen', cfg));
    const list = await db.tx(null, tx => listViews(tx, 'amazon-plan'));
    expect(list).toHaveLength(1); expect((list[0].config as any).q).toBe('y'); expect(list[0].by).toBe('Ravi');
    await expect(db.tx(ACTOR, tx => saveView(tx, ACTOR, null, 'amazon-plan', '  ', cfg))).rejects.toThrow(/name/);
    await db.tx(ACTOR, tx => deleteView(tx, ACTOR, 'amazon-plan', list[0].id));
    expect(await db.tx(null, tx => listViews(tx, 'amazon-plan'))).toHaveLength(0);
    expect(await db.tx(null, tx => listViews(tx, 'planner'))).toHaveLength(1);
    await expect(db.tx(ACTOR, tx => deleteView(tx, ACTOR, 'amazon-plan', list[0].id))).rejects.toThrow(/no longer exists/);
    expect(Number((await db.query<{ n: number }>(`select count(*)::int n from audit_logs where entity = 'saved_view'`))[0].n)).toBe(4);
  });
});

describe('Amazon: appointment time and saved plan delete', () => {
  let db: Db; let p: string;
  beforeAll(async () => { db = (await makeTestDb()).db; p = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty) values ('Z1','Z1','Z',10) returning id`))[0].id; }, 60000);
  it('stores the appointment time and lets it be edited', async () => {
    await db.tx(ACTOR, tx => createShipment(tx, ACTOR, { ref: 'SH-1', appointmentDate: '2026-12-12', appointmentTime: '10:30', items: [{ productId: p, qty: 20, boxQty: 2 }] }));
    const [it] = await db.query<{ id: string; t: string }>(`select i.id, s.appointment_time t from amazon_shipment_items i join amazon_shipments s on s.id = i.shipment_id`);
    expect(it.t).toBe('10:30');
    await db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, it.id, { apptTime: '14:15' }, '2026-12-08'));
    expect((await db.query<{ t: string }>(`select appointment_time t from amazon_shipments`))[0].t).toBe('14:15');
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, it.id, { apptTime: '25:99' }, '2026-12-08'))).rejects.toThrow();
  });
  it('parses times from Excel cells', () => {
    expect(toHHMM(0.4375)).toBe('10:30'); expect(toHHMM('2:30 PM')).toBe('14:30'); expect(toHHMM('12:05 am')).toBe('00:05'); expect(toHHMM('9.45')).toBe('09:45'); expect(toHHMM('soon')).toBeNull();
  });
  it('deletes a saved plan with its lines and records it', async () => {
    const id = await db.tx(ACTOR, tx => savePlan(tx, ACTOR, 'Plan A', DEFAULT_SETTINGS, [], {}));
    await db.tx(ACTOR, tx => deletePlan(tx, ACTOR, id));
    expect((await db.query(`select 1 from amazon_plans where id = $1::uuid`, [id])).length).toBe(0);
    await expect(db.tx(ACTOR, tx => deletePlan(tx, ACTOR, id))).rejects.toThrow(/already deleted/);
    expect((await db.query(`select 1 from audit_logs where entity = 'amazon_plans' and action = 'delete'`)).length).toBe(1);
  });
});
