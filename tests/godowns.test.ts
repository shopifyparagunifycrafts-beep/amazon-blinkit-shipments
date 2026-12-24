import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { setAmazonLineStatus, amazonLines } from '@/lib/services/amazon';
import { setBlinkitLineStatus, returnBlinkitLine, editBlinkitLine, stoDetail } from '@/lib/services/blinkit';
import { a88Stock } from '@/lib/services/a88';

const ACTOR = '99999999-9999-9999-9999-999999999999';

describe('two godowns: A-16 (this app) and A-88', () => {
  let db: Db; let product: string; let amz: string; let bl: string; let bl2: string;
  const bal = async () => Object.fromEntries((await db.query<any>(`select w.code, b.qty_on_hand q from inventory_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = $1::uuid`, [product])).map((r: any) => [r.code, r.q]));
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'g@y.z', 'super_admin')`, [ACTOR]);
    product = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name) values ('G-1','G-1','G-1') returning id`))[0].id;
    const [wh] = await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('FACTORY','Factory — finished goods','factory') returning id`);
    await db.query(`select post_inventory_txn($1::uuid,$2::uuid,'opening_balance'::txn_type,1000,0,now(),null,null,null,null,null,false)`, [product, wh.id]);
    const [sh] = await db.query<{ id: string }>(`insert into amazon_shipments (shipment_ref) values ('FBA-G') returning id`);
    amz = (await db.query<{ id: string }>(`insert into amazon_shipment_items (shipment_id, product_id, qty, status) values ($1::uuid,$2::uuid,40,'planned') returning id`, [sh.id, product]))[0].id;
    const [sto] = await db.query<{ id: string }>(`insert into blinkit_stos (ro_number, created_date) values ('7654321', '2026-08-01') returning id`);
    const line = async (k: string) => (await db.query<{ id: string }>(`insert into blinkit_sto_items (sto_id, product_id, line_key, qty_required, status) values ($1::uuid,$2::uuid,$3,30,'planned') returning id`, [sto.id, product, k]))[0].id;
    bl = await line('one'); bl2 = await line('two');
  }, 60000);

  it('takes A-88 dispatches from A-88 and leaves A-16 untouched, and a cancel goes back to A-88', async () => {
    await db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, amz, 'dispatched', null, undefined, 'A88'));
    expect(await bal()).toEqual({ FACTORY: 1000, A88: -40 });
    expect((await db.tx(null, tx => amazonLines(tx)))[0].godown).toBe('A-88');
    await db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, amz, 'cancelled'));
    expect(await bal()).toEqual({ FACTORY: 1000, A88: 0 });
  });

  it('keeps A-16 as the default, and returns and corrections follow the godown the line left from', async () => {
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, bl, 'dispatched', { qty: 30 }));
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, bl2, 'dispatched', { qty: 30, from: 'A88' }));
    expect(await bal()).toEqual({ FACTORY: 970, A88: -30 });
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, bl2, { qtyDispatched: 20 }));
    expect(await bal()).toEqual({ FACTORY: 970, A88: -20 });
    expect((await db.tx(null, tx => stoDetail(tx, '7654321')))!.lines.map(l => l.godown).sort()).toEqual(['A-16', 'A-88']);
    await db.tx(ACTOR, tx => returnBlinkitLine(tx, ACTOR, bl2, 'planned'));
    expect(await bal()).toEqual({ FACTORY: 970, A88: 0 });
    // the same line sent again, this time from A-16
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, bl2, 'dispatched', { qty: 30, from: 'A16' }));
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, bl2, 'cancelled'));
    expect(await bal()).toEqual({ FACTORY: 970, A88: 0 });
  });
});

describe('reading A-88 stock from its ERP', () => {
  const env = { A88_SUPABASE_URL: 'https://x.supabase.co/', A88_SUPABASE_KEY: 'k' };
  it('says when it is not connected, and never calls out', async () => {
    expect(await a88Stock({}, (() => { throw new Error('called'); }) as any)).toEqual({ state: 'off' });
  });
  it('adds up the pools per SKU', async () => {
    const seen: string[] = [];
    const r = await a88Stock(env, (async (u: string) => { seen.push(u); return new Response(JSON.stringify([
      { sku: 'B', name: 'b', bin_code: 'BIN-AMAZON', qty_on_hand: 5 }, { sku: 'B', name: 'b', bin_code: 'BIN-LOOSE', qty_on_hand: '7' },
      { sku: 'A', name: 'a', bin_code: 'BIN-BLINKIT', qty_on_hand: 3 }, { sku: 'A', name: 'a', bin_code: 'BIN-DEFAULT', qty_on_hand: 1 }])); }) as any);
    expect(seen[0]).toContain('https://x.supabase.co/rest/v1/stock_on_hand?');
    expect(r).toEqual({ state: 'ok', rows: [{ sku: 'A', name: 'a', amazon: 0, blinkit: 3, loose: 1, total: 4 }, { sku: 'B', name: 'b', amazon: 5, blinkit: 0, loose: 7, total: 12 }] });
  });
  it('reports a refusal instead of showing zeros', async () => {
    expect((await a88Stock(env, (async () => new Response('no', { status: 401 })) as any)).state).toBe('error');
  });
});
