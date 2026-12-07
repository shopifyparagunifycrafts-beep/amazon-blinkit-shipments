import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';

let db: PGlite;
const ACTOR = '11111111-1111-1111-1111-111111111111';
let pid: string, fac: string;

beforeAll(async () => {
  db = new PGlite();
  const dir = path.resolve(__dirname, '../supabase/migrations');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    await db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  pid = (await db.query<{ id: string }>(
    `insert into products(sku, display_sku, name) values ('TESTSKU','TestSku','Test') returning id`)).rows[0].id;
  fac = (await db.query<{ id: string }>(
    `insert into warehouses(code,name,kind) values ('FAC','Factory','factory') returning id`)).rows[0].id;
});

const post = (type: string, qty: number, idem: string | null, allowNeg = false) =>
  db.query<{ post_inventory_txn: string }>(
    `select post_inventory_txn($1,$2,$3::txn_type,$4,0,now(),'test','1','r',$5,$6,$7)`,
    [pid, fac, type, qty, idem, ACTOR, allowNeg]);
const onHand = async () =>
  (await db.query<{ qty_on_hand: number }>(
    `select qty_on_hand from inventory_balances where product_id=$1 and warehouse_id=$2`, [pid, fac])).rows[0].qty_on_hand;

describe('schema + inventory ledger', () => {
  it('posts inward and updates the balance', async () => {
    await post('inward', 100, 'k1');
    expect(await onHand()).toBe(100);
  });
  it('is idempotent: same key never double-posts', async () => {
    const a = await post('inward', 100, 'k1');
    const b = await post('inward', 100, 'k1');
    expect(a.rows[0].post_inventory_txn).toBe(b.rows[0].post_inventory_txn);
    expect(await onHand()).toBe(100);
  });
  it('refuses to drive stock negative', async () => {
    await expect(post('dispatch_out', -101, 'k2')).rejects.toThrow(/Insufficient stock/);
    expect(await onHand()).toBe(100);
  });
  it('allows a normal outward posting', async () => {
    await post('dispatch_out', -40, 'k3');
    expect(await onHand()).toBe(60);
  });
  it('balance always equals the sum of the ledger (reconciliation)', async () => {
    const r = await db.query<{ ledger: number; bal: number }>(
      `select (select sum(qty_delta) from inventory_transactions where product_id=$1)::int as ledger,
              (select qty_on_hand from inventory_balances where product_id=$1 and warehouse_id=$2) as bal`, [pid, fac]);
    expect(r.rows[0].ledger).toBe(r.rows[0].bal);
  });
  it('ledger is append-only', async () => {
    await expect(db.query(`update inventory_transactions set qty_delta = 5`)).rejects.toThrow(/append-only/);
    await expect(db.query(`delete from inventory_transactions`)).rejects.toThrow(/append-only/);
  });
  it('rejects non-normalised SKUs', async () => {
    await expect(db.query(`insert into products(sku, display_sku) values ('lower','lower')`)).rejects.toThrow();
  });
  it('recommendations cannot be overwritten', async () => {
    const run = (await db.query<{ id: string }>(
      `insert into planning_runs(as_of, settings) values (current_date,'{}') returning id`)).rows[0].id;
    await db.query(
      `insert into purchase_recommendations(run_id,product_id,amazon_requirement,blinkit_requirement,other_requirement,
        gross_requirement,fg_stock,reserved_stock,available_stock,confirmed_incoming,net_available,projected_demand,
        safety_stock,net_requirement,recommended_qty,recommended_purchase,recommended_manufacture,priority,inputs,calc)
       values ($1,$2,0,0,0,0,0,0,0,0,0,0,0,0,50,0,50,'Normal','{}','{}')`, [run, pid]);
    await expect(db.query(`update purchase_recommendations set recommended_qty = 999`)).rejects.toThrow(/immutable/);
  });
  it('audit trigger records actor + before/after on settings change', async () => {
    await db.exec(`select set_config('app.actor','${ACTOR}',false)`);
    await db.query(`update planning_settings set value='35' where key='amazon.cover_days'`);
    const r = await db.query<{ actor: string; before: any; after: any }>(
      `select actor, before, after from audit_logs where entity='planning_settings' and entity_id='amazon.cover_days' order by id desc limit 1`);
    expect(r.rows[0].actor).toBe(ACTOR);
    expect(r.rows[0].before.value).toBe(30);
    expect(r.rows[0].after.value).toBe(35);
  });
  it('RLS is enabled on every public table', async () => {
    const r = await db.query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname='public' and not rowsecurity`);
    expect(r.rows).toEqual([]);
  });
});
