import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { factoryId } from '@/lib/services/inventory';
import { cancelSto, createSto, deleteSto, listStos, moveStoLines, returnBlinkitLine, returnBlinkitSto, setBlinkitLineStatus, stoDetail, lineFiltersFromParams } from '@/lib/services/blinkit';

const ACTOR = '88888888-8888-8888-8888-888888888888';

describe('whole-STO view and actions', () => {
  let db: Db; let wh: string; let a: string; let b: string;
  const onHand = async (sku: string) => Number((await db.query<{ n: number }>(`select coalesce(sum(qty_on_hand),0)::int n from inventory_balances ib join products p on p.id = ib.product_id where p.sku = $1`, [sku]))[0].n);
  const ids = async (ro: string) => Object.fromEntries((await db.query<any>(`select p.sku, i.id from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id join products p on p.id = i.product_id where s.ro_number = $1`, [ro])).map((r: any) => [r.sku, r.id]));
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'b@y.z', 'super_admin')`, [ACTOR]);
    wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('K9','Kolkata K9','blinkit_wh') returning id`))[0].id;
    const f = await db.tx(ACTOR, tx => factoryId(tx));
    for (const s of ['B-A', 'B-B']) await db.query(`insert into products (sku, display_sku, name, box_qty, box_l, box_b, box_h, box_weight, sold_on_blinkit) values ($1,$1,$1,10,14,14,8,5,true)`, [s]);
    a = (await db.query<{ id: string }>(`select id from products where sku='B-A'`))[0].id; b = (await db.query<{ id: string }>(`select id from products where sku='B-B'`))[0].id;
    for (const p of [a, b]) await db.query(`select post_inventory_txn($1::uuid,$2::uuid,'adjustment'::txn_type,100,0,now(),null,null,'opening',null,$3::uuid,false)`, [p, f, ACTOR]);
    for (const ro of ['RO-1', 'RO-2', 'RO-3']) await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro, warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'B-A', qty: 50 }, { sku: 'B-B', qty: 40 }] }));
  }, 60000);

  it('lists one row per STO with the totals of all its lines, and filters like the line list', async () => {
    const all = await db.tx(null, tx => listStos(tx, {}, 1, 50));
    expect(all.total).toBe(3);
    expect(all.rows[0]).toMatchObject({ lines: 2, required: 90, dispatched: 0, by: { planned: 2, dispatched: 0 } });
    const none = await db.tx(null, tx => listStos(tx, lineFiltersFromParams(k => (k === 'status' ? 'dispatched' : undefined)), 1, 50));
    expect(none.total).toBe(0);
    const one = await db.tx(null, tx => listStos(tx, { q: 'RO-2' }, 1, 50));
    expect(one.rows.map(r => r.ro)).toEqual(['RO-2']);
  });

  it('dispatches several lines at once with their own quantities (short), all or nothing', async () => {
    const id = await ids('RO-1');
    await expect(db.tx(ACTOR, tx => moveStoLines(tx, ACTOR, 'RO-1', 'dispatched', [{ id: id['B-A'], qty: 50 }, { id: id['B-B'], qty: 99 }], '2026-12-05', '2026-12-05'))).rejects.toThrow(/between 0 and 40/);
    expect(await onHand('B-A')).toBe(100);                                   // the first line was rolled back too
    expect((await db.query<any>(`select status from blinkit_sto_items where id = $1::uuid`, [id['B-A']]))[0].status).toBe('planned');
    const r = await db.tx(ACTOR, tx => moveStoLines(tx, ACTOR, 'RO-1', 'dispatched', [{ id: id['B-A'], qty: 45 }, { id: id['B-B'], qty: 40 }], '2026-12-05', '2026-12-05'));
    expect(r).toEqual({ moved: 2, units: 85 });
    expect(await onHand('B-A')).toBe(55); expect(await onHand('B-B')).toBe(60);
    const d = await db.tx(null, tx => stoDetail(tx, 'RO-1'));
    expect(d!.lines.find(l => l.sku === 'B-A')).toMatchObject({ status: 'dispatched', dispatched: 45, shortDispatch: 5, boxQty: 10, l: 14, w: 5, deletable: false });
    const row = (await db.tx(null, tx => listStos(tx, { q: 'RO-1' }, 1, 50))).rows[0];
    expect(row).toMatchObject({ dispatched: 85, shortDispatch: 5, by: { dispatched: 2, planned: 0 } });
    // a line of another STO is refused
    const other = await ids('RO-2');
    await expect(db.tx(ACTOR, tx => moveStoLines(tx, ACTOR, 'RO-1', 'delivered', [{ id: other['B-A'], qty: 1 }], null))).rejects.toThrow(/does not belong/);
  });

  it('delivers with a short receipt', async () => {
    const id = await ids('RO-1');
    await db.tx(ACTOR, tx => moveStoLines(tx, ACTOR, 'RO-1', 'delivered', [{ id: id['B-A'], qty: 43 }, { id: id['B-B'], qty: 40 }], '2026-12-06', '2026-12-06'));
    expect((await db.tx(null, tx => listStos(tx, { q: 'RO-1' }, 1, 50))).rows[0]).toMatchObject({ received: 83, shortReceipt: 2, by: { delivered: 2 } });
  });

  it('cancels a whole STO: dispatched stock comes back, delivered lines stay', async () => {
    const id = await ids('RO-2');
    await db.tx(ACTOR, tx => moveStoLines(tx, ACTOR, 'RO-2', 'dispatched', [{ id: id['B-A'], qty: 50 }], '2026-12-05', '2026-12-05'));
    expect(await onHand('B-A')).toBe(5);
    expect(await db.tx(ACTOR, tx => cancelSto(tx, ACTOR, 'RO-2', 'Blinkit cancelled', '2026-12-06', '2026-12-06'))).toEqual({ cancelled: 2, kept: 0 });
    expect(await onHand('B-A')).toBe(55);                                     // 50 back
    await expect(db.tx(ACTOR, tx => cancelSto(tx, ACTOR, 'RO-2', null, null))).rejects.toThrow(/no line left to cancel/);
    await expect(db.tx(ACTOR, tx => cancelSto(tx, ACTOR, 'RO-1', null, null))).rejects.toThrow(/no line left to cancel/);   // all delivered
  });

  it('deletes a whole STO only when nothing was dispatched', async () => {
    await expect(db.tx(ACTOR, tx => deleteSto(tx, ACTOR, 'RO-1'))).rejects.toThrow(/has not been dispatched/);
    expect((await db.tx(null, tx => stoDetail(tx, 'RO-1')))!.lines).toHaveLength(2);
    expect(await db.tx(ACTOR, tx => deleteSto(tx, ACTOR, 'RO-3'))).toEqual({ deleted: 2 });
    expect(await db.tx(null, tx => stoDetail(tx, 'RO-3'))).toBeNull();
    await expect(db.tx(ACTOR, tx => deleteSto(tx, ACTOR, 'RO-3'))).rejects.toThrow(/not found/);
  });
});

