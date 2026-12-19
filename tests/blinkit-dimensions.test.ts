import { describe, it, expect, beforeAll } from 'vitest';
import { factoryId } from '@/lib/services/inventory';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { boxesFor, checkDimensions, dmPerUnit, vmPerUnit } from '@/lib/engine/dimensions';
import { listDimensions, removeDimension, saveDimension } from '@/lib/services/blinkit-dims';
import { addStoLine, createSto, deleteStoLine, returnBlinkitLine, returnBlinkitSto, setBlinkitLineStatus, stoSummary, stosWithDispatches } from '@/lib/services/blinkit';

const ACTOR = '66666666-6666-6666-6666-666666666666';

describe('VM / DM maths — the "Took a SS" sheet', () => {
  it('matches the ItemDataBase rows of the workbook', () => {
    // PARAGIMPBABY: 14 × 14 × 8 in, 23.3 kg carton of 50 → VW 0.10888…, DW 0.466
    expect(vmPerUnit(14, 14, 8, 50)).toBeCloseTo(0.1088888889, 9);
    expect(dmPerUnit(23.3, 50)).toBeCloseTo(0.466, 9);
    // MIRACLEPARAG: 15 × 14 × 17 in, 9.7 kg carton of 12
    expect(vmPerUnit(15, 14, 17, 12)).toBeCloseTo(1.032986111, 8);
    expect(dmPerUnit(9.7, 12)).toBeCloseTo(0.8083333333, 9);
    expect(boxesFor(32, 12)).toBe(3); expect(boxesFor(36, 12)).toBe(3); expect(boxesFor(0, 12)).toBe(0);
  });
  it('gives nothing (not zero) when a size is missing', () => {
    expect(vmPerUnit(null, 10, 10, 5)).toBeNull(); expect(vmPerUnit(10, 10, 0, 5)).toBeNull(); expect(dmPerUnit(null, 5)).toBeNull(); expect(dmPerUnit(0, 5)).toBeNull();
  });
  it('checks what is typed', () => {
    expect(checkDimensions({ l: '12', b: '10', h: '8', w: '5.5', boxQty: '10' })).toEqual({ l: 12, b: 10, h: 8, w: 5.5, boxQty: 10 });
    expect(checkDimensions({ l: '', b: '', h: '', w: '3', boxQty: '' })).toEqual({ l: null, b: null, h: null, w: 3, boxQty: 1 });
    expect(() => checkDimensions({ l: '12', b: '', h: '8', w: '', boxQty: '1' })).toThrow(/together/);
    expect(() => checkDimensions({ l: '', b: '', h: '', w: '', boxQty: '1' })).toThrow(/size and\/or weight/);
    expect(() => checkDimensions({ l: '-1', b: '1', h: '1', w: '', boxQty: '1' })).toThrow(/above zero/);
    expect(() => checkDimensions({ l: '1', b: '1', h: '1', w: '', boxQty: '2.5' })).toThrow(/whole number/);
    expect(() => checkDimensions({ l: '99999', b: '1', h: '1', w: '', boxQty: '1' })).toThrow(/too large/);
  });
});

