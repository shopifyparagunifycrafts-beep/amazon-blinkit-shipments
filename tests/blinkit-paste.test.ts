import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { factoryId } from '@/lib/services/inventory';
import { createSto } from '@/lib/services/blinkit';
import { commitPaste, previewPaste } from '@/lib/services/import-paste';
import { parseTsv, pasteRows, usDateToIso } from '@/lib/import/paste';

const ACTOR = '88888888-8888-8888-8888-888888888888';

/** One portal row in the history-sheet layout (A date … E SKU, F STO … S qty … V status … X short, Y expiry, Z received). */
function row(o: { date: string; sku: string; sto: string; qty: number; status: string; short?: number; recv?: number; wh?: string }) {
  const c = Array<string>(26).fill('');
  c[0] = o.date; c[2] = '12/1/2026'; c[3] = o.wh ?? 'Kolkata K9'; c[4] = o.sku; c[5] = o.sto; c[18] = String(o.qty); c[21] = o.status;
  c[23] = String(o.short ?? ''); c[24] = '12/20/2026'; c[25] = String(o.recv ?? '');
  return c.join('\t');
}

describe('paste: reading', () => {
  it('reads tabs, quotes and US dates; drops header rows', () => {
    expect(usDateToIso('12/17/2026 18:32:08')).toBe('2026-12-17');
    expect(usDateToIso('1/9/2026')).toBe('2026-01-09');
    expect(parseTsv('a\t"b\nc"\td\n\ne\tf')).toEqual([['a', 'b\nc', 'd'], ['e', 'f']]);
    const { rows, skipped } = pasteRows(['Dispatch Date\tx\ty\tz\tSKU\tS.T.O', row({ date: '12/5/2026', sku: 'B-A', sto: '2273910022679', qty: 5, status: 'Dispatched' })].join('\n'));
    expect(skipped).toBe(1); expect(rows).toHaveLength(1); expect(rows[0][0]).toBe('2026-12-05');
  });
});

