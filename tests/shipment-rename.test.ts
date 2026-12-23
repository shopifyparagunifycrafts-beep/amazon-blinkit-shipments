import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { editShipmentLine } from '@/lib/services/shipments';

const ACTOR = '88888888-8888-8888-8888-888888888888';

describe('changing a shipment ID', () => {
  let db: Db; let line: string;
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'b@y.z', 'super_admin')`, [ACTOR]);
    const [p] = await db.query<{ id: string }>(`insert into products (sku, display_sku, name) values ('S-1','S-1','s') returning id`);
    const [a] = await db.query<{ id: string }>(`insert into amazon_shipments (shipment_ref, destination_fc) values ('FBA15OLD', 'BOM5') returning id`);
    await db.query(`insert into amazon_shipments (shipment_ref) values ('FBA15TAKEN')`);
    line = (await db.query<{ id: string }>(`insert into amazon_shipment_items (shipment_id, product_id, qty, status) values ($1::uuid,$2::uuid,4,'planned') returning id`, [a.id, p.id]))[0].id;
  }, 60000);

  it('renames the shipment, keeps its lines, and refuses an ID that is already used', async () => {
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, line, { shipmentRef: 'fba15taken' }, '2026-12-23'))).rejects.toThrow(/already exists/);
    await db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, line, { shipmentRef: ' FBA15NEW  - BOM5 ' }, '2026-12-23'));
    const [r] = await db.query<any>(`select s.shipment_ref, s.destination_fc, i.qty, i.status::text status from amazon_shipment_items i join amazon_shipments s on s.id = i.shipment_id where i.id = $1::uuid`, [line]);
    expect(r).toEqual({ shipment_ref: 'FBA15NEW - BOM5', destination_fc: 'BOM5', qty: 4, status: 'planned' });
    expect((await db.query<any>(`select count(*)::int n from audit_logs where entity = 'amazon_shipments' and after->>'shipment_ref' = 'FBA15NEW - BOM5'`))[0].n).toBe(1);
  });
});
