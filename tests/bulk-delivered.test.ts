import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { markDelivered, previewDelivered } from '@/lib/services/bulk-delivered';

const ACTOR = '88888888-8888-8888-8888-888888888888';

describe('mark everything dispatched before a date as delivered', () => {
  let db: Db;
  const statuses = async (table: string) => (await db.query<any>(`select line_status from (select status::text line_status, ctid from ${table} order by ctid) x`)).map((r: any) => r.line_status);
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'b@y.z', 'super_admin')`, [ACTOR]);
    const p: string[] = [];
    for (const s of ['D-1', 'D-2', 'D-3', 'D-4']) p.push((await db.query<{ id: string }>(`insert into products (sku, display_sku, name) values ($1,$1,$1) returning id`, [s]))[0].id);
    const [sto] = await db.query<{ id: string }>(`insert into blinkit_stos (ro_number, created_date) values ('1234567', '2026-08-01') returning id`);
    const bl = (i: number, status: string, date: string | null) => db.query(`insert into blinkit_sto_items (sto_id, product_id, line_key, qty_required, qty_dispatched, status, dispatch_date) values ($1::uuid,$2::uuid,$3,10,$4,$5::line_status,$6::date)`,
      [sto.id, p[i], 'k' + i, status === 'planned' ? 0 : 8, status, date]);
    await bl(0, 'dispatched', '2026-09-01'); await bl(1, 'dispatched', '2026-09-26'); await bl(2, 'planned', null); await bl(3, 'dispatched', null);
    const [sh] = await db.query<{ id: string }>(`insert into amazon_shipments (shipment_ref, appointment_date) values ('FBA1', '2026-09-10') returning id`);
    await db.query(`insert into amazon_shipment_items (shipment_id, product_id, qty, status, dispatch_date) values ($1::uuid,$2::uuid,5,'dispatched','2026-09-12')`, [sh.id, p[0]]);
  }, 60000);

  it('previews without changing, then moves only dispatched lines older than the date', async () => {
    const pv = await db.tx(null, tx => previewDelivered(tx, 'blinkit', '2026-09-26'));
    expect(pv).toEqual({ lines: 2, units: 16, shipments: 1, from: '2026-08-01', to: '2026-09-01', stillPlanned: 1, plannedUnits: 10, noDate: 0 });
    expect(await statuses('blinkit_sto_items')).not.toContain('delivered');
    const r = await db.tx(ACTOR, tx => markDelivered(tx, ACTOR, 'blinkit', '2026-09-26'));
    expect(r.lines).toBe(2);
    expect(await statuses('blinkit_sto_items')).toEqual(expect.arrayContaining(['delivered', 'dispatched', 'planned']));
    const rows = await db.query<any>(`select line_key, status::text status, delivered_date::text dd, qty_received q from blinkit_sto_items order by line_key`);
    expect(rows).toMatchObject([
      { status: 'delivered', dd: '2026-09-01', q: 8 },
      { status: 'dispatched' },                                  // on the date itself: not "before"
      { status: 'planned' },
      { status: 'delivered', dd: '2026-08-01', q: 8 },            // no dispatch date → the STO date decides
    ]);
    expect((await db.query<any>(`select count(*)::int n from shipment_status_history where to_status = 'delivered'`))[0].n).toBe(2);
    expect((await db.tx(ACTOR, tx => markDelivered(tx, ACTOR, 'blinkit', '2026-09-26'))).lines).toBe(0);
  });

  it('moves old planned lines only when asked, with full quantities and no stock entry', async () => {
    const moves = async () => (await db.query<any>(`select count(*)::int n from inventory_transactions`))[0].n;
    const before = await moves();
    expect((await db.tx(ACTOR, tx => markDelivered(tx, ACTOR, 'blinkit', '2026-09-26', true))).lines).toBe(1);
    expect((await db.query<any>(`select status::text s, qty_dispatched d, qty_received r, delivered_date::text dd from blinkit_sto_items where line_key = 'k2'`))[0]).toEqual({ s: 'delivered', d: 10, r: 10, dd: '2026-08-01' });
    expect((await db.query<any>(`select count(*)::int n from shipment_status_history where from_status = 'planned' and to_status = 'delivered'`))[0].n).toBe(1);
    expect(await moves()).toBe(before);
  });

  it('does the same for Amazon shipments', async () => {
    expect((await db.tx(null, tx => previewDelivered(tx, 'amazon', '2026-09-26'))).lines).toBe(1);
    expect((await db.tx(ACTOR, tx => markDelivered(tx, ACTOR, 'amazon', '2026-09-26'))).lines).toBe(1);
    expect((await db.query<any>(`select status::text s, delivered_date::text d from amazon_shipment_items`))[0]).toEqual({ s: 'delivered', d: '2026-09-12' });
  });
});
