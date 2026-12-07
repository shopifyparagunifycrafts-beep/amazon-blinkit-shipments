import { describe, it, expect, beforeAll } from 'vitest';
import * as XLSX from 'xlsx';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';
import { analyse, commitFile, manualAdjust, plannerRows, plannerSettings, openShipments } from '@/lib/services/planner';
import { analyseShipmentFile, commitShipmentFile, createShipmentBySku, editShipmentLine } from '@/lib/services/shipments';
import { setAmazonLineStatus } from '@/lib/services/amazon';
import { ensureFactoryWarehouse } from '@/lib/services/import-commit';
import { postTxn } from '@/lib/services/inventory';

const ACTOR = '44444444-4444-4444-4444-444444444444';
const xl = (rows: unknown[][], bookType: 'xlsx' | 'csv' = 'xlsx') => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Data'); return XLSX.write(wb, { type: 'buffer', bookType }) as Buffer; };
const S = DEFAULT_SETTINGS;
const opts = (date: string, replaceMissing = true) => ({ actor: ACTOR, date, replaceMissing, fileName: 'f.xlsx', sha256: 'x' });

describe('shipment planner', () => {
  let db: Db; const id: Record<string, string> = {};
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    for (const [sku, box] of [['A1', 10], ['A2', 6], ['A3', 1]] as const) id[sku] = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty, sold_on_amazon) values ($1,$1,$1,$2,true) returning id`, [sku, box]))[0].id;
    await db.query(`insert into sku_identifiers (product_id, kind, value) values ($1::uuid,'asin','B0AAA')`, [id.A1]);
    await db.query(`insert into amazon_restrictions (product_id, restricted, reason) values ($1::uuid, true, 'test')`, [id.A3]);
  }, 60000);
  const run = (kind: any, rows: unknown[][], date: string, replace = true) => db.tx(ACTOR, async tx => { const a = await analyse(tx, kind, xl(rows), 'f.xlsx'); return { a, r: await commitFile(tx, a, opts(date, replace)) }; });
  const plan = (o = {}) => db.tx(null, async tx => (await plannerRows(tx, plannerSettings(S, o))).find(r => r.sku === 'A1')!);
  const planOf = (sku: string) => db.tx(null, async tx => (await plannerRows(tx, S)).find(r => r.sku === sku)!);

  it('finds the headings wherever they are; matches SKU or ASIN ignoring case/spaces; reports what it skipped', async () => {
    const buf = xl([['Sales report', 'generated today'], [], ['Seller SKU', 'ASIN', 'Units Sold'], [' a1 ', null, 12], [null, 'B0AAA', 8], ['zzz-unknown', null, 3], ['A2', null, 'abc'], ['A2', null, 5], ['A2', null, -1]]);
    const a = await db.tx(null, tx => analyse(tx, 'sales7', buf, 'f.xlsx'));
    expect(a.headerRow).toBe(3);
    expect(a.problems).toEqual([]);
    expect(a.items.find(i => i.sku === 'A1')!.v).toBe(20);    // by SKU and by ASIN, added together
    expect(a.items.find(i => i.sku === 'A2')!.v).toBe(5);     // text and negative rows skipped, not turned into 0
    expect(a.combined).toBe(1);
    expect(a.unmatchedCount).toBe(1); expect(a.unmatched[0].value).toBe('zzz-unknown');
    expect(a.badCount).toBe(2);
  });

  it('reads CSV and gives a plain error when there is no SKU column', async () => {
    const csv = xl([['sku', 'qty'], ['A1', 4]], 'csv');
    expect((await db.tx(null, tx => analyse(tx, 'sales30', csv, 'f.csv'))).items[0].v).toBe(4);
    await expect(db.tx(null, tx => analyse(tx, 'sales7', xl([['Name', 'Units'], ['x', 1]]), 'f.xlsx'))).rejects.toThrow(/No SKU or ASIN column/);
  });

  it('a sales file updates its own window only; “missing = 0” zeroes the rest; weights change the daily rate', async () => {
    await run('sales30', [['SKU', 'Units'], ['A1', 60], ['A2', 30]], '2026-12-01');
    await run('sales15', [['SKU', 'Units'], ['A1', 15], ['A2', 15]], '2026-12-01');
    const { r } = await run('sales7', [['SKU', 'Units'], ['A1', 14]], '2026-12-01');       // A2 not in the file → 0 in 7-day window only
    expect(r.zeroed).toBeGreaterThanOrEqual(1);
    const a1 = await plan(), a2 = await planOf('A2');
    expect([a1.s7, a1.s15, a1.s30]).toEqual([14, 15, 60]);
    expect([a2.s7, a2.s15, a2.s30]).toEqual([0, 15, 30]);
    expect(a1.daily).toBeCloseTo(0.4 * 2 + 0.4 * 1 + 0.2 * 2, 9);                           // 1.6/day with 0.4 / 0.4 / 0.2
    expect((await plan({ w7: 1, w15: 0, w30: 0 })).daily).toBeCloseTo(2, 9);                // all weight on 7 days
    expect((await plan({ w7: 4, w15: 4, w30: 2 })).daily).toBeCloseTo(1.6, 9);              // 4/4/2 scales to 0.4/0.4/0.2
    expect(plannerSettings(S, { w7: 0, w15: 0, w30: 0 }).velocity.w7).toBe(S.velocity.w7);  // all-zero weights are ignored
  });

  it('“missing = 0” off leaves other SKUs alone', async () => {
    await run('sales30', [['SKU', 'Units'], ['A1', 90]], '2026-12-02', false);
    expect((await plan()).s30).toBe(90); expect((await planOf('A2')).s30).toBe(30);
  });

  it('inventory: replaces per SKU, refuses an older date, keeps unlisted SKUs only when asked, and shows stock + suggestion', async () => {
    await run('inventory', [['SKU', 'Stock'], ['A1', 25], ['A2', 100]], '2026-12-03');
    expect((await plan()).stock).toBe(25);
    await expect(run('inventory', [['SKU', 'Stock'], ['A1', 1]], '2026-12-01')).rejects.toThrow(/older than the current stock/);
    await run('inventory', [['SKU', 'Stock'], ['A1', 40]], '2026-12-04', false);       // A2 carried forward
    expect((await plan()).stock).toBe(40); expect((await planOf('A2')).stock).toBe(100);
    await run('inventory', [['SKU', 'Stock'], ['A1', 40]], '2026-12-05', true);        // A2 now absent → 0
    expect((await planOf('A2')).stock).toBe(0);
    const a1 = await plan();   // sales 14 / 15 / 90 → 0.4×2 + 0.4×1 + 0.2×3 = 1.8 a day; 30 days = 54; minus 40 in stock = 14 → rounds up to a box of 10 → 20
    expect(a1.daily).toBeCloseTo(1.8, 9); expect(a1.required).toBeCloseTo(14, 9); expect(a1.suggested).toBe(20); expect(a1.boxes).toBe(2);
    expect(a1.pipeline).toBe(a1.stock + a1.transit + a1.planned);
  });

  it('inventory with an FC column keeps FC rows so excluded FCs (RNFY) are not counted as sellable', async () => {
    await run('inventory', [['SKU', 'FC', 'Stock'], ['A1', 'BOM7', 30], ['A1', 'RNFY', 500]], '2026-12-06');
    expect((await plan()).stock).toBe(30);
  });

  it('in transit and “shipment created” come from shipments; the planner counts them once', async () => {
    const base = await plan();
    const s = await db.tx(ACTOR, tx => createShipmentBySku(tx, ACTOR, { ref: 'PLAN-1', items: [{ sku: 'a1', qty: 25 }, { sku: 'B0AAA', qty: 5 }] }));
    expect(s.lines).toBe(1);                                                              // SKU and ASIN of the same product are added together
    expect((await plan()).planned).toBe(30);
    expect((await plan()).pipeline).toBe(base.pipeline + 30);
    const item = (await db.query<{ id: string }>(`select i.id from amazon_shipment_items i join amazon_shipments s on s.id = i.shipment_id where s.shipment_ref='PLAN-1'`))[0].id;
    await db.tx(ACTOR, async tx => { const f = await ensureFactoryWarehouse(tx); await postTxn(tx, { productId: id.A1, warehouseId: f, type: 'adjustment', qty: 100, refType: 'test', refId: id.A1, remarks: 't', idem: 'seed-a1', actor: ACTOR }); });
    await db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, item, 'dispatched'));
    const after = await plan();
    expect([after.planned, after.transit]).toEqual([0, 30]);
    expect(after.pipeline).toBe(base.pipeline + 30);                                      // moved from “created” to “on the way”, never both
    expect((await db.tx(null, tx => openShipments(tx))).find(x => x.ref === 'PLAN-1')).toMatchObject({ planned: 0, transit: 30 });
  });

  it('a restricted SKU is never suggested and a manual shipment for it is refused', async () => {
    await run('sales30', [['SKU', 'Units'], ['A3', 900]], '2026-12-07', false);
    const r = await planOf('A3'); expect(r.suggested).toBe(0); expect(r.status).toBe('Restricted');
    await expect(db.tx(ACTOR, tx => createShipmentBySku(tx, ACTOR, { ref: 'PLAN-R', items: [{ sku: 'A3', qty: 5 }] }))).rejects.toThrow(/Restricted/);
    await expect(db.tx(ACTOR, tx => createShipmentBySku(tx, ACTOR, { ref: 'PLAN-U', items: [{ sku: 'NOPE', qty: 5 }] }))).rejects.toThrow(/Not in the SKU Master: NOPE/);
  });

  it('manual edit changes the numbers and is written to the audit log with before and after', async () => {
    await db.tx(ACTOR, tx => manualAdjust(tx, ACTOR, id.A2, { s7: 21, stock: 77 }, '2026-12-07'));
    const r = await planOf('A2'); expect(r.s7).toBe(21); expect(r.stock).toBe(77);
    const log = (await db.query<any>(`select before, after from audit_logs where entity='planner' and entity_id=$1 order by id desc limit 1`, [id.A2]))[0];
    expect(log.after).toMatchObject({ s7: 21, stock: 77 }); expect(log.before.stock).toBe(0);
    await expect(db.tx(ACTOR, tx => manualAdjust(tx, ACTOR, '00000000-0000-0000-0000-000000000000', { stock: 1 }, '2026-12-07'))).rejects.toThrow(/not found/);
  });

  it('shipment file: unknown SKU, restricted SKU and existing ID all block; a clean file creates every shipment or none', async () => {
    const rows = (r: unknown[][]) => xl([['Shipment ID', 'SKU', 'Qty', 'Appointment date'], ...r]);
    const bad = await db.tx(null, tx => analyseShipmentFile(tx, rows([['F-1', 'A1', 10, null], ['F-1', 'NOPE', 5, null], ['F-2', 'A3', 5, null], ['PLAN-1', 'A2', 6, null]]), 'f.xlsx', {}, ''));
    expect(bad.blocking.join(' ')).toMatch(/not in the SKU Master/); expect(bad.blocking.join(' ')).toMatch(/restricted/); expect(bad.blocking.join(' ')).toMatch(/PLAN-1 already exists/);
    await expect(db.tx(ACTOR, tx => commitShipmentFile(tx, ACTOR, bad))).rejects.toThrow();
    expect((await db.query(`select 1 from amazon_shipments where shipment_ref in ('F-1','F-2')`)).length).toBe(0);

    const ok = await db.tx(null, tx => analyseShipmentFile(tx, rows([['F-3', 'A1', 25, '2026-12-20'], ['F-3', 'B0AAA', 5, null], ['F-3', 'A2', 12, null], ['F-4', 'A2', 6, '2026-12-22']]), 'f.xlsx', {}, ''));
    expect(ok.blocking).toEqual([]); expect(ok.groups.length).toBe(2); expect(ok.combined).toBe(1);
    expect(ok.groups.find(g => g.ref === 'F-3')!.items.find(i => i.sku === 'A1')).toMatchObject({ qty: 30, boxes: 3 });  // 30 ÷ box of 10
    expect(ok.groups.find(g => g.ref === 'F-3')!.appt).toBe('2026-12-20');
    expect(await db.tx(ACTOR, tx => commitShipmentFile(tx, ACTOR, ok))).toEqual({ shipments: 2, lines: 3 });
    expect((await db.query<any>(`select count(*)::int n from amazon_shipment_items i join amazon_shipments s on s.id=i.shipment_id where s.shipment_ref in ('F-3','F-4') and i.status='planned'`))[0].n).toBe(3);
  });

  it('shipment file without a Shipment ID column uses the ID typed in; without either it explains what to do', async () => {
    const buf = xl([['SKU', 'Qty'], ['A2', 12]]);
    const a = await db.tx(null, tx => analyseShipmentFile(tx, buf, 'f.xlsx', {}, 'TYPED-1'));
    expect(a.problems).toEqual([]); expect(a.groups[0].ref).toBe('TYPED-1');
    expect((await db.tx(null, tx => analyseShipmentFile(tx, buf, 'f.xlsx', {}, ''))).problems[0]).toMatch(/no Shipment ID column/);
  });

  it('editing a shipment line: quantity only while planned; dates only when they exist; appointment goes to the audit log', async () => {
    const line = (ref: string) => db.query<any>(`select i.id, i.qty, i.box_qty, i.status, s.appointment_date::text appt from amazon_shipment_items i join amazon_shipments s on s.id=i.shipment_id join products p on p.id=i.product_id where s.shipment_ref=$1 and p.sku='A2'`, [ref]).then(r => r[0]);
    const f4 = await line('F-4');
    await db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, f4.id, { qty: 20, apptDate: '2026-12-30' }, '2026-12-07'));
    expect(await line('F-4')).toMatchObject({ qty: 20, box_qty: 4, appt: '2026-12-30' });                // 20 ÷ box of 6 → 4 boxes
    expect((await db.query<any>(`select after from audit_logs where entity='amazon_shipments' order by id desc limit 1`))[0].after.appointment_date).toBe('2026-12-30');
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, f4.id, { qty: 0 }, '2026-12-07'))).rejects.toThrow(/above zero/);
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, f4.id, { dispatchDate: '2026-12-01' }, '2026-12-07'))).rejects.toThrow(/only exists once/);
    const plan1 = await line('PLAN-1'); expect(plan1).toBeUndefined();                                    // PLAN-1 has only A1
    const dis = (await db.query<any>(`select i.id from amazon_shipment_items i join amazon_shipments s on s.id=i.shipment_id where s.shipment_ref='PLAN-1'`))[0].id;
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, dis, { qty: 99 }, '2026-12-07'))).rejects.toThrow(/before the shipment is dispatched/);
    await db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, dis, { dispatchDate: '2026-12-02' }, '2026-12-07'));
    expect((await db.query<any>(`select dispatch_date::text d from amazon_shipment_items where id=$1::uuid`, [dis]))[0].d).toBe('2026-12-02');
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, dis, { dispatchDate: '2027-01-01' }, '2026-12-07'))).rejects.toThrow(/future/);
  });
});