describe('paste: updating STO lines', () => {
  let db: Db; let wh: string;
  const line = async (ro: string, sku: string) => (await db.query<any>(`select i.id, i.status, i.qty_dispatched d, i.short_dispatch s, i.dispatch_date::text dt from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id join products p on p.id = i.product_id where s.ro_number = $1 and p.sku = $2`, [ro, sku]))[0];
  const onHand = async (sku: string) => Number((await db.query<{ n: number }>(`select coalesce(sum(qty_on_hand),0)::int n from inventory_balances ib join products p on p.id = ib.product_id where p.sku = $1`, [sku]))[0].n);
  const RO1 = '2273910022679', RO2 = '2273910022680', RO9 = '2273910022699';

  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'b@y.z', 'super_admin')`, [ACTOR]);
    wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('K9','Kolkata K9','blinkit_wh') returning id`))[0].id;
    const f = await db.tx(ACTOR, tx => factoryId(tx));
    for (const s of ['B-A', 'B-B']) await db.query(`insert into products (sku, display_sku, name, box_qty, sold_on_blinkit) values ($1,$1,$1,10,true)`, [s]);
    for (const s of ['B-A', 'B-B']) await db.query(`select post_inventory_txn((select id from products where sku=$1),$2::uuid,'adjustment'::txn_type,200,0,now(),null,null,'open-'||$1,null,$3::uuid,false)`, [s, f, ACTOR]);
    for (const ro of [RO1, RO2]) await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro, warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'B-A', qty: 50 }, { sku: 'B-B', qty: 40 }] }));
    // RO2/B-A was dispatched and then a person sent it back to the STO
    const a = await line(RO2, 'B-A');
    await db.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, source) values ('blinkit_item', $1::uuid, 'dispatched', 'planned', 'manual')`, [a.id]);
  }, 60000);

  const text = [
    row({ date: '12/5/2026 10:30:00', sku: 'B-A', sto: RO1, qty: 50, status: 'Dispatched', short: 5, recv: 45 }),
    row({ date: '12/6/2026', sku: 'B-B', sto: RO1, qty: 40, status: 'Cancelled' }),
    row({ date: '12/5/2026', sku: 'B-A', sto: RO2, qty: 50, status: 'Dispatched' }),
    row({ date: '12/5/2026', sku: 'B-B', sto: RO2, qty: 40, status: 'Dispatched' }),
    row({ date: '12/7/2026', sku: 'B-A', sto: RO9, qty: 20, status: 'Dispatched' }),
  ].join('\n');

  it('previews exactly what would change without touching anything', async () => {
    const pv = await db.tx(null, tx => previewPaste(tx, text, []));
    expect(pv.rows).toBe(5);
    expect(pv.diff.advance).toEqual({ 'planned → dispatched': 2, 'planned → cancelled': 1 });
    expect(pv.diff.newLines).toBe(1);
    expect(pv.diff.skippedReturned).toBe(1);
    expect(pv.skippedReturnedStos).toEqual([RO2]);
    expect((await line(RO1, 'B-A')).status).toBe('planned');
  });

  it('applies dispatch date, short and cancel; leaves returned lines and excluded STOs alone; never double-counts', async () => {
    const r = await db.tx(ACTOR, tx => commitPaste(tx, text, [], { actor: ACTOR, sha256: 'x'.repeat(64), snapshotDate: '2026-12-21' }));
    expect(r.skippedReturned).toBe(1);
    expect(await line(RO1, 'B-A')).toMatchObject({ status: 'dispatched', d: 45, s: 5, dt: '2026-12-05' });
    expect((await line(RO1, 'B-B')).status).toBe('cancelled');
    expect((await line(RO2, 'B-A')).status).toBe('planned');            // returned by a person → not re-dispatched
    expect((await line(RO2, 'B-B')).status).toBe('dispatched');         // the other line of that STO was never returned
    expect((await line(RO9, 'B-A')).status).toBe('dispatched');         // a line unknown to the app is added
    expect(await onHand('B-A')).toBe(200 - 45);                           // RO1 dispatch posted once; RO9 (history) posts nothing
    expect(await onHand('B-B')).toBe(200 - 40);

    const again = await db.tx(ACTOR, tx => commitPaste(tx, text, [], { actor: ACTOR, sha256: 'y'.repeat(64), snapshotDate: '2026-12-21' }));
    expect(again.summary.lines_advanced).toBe(0);
    expect(await onHand('B-A')).toBe(200 - 45);
  });

  it('updates a hand-made line whose SKU was typed in mixed case, and only fixes dates on request', async () => {
    await db.query(`insert into products (sku, display_sku, name, box_qty, sold_on_blinkit) values ('MIXED-1','Mixed-1','m',10,true)`);
    await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: '2273910022700', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'MIXED-1', qty: 30 }] }));
    expect((await db.query<any>(`select line_key from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id where s.ro_number = '2273910022700'`))[0].line_key).toBe('Mixed-1');
    const t1 = row({ date: '12/8/2026', sku: 'MIXED-1', sto: '2273910022700', qty: 30, status: 'Dispatched' });
    const pv = await db.tx(null, tx => previewPaste(tx, t1, []));
    expect(pv.diff).toMatchObject({ newLines: 0, advance: { 'planned → dispatched': 1 } });
    await db.tx(ACTOR, tx => commitPaste(tx, t1, [], { actor: ACTOR, sha256: 'z'.repeat(64), snapshotDate: '2026-12-21' }));
    expect(await line('2273910022700', 'MIXED-1')).toMatchObject({ status: 'dispatched', dt: '2026-12-08' });
    expect((await db.query<any>(`select count(*)::int n from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id where s.ro_number = '2273910022700'`))[0].n).toBe(1);

    const t2 = row({ date: '12/10/2026', sku: 'MIXED-1', sto: '2273910022700', qty: 30, status: 'Dispatched' });
    expect((await db.tx(null, tx => previewPaste(tx, t2, []))).diff.dateDiffers).toBe(1);
    await db.tx(ACTOR, tx => commitPaste(tx, t2, [], { actor: ACTOR, sha256: 'a'.repeat(64), snapshotDate: '2026-12-21' }));
    expect((await line('2273910022700', 'MIXED-1')).dt).toBe('2026-12-08');           // not changed without the tick
    const r = await db.tx(ACTOR, tx => commitPaste(tx, t2, [], { actor: ACTOR, sha256: 'b'.repeat(64), snapshotDate: '2026-12-21', fixDates: true }));
    expect(r.datesFixed).toBe(1);
    expect((await line('2273910022700', 'MIXED-1')).dt).toBe('2026-12-10');
  });

  it('dispatches a returned line again only when asked, and takes the stock out again', async () => {
    const before = await onHand('B-A');
    const t1 = row({ date: '12/5/2026', sku: 'B-A', sto: RO2, qty: 50, status: 'Dispatched' });
    expect((await db.tx(null, tx => previewPaste(tx, t1, []))).diff.skippedReturned).toBe(1);
    await db.tx(ACTOR, tx => commitPaste(tx, t1, [], { actor: ACTOR, sha256: 'c'.repeat(64), snapshotDate: '2026-12-21', redispatch: true }));
    expect((await line(RO2, 'B-A')).status).toBe('dispatched');
    expect(await onHand('B-A')).toBe(before - 50);
  });

  it('excluded STO numbers are never touched', async () => {
    const pv = await db.tx(null, tx => previewPaste(tx, text, [RO9]));
    expect(pv.diff.excluded).toBe(1);
  });
});
