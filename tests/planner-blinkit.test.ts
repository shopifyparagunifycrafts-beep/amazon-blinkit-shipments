import { describe, it, expect, beforeAll } from 'vitest';
import * as XLSX from 'xlsx';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';
import { analyse, commitFile, lastUploads, manualAdjust, openStos, plannerRows, plannerSettings, type Channel } from '@/lib/services/planner';

const ACTOR = '44444444-4444-4444-4444-444444444444';
const xl = (rows: unknown[][]) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Data'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
const S = plannerSettings(DEFAULT_SETTINGS, {});
const AS_OF = '2026-12-07';
const opts = (date: string, replaceMissing = true) => ({ actor: ACTOR, date, replaceMissing, fileName: 'f.xlsx', sha256: 'x' });

describe('blinkit planner', () => {
  let db: Db; const id: Record<string, string> = {};
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    for (const [sku, box] of [['B1', 10], ['B2', 5]] as const) id[sku] = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty, sold_on_blinkit, sold_on_amazon) values ($1,$1,$1,$2,true,true) returning id`, [sku, box]))[0].id;
    const [sto] = await db.query<{ id: string }>(`insert into blinkit_stos (ro_number, created_date, expected_date) values ('RO-1','2026-12-01','2026-12-10') returning id`);
    // one line already sent (15 on the way), one line Blinkit asked for 15 and we sent 10 so far (5 still to send)
    await db.query(`insert into blinkit_sto_items (sto_id, product_id, line_key, qty_required, qty_dispatched, status, dispatch_date) values ($1::uuid,$2::uuid,'k1',15,15,'dispatched','2026-12-05')`, [sto.id, id.B1]);
    await db.query(`insert into blinkit_sto_items (sto_id, product_id, line_key, qty_required, qty_dispatched, status) values ($1::uuid,$2::uuid,'k2',15,10,'planned')`, [sto.id, id.B1]);
    // B2 only has history: 14 units delivered 2 days ago
    await db.query(`insert into blinkit_sto_items (sto_id, product_id, line_key, qty_required, qty_dispatched, qty_received, status, dispatch_date, delivered_date) values ($1::uuid,$2::uuid,'k3',14,14,14,'delivered','2026-12-05','2026-12-06')`, [sto.id, id.B2]);
  }, 60000);

  const run = (ch: Channel, kind: any, rows: unknown[][], date: string, replace = true) =>
    db.tx(ACTOR, async tx => { const a = await analyse(tx, kind, xl(rows), 'f.xlsx', {}, ch); return { a, r: await commitFile(tx, a, opts(date, replace)) }; });
  const rowOf = (sku: string, ch: Channel = 'blinkit') => db.tx(null, async tx => (await plannerRows(tx, S, ch, AS_OF)).find(r => r.sku === sku)!);

  it('without a sales or stock file, sales come from what was dispatched to Blinkit and stock is 0', async () => {
    const b2 = await rowOf('B2');
    expect([b2.s7, b2.s15, b2.s30]).toEqual([14, 14, 14]);
    expect(b2.stock).toBe(0);
  });

  it('one sales file with 7 / 15 / 30 columns fills all three windows, for Blinkit only', async () => {
    const { a } = await run('blinkit', 'sales_all', [['SKU', 'Sales 7 Days', 'Sales 15 Days', 'Sales 30 Days'], ['B1', 14, 30, 60], ['zzz', 1, 1, 1]], '2026-12-06');
    expect(a.channel).toBe('blinkit'); expect(a.unmatchedCount).toBe(1); expect(a.mapping.v7).not.toBeNull();
    const b1 = await rowOf('B1');
    expect([b1.s7, b1.s15, b1.s30]).toEqual([14, 30, 60]);
    expect(b1.daily).toBeCloseTo(2, 9);                                    // 0.4×2 + 0.4×2 + 0.2×2
    const amazon = await rowOf('B1', 'amazon');
    expect([amazon.s7, amazon.s15, amazon.s30]).toEqual([0, 0, 0]);          // Amazon numbers untouched
    // “missing = 0” zeroed the Blinkit SKU that was not in the file (B2 had only the dispatch fallback)
    expect((await rowOf('B2')).s30).toBe(0);
  });

  it('stock file: replaces per SKU, refuses an older date, and the suggestion uses stock + on the way + requested', async () => {
    await run('blinkit', 'inventory', [['SKU', 'Stock', 'Warehouse'], ['B1', 20, 'Delhi']], '2026-12-06');
    await expect(run('blinkit', 'inventory', [['SKU', 'Stock'], ['B1', 1]], '2026-12-01')).rejects.toThrow(/older than the current stock/);
    const b1 = await rowOf('B1');
    expect(b1.stock).toBe(20);
    expect(b1.transit).toBe(15);                                             // dispatched, not delivered
    expect(b1.planned).toBe(5);                                              // asked 15, sent 10
    expect(b1.pipeline).toBe(40);
    expect(b1.required).toBeCloseTo(60 - 20 - 15 - 5, 9);                    // 2/day × 30 days − stock − on the way − requested
    expect(b1.suggested).toBe(20); expect(b1.boxes).toBe(2);                 // box of 10
    expect(b1.ships).toContain('RO-1');
    expect(b1.status).toBe('Send');
    expect((await rowOf('B1', 'amazon')).stock).toBe(0);                     // Amazon stock untouched
  });

  it('dispatches older than the stale window no longer count as on the way', async () => {
    const old = await db.tx(null, async tx => (await plannerRows(tx, S, 'blinkit', '2027-02-01')).find(r => r.sku === 'B1')!);
    expect(old.transit).toBe(0);
  });

  it('open STOs list; upload history and manual edits are kept per channel', async () => {
    const stos = await db.tx(null, tx => openStos(tx, 30, AS_OF));
    expect(stos).toHaveLength(1); expect(stos[0]).toMatchObject({ ref: 'RO-1', planned: 5, transit: 15 });
    const bl = await db.tx(null, tx => lastUploads(tx, 'blinkit')); const az = await db.tx(null, tx => lastUploads(tx, 'amazon'));
    expect(bl.map(x => x.kind).sort()).toEqual(['inventory', 'sales_all']); expect(az).toHaveLength(0);

    await db.tx(ACTOR, tx => manualAdjust(tx, ACTOR, id.B1, { stock: 55, s30: 90 }, '2026-12-07', 'blinkit'));
    const b1 = await rowOf('B1');
    expect(b1.stock).toBe(55); expect(b1.s30).toBe(90);
    const [log] = await db.query<any>(`select before, after from audit_logs where entity = 'planner' and entity_id = $1 order by id desc limit 1`, [id.B1]);
    expect(log.before.channel).toBe('blinkit'); expect(log.before.stock).toBe(20); expect(log.after.stock).toBe(55);
  });
});