describe('carton size master: add, edit, remove, new SKU', () => {
  let db: Db; let wh: string; let a: string;
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'x@y.z', 'super_admin')`, [ACTOR]);
    wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('K6','Kolkata K6','blinkit_wh') returning id`))[0].id;
    a = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty, sold_on_blinkit) values ('SKU-A','SKU-A','A',12,true) returning id`))[0].id;
    await db.query(`insert into products (sku, display_sku, name, box_qty, sold_on_amazon) values ('AMZ-ONLY','AMZ-ONLY','Amazon only',1,true)`);
  }, 60000);

  it('lists Blinkit SKUs only, with their size state', async () => {
    const rows = await db.tx(null, tx => listDimensions(tx));
    expect(rows.map(r => r.sku)).toEqual(['SKU-A']);
    expect(rows[0]).toMatchObject({ l: null, w: null, boxQty: 12, blinkit: true });
  });

  it('adds a size to an existing SKU (any capitalisation) and later corrects it', async () => {
    const r = await db.tx(ACTOR, tx => saveDimension(tx, ACTOR, { sku: ' sku-a ', l: '15', b: '14', h: '17', w: '9.7', boxQty: '12' }));
    expect(r).toMatchObject({ id: a, sku: 'SKU-A', created: false });
    expect((await db.tx(null, tx => listDimensions(tx)))[0]).toMatchObject({ l: 15, b: 14, h: 17, w: 9.7, boxQty: 12 });
    await db.tx(ACTOR, tx => saveDimension(tx, ACTOR, { sku: 'SKU-A', l: '16', b: '14', h: '17', w: '10', boxQty: '12' }));
    expect((await db.tx(null, tx => listDimensions(tx)))[0]).toMatchObject({ l: 16, w: 10 });
    // the database trigger recorded who changed it, with before and after
    const log = await db.query<{ before: any; after: any; actor: string }>(`select before, after, actor::text from audit_logs where entity = 'products' and action = 'update' order by id desc limit 1`);
    expect(log[0].actor).toBe(ACTOR); expect(Number(log[0].before.box_l)).toBe(15); expect(Number(log[0].after.box_l)).toBe(16);
  });

  it('refuses an unknown SKU unless asked to create it, then creates a Blinkit SKU with its size', async () => {
    await expect(db.tx(ACTOR, tx => saveDimension(tx, ACTOR, { sku: 'NEW-1', l: '10', b: '10', h: '10', w: '2', boxQty: '6' }))).rejects.toThrow(/not in the SKU Master/);
    expect((await db.query(`select 1 from products where sku = 'NEW-1'`)).length).toBe(0);
    const r = await db.tx(ACTOR, tx => saveDimension(tx, ACTOR, { sku: 'new-1', l: '10', b: '10', h: '10', w: '2', boxQty: '6', create: true, name: 'Brand new' }));
    expect(r).toMatchObject({ sku: 'NEW-1', created: true });
    const [p] = await db.query<any>(`select sku, name, box_qty, sold_on_blinkit, box_l::float l from products where sku = 'NEW-1'`);
    expect(p).toMatchObject({ sku: 'NEW-1', name: 'Brand new', box_qty: 6, sold_on_blinkit: true, l: 10 });
    await expect(db.tx(ACTOR, tx => saveDimension(tx, ACTOR, { sku: 'NEW-1', l: '1', b: '1', h: '1', w: '', boxQty: '0' }))).rejects.toThrow(/whole number/);
  });

  it('finds a SKU by its UPC / item code', async () => {
    await db.query(`insert into sku_identifiers (product_id, kind, value) values ($1::uuid, 'upc', '20035487')`, [a]);
    const r = await db.tx(ACTOR, tx => saveDimension(tx, ACTOR, { sku: '20035487', l: '16', b: '14', h: '17', w: '11', boxQty: '12' }));
    expect(r).toMatchObject({ id: a, created: false });
  });

  it('removes only the size, not the SKU', async () => {
    expect(await db.tx(ACTOR, tx => removeDimension(tx, a))).toBe('SKU-A');
    const [p] = await db.query<any>(`select box_l, box_b, box_h, box_weight, box_qty from products where id = $1::uuid`, [a]);
    expect(p).toEqual({ box_l: null, box_b: null, box_h: null, box_weight: null, box_qty: 12 });
    await expect(db.tx(ACTOR, tx => removeDimension(tx, '00000000-0000-0000-0000-000000000000'))).rejects.toThrow(/not found/);
  });

  it('the dispatch summary follows the saved size, and can count planned or dispatched lines', async () => {
    await db.tx(ACTOR, tx => saveDimension(tx, ACTOR, { sku: 'SKU-A', l: '15', b: '14', h: '17', w: '9.7', boxQty: '12' }));
    await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-1', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'SKU-A', qty: 36 }] }));
    // planned basis: required quantity, no short
    expect((await db.tx(null, tx => stosWithDispatches(tx, 'planned'))).map(o => [o.ro, o.units])).toEqual([['RO-1', 36]]);
    expect(await db.tx(null, tx => stosWithDispatches(tx))).toEqual([]);
    expect(await db.tx(null, tx => stoSummary(tx, 'RO-1', 'planned'))).toEqual({ ro: 'RO-1', warehouse: 'Kolkata K6', lines: [{ sku: 'SKU-A', qty: 36, short: 0, boxQty: 12, l: 15, b: 14, h: 17, w: 9.7 }] });
    expect((await db.tx(null, tx => stoSummary(tx, 'RO-1')))?.lines).toEqual([]);                    // nothing dispatched yet
    const [line] = await db.query<{ id: string }>(`select id from blinkit_sto_items limit 1`);
    await db.query(`update blinkit_sto_items set status='dispatched', qty_dispatched=32, short_dispatch=4, dispatch_date='2026-12-03' where id = $1::uuid`, [line.id]);
    const s = await db.tx(null, tx => stoSummary(tx, 'RO-1'));
    expect(s?.lines).toEqual([{ sku: 'SKU-A', qty: 32, short: 4, boxQty: 12, l: 15, b: 14, h: 17, w: 9.7 }]);
    // exactly the sheet: unit VW × (qty − short) with the sheet's qty being the required 36
    const l = s!.lines[0];
    expect(vmPerUnit(l.l, l.b, l.h, l.boxQty)! * l.qty).toBeCloseTo(vmPerUnit(15, 14, 17, 12)! * (36 - 4), 9);
  });
});

describe('sign-in query: profile and module grants in one round trip', () => {
  let db: Db;
  beforeAll(async () => { db = (await makeTestDb()).db; }, 60000);
  it('returns the grants as a list, or an empty list', async () => {
    const id = '77777777-7777-7777-7777-777777777777';
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'a@b.c', 'admin')`, [id]);
    const q = `select p.id, p.email, p.full_name, p.role, p.active,
            coalesce((select json_agg(json_build_object('module', a.module::text, 'w', a.can_write, 'ap', a.can_approve)) from user_module_access a where a.user_id = p.id), '[]'::json) access
       from profiles p where p.id = $1::uuid`;
    let [row] = await db.query<any>(q, [id]);
    expect(typeof row.access === 'string' ? JSON.parse(row.access) : row.access).toEqual([]);
    await db.query(`insert into user_module_access (user_id, module, can_write, can_approve) values ($1::uuid, 'blinkit', true, false), ($1::uuid, 'amazon', false, false)`, [id]);
    [row] = await db.query<any>(q, [id]);
    const g = (typeof row.access === 'string' ? JSON.parse(row.access) : row.access) as { module: string; w: boolean; ap: boolean }[];
    expect(g.sort((x, y) => x.module.localeCompare(y.module))).toEqual([{ module: 'amazon', w: false, ap: false }, { module: 'blinkit', w: true, ap: false }]);
    expect((await db.query(q, ['00000000-0000-0000-0000-000000000001'])).length).toBe(0);
  });
});

