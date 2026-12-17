import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { makeTestDb } from './helpers';
import { AccessError } from '@/lib/auth/permissions';
import { publicMessage } from '@/lib/safe-error';
import type { Db } from '@/lib/db/types';

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => { log = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => log.mockRestore());

/** Mimics postgres.js, the driver used in production. */
class PostgresError extends Error { constructor(message: string, public code: string) { super(message); this.name = 'PostgresError'; } }

describe('messages the app writes for people are kept', () => {
  it('plain errors thrown by our code', () => {
    expect(publicMessage(new Error('Adjusted quantities must be zero or more'))).toBe('Adjusted quantities must be zero or more');
    expect(log).not.toHaveBeenCalled();
  });
  it('access errors', () => {
    expect(publicMessage(new AccessError('planning', 'approve'))).toBe('Not permitted: approve access to planning');
  });
  it('validation errors, with the field name', () => {
    const r = z.object({ password: z.string().min(10, 'Use at least 10 characters') }).safeParse({ password: 'short' });
    expect(r.success).toBe(false);
    expect(publicMessage((r as { error: unknown }).error)).toBe('password: Use at least 10 characters');
  });
  it('database "raise exception" (P0001) such as insufficient stock', () => {
    expect(publicMessage(new PostgresError('Insufficient stock: on hand 5 , change -10', 'P0001'))).toBe('Insufficient stock: on hand 5 , change -10');
  });
});

describe('internal details never reach the visitor', () => {
  const SECRET = /postgres|10\.1\.2\.3|products_sku_key|reading 'x'|pooler|password authentication/i;

  it('connection failures', () => {
    const e = Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:5432'), { code: 'ECONNREFUSED' });
    const m = publicMessage(e);
    expect(m).toMatch(/^Something went wrong on our side \(ref [0-9a-f]{8}\)/);
    expect(m).not.toMatch(SECRET);
  });
  it('database login failures', () => {
    const m = publicMessage(new PostgresError('password authentication failed for user "postgres" at aws-0.pooler.supabase.com', '28P01'));
    expect(m).toMatch(/^Something went wrong/);
    expect(m).not.toMatch(SECRET);
  });
  it('programming errors', () => {
    const m = publicMessage(new TypeError("Cannot read properties of undefined (reading 'x')"));
    expect(m).toMatch(/^Something went wrong/);
    expect(m).not.toMatch(SECRET);
  });
  it('things that are not errors at all', () => {
    expect(publicMessage('boom')).toMatch(/^Something went wrong/);
    expect(publicMessage(undefined)).toMatch(/^Something went wrong/);
  });
  it('logs the real error on the server with the same reference the visitor sees', () => {
    const m = publicMessage(new TypeError('internal detail'));
    const ref = /ref ([0-9a-f]{8})/.exec(m)![1];
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain(ref);
    expect(String(log.mock.calls[0][1])).toContain('internal detail');
  });
  it('constraint failures become a plain sentence and are logged', () => {
    const m = publicMessage(new PostgresError('duplicate key value violates unique constraint "products_sku_key"', '23505'));
    expect(m).toBe('That value already exists, so nothing was saved.');
    expect(log).toHaveBeenCalled();
  });
});

describe('with real database errors (PGlite + production migrations)', () => {
  let db: Db;
  beforeAll(async () => { db = (await makeTestDb()).db; });
  const run = (sql: string, p: unknown[] = []) => db.query(sql, p).then(() => null, (e: unknown) => e);

  it('duplicate SKU', async () => {
    await db.query(`insert into products(sku, display_sku) values ('DUP','Dup')`);
    const e = await run(`insert into products(sku, display_sku) values ('DUP','Dup')`);
    expect(String((e as Error).message)).toMatch(/products_sku_key|duplicate/i);     // the raw text really is leaky …
    const m = publicMessage(e);
    expect(m).toBe('That value already exists, so nothing was saved.');               // … and the visitor does not see it
    expect(m).not.toMatch(/products_sku_key/);
  });
  it('record still referenced', async () => {
    const [p] = await db.query<{ id: string }>(`insert into products(sku, display_sku) values ('REF','Ref') returning id`);
    const [w] = await db.query<{ id: string }>(`insert into warehouses(code,name,kind) values ('W1','W1','factory') returning id`);
    await db.query(`insert into inventory_balances(product_id, warehouse_id) values ($1,$2)`, [p.id, w.id]);
    const e = await run(`delete from products where id = $1`, [p.id]);
    expect(publicMessage(e)).toBe('This record is linked to other data, so the change was not saved.');
  });
  it('the ledger’s own "Insufficient stock" message is kept', async () => {
    const [p] = await db.query<{ id: string }>(`insert into products(sku, display_sku) values ('LOW','Low') returning id`);
    const [w] = await db.query<{ id: string }>(`insert into warehouses(code,name,kind) values ('W2','W2','factory') returning id`);
    const e = await run(`select post_inventory_txn($1,$2,'adjustment'::txn_type,-5,0,now(),'t','1','r',null,null,false)`, [p.id, w.id]);
    expect(publicMessage(e)).toMatch(/^Insufficient stock/);
  });
  it('malformed uuid / number input', async () => {
    const e = await run(`select $1::uuid`, ['not-a-uuid']);
    expect(publicMessage(e)).toBe('A value is in the wrong format, so nothing was saved.');
  });
});