describe('a cancelled line goes back to the STO', () => {
  let db: Db; let a: string; let b: string;
  const onHand = async (p: string) => Number((await db.query<{ n: number }>(`select coalesce(sum(qty_on_hand),0)::int n from inventory_balances where product_id = $1::uuid`, [p]))[0].n);
  const line = async (sku: string) => (await db.query<any>(`select i.id, i.status, i.qty_dispatched, i.short_dispatch, i.dispatch_date::text dd, i.cancelled_date::text cd, i.cancel_reason from blinkit_sto_items i join products p on p.id = i.product_id where p.sku = $1`, [sku]))[0];
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'c@y.z', 'super_admin')`, [ACTOR]);
    const wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('K7','Kolkata K7','blinkit_wh') returning id`))[0].id;
    const f = await db.tx(ACTOR, tx => factoryId(tx));
    for (const s of ['C-A', 'C-B']) await db.query(`insert into products (sku, display_sku, name, box_qty, sold_on_blinkit) values ($1,$1,$1,10,true)`, [s]);
    a = (await db.query<{ id: string }>(`select id from products where sku='C-A'`))[0].id; b = (await db.query<{ id: string }>(`select id from products where sku='C-B'`))[0].id;
    for (const p of [a, b]) await db.query(`select post_inventory_txn($1::uuid,$2::uuid,'adjustment'::txn_type,100,0,now(),null,null,'opening',null,$3::uuid,false)`, [p, f, ACTOR]);
    await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-C', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'C-A', qty: 50 }, { sku: 'C-B', qty: 30 }] }));
  }, 60000);

  it('cancel then Return to STO: required again, stock right, and it can be dispatched and cancelled again', async () => {
    const l = await line('C-A');
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, l.id, 'dispatched', { qty: 50, date: '2026-12-05', today: '2026-12-05' }));
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, l.id, 'cancelled', { reason: 'Blinkit said no', date: '2026-12-06', today: '2026-12-06' }));
    expect(await onHand(a)).toBe(100);                                                   // cancel put the stock back
    expect(await line('C-A')).toMatchObject({ status: 'cancelled', cancel_reason: 'Blinkit said no', cd: '2026-12-06' });
    const r = await db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, l.id, 'planned', '2026-12-07'));
    expect(r).toMatchObject({ from: 'cancelled', stockBack: 0 });                        // nothing extra: the stock was already back
    expect(await onHand(a)).toBe(100);
    expect(await line('C-A')).toMatchObject({ status: 'planned', qty_dispatched: 0, short_dispatch: 0, dd: null, cd: null, cancel_reason: null });
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, l.id, 'dispatched', { qty: 40, date: '2026-12-08', today: '2026-12-08' }));
    expect(await onHand(a)).toBe(60);                                                    // stock moves again
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, l.id, 'cancelled', { date: '2026-12-09', today: '2026-12-09' }));
    expect(await onHand(a)).toBe(100);                                                   // and comes back again
  });

  it('a line cancelled after "expired" still had its stock out: Return to STO puts it back', async () => {
    const l = await line('C-B');
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, l.id, 'dispatched', { qty: 30, date: '2026-12-05', today: '2026-12-05' }));
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, l.id, 'expired', { today: '2026-12-06' }));
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, l.id, 'cancelled', { date: '2026-12-06', today: '2026-12-06' }));
    expect(await onHand(b)).toBe(70);
    expect(await db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, l.id, 'planned', '2026-12-07'))).toMatchObject({ from: 'cancelled', stockBack: 30 });
    expect(await onHand(b)).toBe(100);
  });

  it('a whole cancelled STO comes back with Return to STO; other states are refused', async () => {
    await db.tx(ACTOR, tx => cancelSto(tx, ACTOR, 'RO-C', 'oops', '2026-12-10', '2026-12-10'));
    expect((await db.query<any>(`select distinct status from blinkit_sto_items`)).map((r: any) => r.status)).toEqual(['cancelled']);
    expect(await db.tx(ACTOR, tx => returnBlinkitSto(tx, ACTOR, 'RO-C', 'planned', '2026-12-10'))).toEqual({ ro: 'RO-C', moved: 2, untouched: 0, stockBack: 0 });
    expect((await db.query<any>(`select distinct status from blinkit_sto_items`)).map((r: any) => r.status)).toEqual(['planned']);
    await expect(db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, '00000000-0000-0000-0000-000000000000', 'planned'))).rejects.toThrow(/not found/);
    const l = await line('C-A');
    await expect(db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, l.id, 'planned'))).rejects.toThrow(/only a dispatched \/ cancelled line/);   // planned already
  });
});