describe('add a SKU to an existing STO, delete a line that has not gone out', () => {
  let db: Db; let wh: string; const pid: Record<string, string> = {};
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'q@y.z', 'super_admin')`, [ACTOR]);
    wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('K7','Kolkata K7','blinkit_wh') returning id`))[0].id;
    for (const s of ['L-A', 'L-B', 'L-C']) pid[s] = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty, sold_on_blinkit) values ($1,$1,$1,10,true) returning id`, [s]))[0].id;
    await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-L', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'L-A', qty: 20 }] }));
  }, 60000);

  it('adds a planned line, and refuses unknown SKUs, repeats, bad quantities and unknown STOs', async () => {
    const r = await db.tx(ACTOR, tx => addStoLine(tx, ACTOR, 'RO-L', ' l-b ', 30));
    expect(r.sku).toBe('L-B');
    const rows = await db.query<any>(`select p.display_sku sku, i.qty_required, i.status from blinkit_sto_items i join products p on p.id = i.product_id order by 1`);
    expect(rows).toEqual([{ sku: 'L-A', qty_required: 20, status: 'planned' }, { sku: 'L-B', qty_required: 30, status: 'planned' }]);
    await expect(db.tx(ACTOR, tx => addStoLine(tx, ACTOR, 'RO-L', 'L-B', 5))).rejects.toThrow(/already on STO/);
    await expect(db.tx(ACTOR, tx => addStoLine(tx, ACTOR, 'RO-L', 'NOPE', 5))).rejects.toThrow(/Not in the SKU Master/);
    await expect(db.tx(ACTOR, tx => addStoLine(tx, ACTOR, 'RO-L', 'L-C', 0))).rejects.toThrow(/above zero/);
    await expect(db.tx(ACTOR, tx => addStoLine(tx, ACTOR, 'RO-NONE', 'L-C', 5))).rejects.toThrow(/not found/);
    expect((await db.query<any>(`select count(*)::int n from blinkit_sto_items`))[0].n).toBe(2);
  });

  it('deletes a planned line but not a dispatched one, and removes the STO with its last line', async () => {
    const [b] = await db.query<{ id: string }>(`select i.id from blinkit_sto_items i join products p on p.id = i.product_id where p.sku = 'L-B'`);
    const [a] = await db.query<{ id: string }>(`select i.id from blinkit_sto_items i join products p on p.id = i.product_id where p.sku = 'L-A'`);
    await db.query(`update blinkit_sto_items set status='dispatched', qty_dispatched=20, dispatch_date='2026-12-02' where id = $1::uuid`, [a.id]);
    await expect(db.tx(ACTOR, tx => deleteStoLine(tx, ACTOR, a.id))).rejects.toThrow(/Cancel/);          // dispatched → must be cancelled
    expect(await db.tx(ACTOR, tx => deleteStoLine(tx, ACTOR, b.id))).toEqual({ sku: 'L-B', ro: 'RO-L', stoDeleted: false });
    const log = await db.query<any>(`select action, before from audit_logs where entity = 'blinkit_sto_items' and action = 'delete'`);
    expect(log).toHaveLength(1); expect(log[0].before.qty_required).toBe(30);                                // the deleted line is recorded
    await expect(db.tx(ACTOR, tx => deleteStoLine(tx, ACTOR, b.id))).rejects.toThrow(/not found/);
    await db.query(`update blinkit_sto_items set status='planned', qty_dispatched=0, dispatch_date=null where id = $1::uuid`, [a.id]);
    expect(await db.tx(ACTOR, tx => deleteStoLine(tx, ACTOR, a.id))).toMatchObject({ sku: 'L-A', stoDeleted: true });
    expect((await db.query(`select 1 from blinkit_stos where ro_number = 'RO-L'`)).length).toBe(0);
    expect((await db.query(`select 1 from audit_logs where entity = 'blinkit_stos' and action = 'delete'`)).length).toBe(1);
  });
});

describe('return a line / STO one step back', () => {
  let db: Db; let wh: string; let pa: string; let pb: string; let factory: string;
  const onHand = async (p: string) => Number((await db.query<{ n: number }>(`select coalesce(sum(qty_on_hand),0)::int n from inventory_balances where product_id = $1::uuid`, [p]))[0].n);
  const lines = (ro: string) => db.query<any>(`select p.sku, i.status, i.qty_required, i.qty_dispatched, i.short_dispatch, i.qty_received, i.short_receipt, i.dispatch_date::text dd, i.delivered_date::text vd
    from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id join products p on p.id = i.product_id where s.ro_number = $1 order by p.sku`, [ro]);
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'r@y.z', 'super_admin')`, [ACTOR]);
    wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('K8','Kolkata K8','blinkit_wh') returning id`))[0].id;
    factory = await db.tx(ACTOR, tx => factoryId(tx));
    for (const s of ['R-A', 'R-B']) await db.query(`insert into products (sku, display_sku, name, box_qty, sold_on_blinkit) values ($1,$1,$1,10,true)`, [s]);
    pa = (await db.query<{ id: string }>(`select id from products where sku = 'R-A'`))[0].id; pb = (await db.query<{ id: string }>(`select id from products where sku = 'R-B'`))[0].id;
    for (const p of [pa, pb]) await postTxn(db, p, factory);
    await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'RO-R', warehouseId: wh, createdDate: '2026-12-01', items: [{ sku: 'R-A', qty: 50 }, { sku: 'R-B', qty: 40 }] }));
  }, 60000);
  async function postTxn(d: Db, p: string, f: string) { await d.query(`select post_inventory_txn($1::uuid,$2::uuid,'adjustment'::txn_type,100,0,now(),null,null,'opening',null,$3::uuid,false)`, [p, f, ACTOR]); }

  it('Return to STO: dispatched → required, stock back to exactly what it was', async () => {
    const ids = await db.query<{ id: string; sku: string }>(`select i.id, p.sku from blinkit_sto_items i join products p on p.id = i.product_id order by p.sku`);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, ids[0].id, 'dispatched', { qty: 45, date: '2026-12-03', today: '2026-12-05' }));
    expect(await onHand(pa)).toBe(55);
    expect((await lines('RO-R'))[0]).toMatchObject({ status: 'dispatched', qty_dispatched: 45, short_dispatch: 5 });
    const r = await db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, ids[0].id, 'planned', '2026-12-05'));
    expect(r).toMatchObject({ sku: 'R-A', from: 'dispatched', stockBack: 45 });
    expect(await onHand(pa)).toBe(100);
    expect((await lines('RO-R'))[0]).toMatchObject({ status: 'planned', qty_required: 50, qty_dispatched: 0, short_dispatch: 0, dd: null });
    await expect(db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, ids[0].id, 'planned'))).rejects.toThrow(/only a dispatched \/ cancelled line/);   // already back: no double stock
    expect(await onHand(pa)).toBe(100);
    // it can be dispatched again, and the stock moves again
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, ids[0].id, 'dispatched', { qty: 50, date: '2026-12-04', today: '2026-12-05' }));
    expect(await onHand(pa)).toBe(50);
  });

  it('Return to dispatch: delivered / expired → dispatched, stock untouched', async () => {
    const [a] = await db.query<{ id: string }>(`select i.id from blinkit_sto_items i join products p on p.id = i.product_id where p.sku = 'R-A'`);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, a.id, 'delivered', { qty: 48, date: '2026-12-05', today: '2026-12-05' }));
    expect((await lines('RO-R'))[0]).toMatchObject({ status: 'delivered', qty_received: 48, short_receipt: 2 });
    await db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, a.id, 'dispatched', '2026-12-05'));
    expect((await lines('RO-R'))[0]).toMatchObject({ status: 'dispatched', qty_dispatched: 50, qty_received: 0, short_receipt: 0, vd: null });
    expect(await onHand(pa)).toBe(50);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, a.id, 'expired', { today: '2026-12-05' }));
    await db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, a.id, 'dispatched', '2026-12-05'));
    expect((await lines('RO-R'))[0].status).toBe('dispatched');
  });

  it('a whole STO: only lines in the right state move, the rest stay', async () => {
    await expect(db.tx(ACTOR, tx => returnBlinkitSto(tx, ACTOR, 'RO-R', 'dispatched'))).rejects.toThrow(/no delivered \/ expired lines/);   // A dispatched, B planned
    const r = await db.tx(ACTOR, tx => returnBlinkitSto(tx, ACTOR, ' RO-R ', 'planned', '2026-12-05'));
    expect(r).toEqual({ ro: 'RO-R', moved: 1, untouched: 1, stockBack: 50 });
    expect((await lines('RO-R')).map(l => [l.sku, l.status])).toEqual([['R-A', 'planned'], ['R-B', 'planned']]);
    expect(await onHand(pa)).toBe(100);
    await expect(db.tx(ACTOR, tx => returnBlinkitSto(tx, ACTOR, 'NOPE', 'planned'))).rejects.toThrow(/not found/);
    const hist = await db.query<any>(`select from_status, to_status from shipment_status_history where entity_type = 'blinkit_item' and source = 'manual' and to_status = 'planned' and from_status = 'dispatched'`);
    expect(hist.length).toBeGreaterThanOrEqual(2);
  });
});
