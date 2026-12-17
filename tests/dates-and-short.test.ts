import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { isRealDate, ledgerTime, readDate } from '@/lib/dates';
import { createSto, editBlinkitLine, listStoLines, setBlinkitLineStatus, loadAlertLines } from '@/lib/services/blinkit';
import { stoAlerts } from '@/lib/engine/blinkit';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';
import { manualAdjustment } from '@/lib/services/inventory';
import { createShipment, setAmazonLineStatus } from '@/lib/services/amazon';
import { editShipmentLine } from '@/lib/services/shipments';

const ACTOR = '55555555-5555-5555-5555-555555555555';
const NOW = '2026-12-17';

describe('date rules', () => {
  it('accepts only real calendar days', () => {
    expect(isRealDate('2026-12-17')).toBe(true);
    expect(isRealDate('2028-02-29')).toBe(true);
    for (const bad of ['2026-02-31', '2026-13-01', '2026-00-10', '2027-02-29', '17-12-2026', '2026-1-1', '', null, undefined, 20261217]) expect(isRealDate(bad)).toBe(false);
  });
  it('reads form dates: empty clears, junk and absurd years are refused with the field name', () => {
    expect(readDate(undefined, 'X')).toBeUndefined();
    expect(readDate('', 'X')).toBeNull();
    expect(readDate(null, 'X')).toBeNull();
    expect(readDate('2026-12-17', 'X')).toBe('2026-12-17');
    expect(() => readDate('2026-02-31', 'Expected date')).toThrow(/Expected date: enter a valid date/);
    expect(() => readDate('0026-12-05', 'Dispatch date')).toThrow(/Dispatch date: the year/);
    expect(() => readDate('2101-01-01', 'Dispatch date')).toThrow(/year/);
  });
  it('stamps the stock ledger with the chosen day (now for today, noon IST for an earlier day)', () => {
    expect(ledgerTime('2026-12-10', NOW)).toBe('2026-12-10T06:30:00.000Z');
    expect(Math.abs(Date.now() - new Date(ledgerTime(NOW, NOW)).getTime())).toBeLessThan(5000);
    expect(Math.abs(Date.now() - new Date(ledgerTime(null, NOW)).getTime())).toBeLessThan(5000);
  });
});

describe('Blinkit: dates, expiry and short quantities', () => {
  let db: Db; let wh: string; let pid: string;
  const line = async (ro: string) => (await db.query<any>(`select i.*, i.dispatch_date::text dd, i.delivered_date::text dl, i.cancelled_date::text cd, s.created_date::text created, s.expected_date::text expected, s.appointment_expiry::text expiry
    from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id where s.ro_number = $1`, [ro]))[0];
  const stock = async () => Number((await db.query<{ q: number }>(`select coalesce(sum(qty_on_hand),0)::int q from inventory_balances where product_id = $1::uuid`, [pid]))[0].q);
  const mk = async (ro: string, qty: number, extra: { expiry?: string | null } = {}) => {
    await db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro, warehouseId: wh, createdDate: '2026-12-01', expectedDate: '2026-12-10', apptExpiry: extra.expiry ?? null, items: [{ sku: 'D1', qty }] }));
    return (await line(ro)).id as string;
  };

  beforeAll(async () => {
    db = (await makeTestDb()).db;
    wh = (await db.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('DEL1','Delhi 1','blinkit_wh') returning id`))[0].id;
    pid = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty) values ('D1','D1','D one',10) returning id`))[0].id;
    await db.tx(ACTOR, tx => manualAdjustment(tx, ACTOR, { productId: pid, delta: 1000, reason: 'test stock', idem: 'seed' }));
  }, 60000);

  it('a manual STO can carry the Blinkit appointment expiry, and a bad one is refused', async () => {
    await mk('E-1', 10, { expiry: '2026-12-25' });
    expect((await line('E-1')).expiry).toBe('2026-12-25');
    await expect(db.tx(ACTOR, tx => createSto(tx, ACTOR, { ro: 'E-2', warehouseId: wh, createdDate: '2026-12-01', apptExpiry: '2026-02-31', items: [{ sku: 'D1', qty: 1 }] }))).rejects.toThrow(/Appointment expiry: enter a valid date/);
    expect((await db.query(`select 1 from blinkit_stos where ro_number = 'E-2'`)).length).toBe(0);
  });

  it('the expiry (and the other STO dates) can be typed in, changed and cleared later; every change is audited', async () => {
    const id = await mk('E-3', 10);
    expect((await line('E-3')).expiry).toBeNull();
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { apptExpiry: '2026-12-30', expectedDate: '2026-12-12', createdDate: '2026-11-28' }, NOW));
    const l = await line('E-3'); expect([l.expiry, l.expected, l.created]).toEqual(['2026-12-30', '2026-12-12', '2026-11-28']);
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { apptExpiry: null }, NOW));
    expect((await line('E-3')).expiry).toBeNull();
    expect(Number((await db.query<{ n: number }>(`select count(*)::int n from audit_logs where entity = 'blinkit_stos' and action = 'update' and after::text like '%appointment_expiry%'`))[0].n)).toBeGreaterThanOrEqual(2);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { createdDate: null }, NOW))).rejects.toThrow(/STO date cannot be empty/);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { createdDate: '2027-01-01' }, NOW))).rejects.toThrow(/future/);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { apptExpiry: '2026-02-30' }, NOW))).rejects.toThrow(/valid date/);
  });

  it('dispatch and delivery use the picked day, or today in India when none is picked (not the database day)', async () => {
    const id = await mk('D-1', 40);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'dispatched', { qty: 35, date: '2026-12-10', today: NOW }));
    let l = await line('D-1'); expect([l.status, l.dd, l.qty_dispatched, l.short_dispatch]).toEqual(['dispatched', '2026-12-10', 35, 5]);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'delivered', { qty: 33, today: NOW }));
    l = await line('D-1'); expect([l.status, l.dl, l.qty_received, l.short_receipt]).toEqual(['delivered', NOW, 33, 2]);
    const id2 = await mk('D-2', 10);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id2, 'dispatched', { today: NOW }));
    expect((await line('D-2')).dd).toBe(NOW);
    const [t] = await db.query<{ at: string }>(`select occurred_at::text at from inventory_transactions where ref_id = $1::text and txn_type = 'dispatch_out'`, [(await line('D-1')).id]);
    expect(t.at.startsWith('2026-12-10')).toBe(true);        // the ledger carries the chosen day, not the moment of typing
  });

  it('refuses future dates and a delivery before the dispatch', async () => {
    const id = await mk('D-3', 10);
    await expect(db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'dispatched', { date: '2026-12-18', today: NOW }))).rejects.toThrow(/dispatch date cannot be in the future/);
    await expect(db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'dispatched', { date: '2026-02-31', today: NOW }))).rejects.toThrow(/valid date/);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'dispatched', { date: '2026-12-10', today: NOW }));
    await expect(db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'delivered', { date: '2026-12-09', today: NOW }))).rejects.toThrow(/delivery date cannot be earlier than the dispatch date/);
    expect((await line('D-3')).status).toBe('dispatched');   // nothing half-done
  });

  it('dispatch / delivered / cancelled dates can be corrected afterwards, with ordering checks', async () => {
    const id = (await line('D-1')).id;                       // delivered: dispatched 12-10, delivered 12-17
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { dispatchDate: '2026-12-08', deliveredDate: '2026-12-12' }, NOW));
    const l = await line('D-1'); expect([l.dd, l.dl]).toEqual(['2026-12-08', '2026-12-12']);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { deliveredDate: '2026-12-01' }, NOW))).rejects.toThrow(/earlier than the dispatch date/);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { dispatchDate: '2026-12-13' }, NOW))).rejects.toThrow(/earlier than the dispatch date/);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { deliveredDate: '2026-12-18' }, NOW))).rejects.toThrow(/future/);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { cancelledDate: '2026-12-01' }, NOW))).rejects.toThrow(/only exists once the line is cancelled/);
    const c = await mk('C-1', 5);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, c, 'cancelled', { reason: 'x', date: '2026-12-02', today: NOW }));
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, c, { cancelledDate: '2026-12-03' }, NOW));
    expect((await line('C-1')).cd).toBe('2026-12-03');
  });

  it('the dispatched quantity can be corrected: short follows, stock in the ledger follows', async () => {
    const id = await mk('S-1', 40);
    const before = await stock();
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'dispatched', { qty: 35, today: NOW }));
    expect(await stock()).toBe(before - 35);
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyDispatched: 30 }, NOW));
    let l = await line('S-1'); expect([l.qty_dispatched, l.short_dispatch]).toEqual([30, 10]);
    expect(await stock()).toBe(before - 30);                  // 5 came back
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyDispatched: 40 }, NOW));
    l = await line('S-1'); expect([l.qty_dispatched, l.short_dispatch]).toEqual([40, 0]);
    expect(await stock()).toBe(before - 40);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyDispatched: 41 }, NOW))).rejects.toThrow(/between 0 and 40/);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyReceived: 1 }, NOW))).rejects.toThrow(/once the line is delivered/);
    expect(await stock()).toBe(before - 40);
  });

  it('a hand dispatch of 0 that is later corrected to a real quantity takes the stock out then', async () => {
    const id = await mk('S-0', 12);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'dispatched', { qty: 0, today: NOW }));
    const before = await stock();
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyDispatched: 12 }, NOW));
    expect(await stock()).toBe(before - 12);
    expect((await line('S-0')).short_dispatch).toBe(0);
  });

  it('the received quantity can be corrected after delivery: short on delivery follows', async () => {
    const id = await mk('S-2', 20);
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'dispatched', { qty: 20, today: NOW }));
    await db.tx(ACTOR, tx => setBlinkitLineStatus(tx, ACTOR, id, 'delivered', { qty: 20, today: NOW }));
    expect((await line('S-2')).short_receipt).toBe(0);
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyReceived: 17 }, NOW));
    let l = await line('S-2'); expect([l.qty_received, l.short_receipt]).toEqual([17, 3]);
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyReceived: 21 }, NOW))).rejects.toThrow(/more than dispatched/);
    // lowering what was dispatched below what was received is refused; lowering it with received corrected too is fine
    await expect(db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyDispatched: 15 }, NOW))).rejects.toThrow(/more than dispatched/);
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyDispatched: 18, qtyReceived: 18 }, NOW));
    l = await line('S-2'); expect([l.qty_dispatched, l.short_dispatch, l.qty_received, l.short_receipt]).toEqual([18, 2, 18, 0]);
    const rows = (await db.tx(null, tx => listStoLines(tx, { ros: ['S-2'], shortOnly: true }, 1, 10))).rows;
    expect(rows).toHaveLength(1); expect(rows[0].short_receipt).toBe(0); expect(rows[0].dispatch_date).toBe(NOW);
  });

  it('a line that was imported (never went through this ledger) can have its quantity corrected without touching stock', async () => {
    const id = await mk('S-3', 30);
    await db.query(`update blinkit_sto_items set status = 'dispatched', qty_dispatched = 30, short_dispatch = 0, dispatch_date = '2026-12-05' where id = $1::uuid`, [id]);
    const before = await stock();
    await db.tx(ACTOR, tx => editBlinkitLine(tx, ACTOR, id, { qtyDispatched: 25 }, NOW));
    expect(await stock()).toBe(before);
    expect((await line('S-3')).short_dispatch).toBe(5);
  });

  it('short delivery raises its own alert and the quantity edit is audited', async () => {
    const lines = await db.tx(null, tx => loadAlertLines(tx, NOW));
    const s2 = (await db.query<any>(`select i.id from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id where s.ro_number='D-1'`))[0].id;
    expect(lines.find(l => l.id === s2)?.shortReceipt).toBe(2);
    const alerts = stoAlerts(lines, DEFAULT_SETTINGS, NOW);
    expect(alerts.some(a => a.kind === 'short_receipt' && a.ro === 'D-1' && a.value === 2)).toBe(true);
    expect(Number((await db.query<{ n: number }>(`select count(*)::int n from audit_logs where entity = 'blinkit_sto_items' and after::text like '%qty_dispatched%'`))[0].n)).toBeGreaterThanOrEqual(2);
  });
});

describe('Amazon: dates follow the same rules', () => {
  let db: Db; let p: string;
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    p = (await db.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty) values ('AZ1','AZ1','Az',10) returning id`))[0].id;
    await db.tx(ACTOR, tx => manualAdjustment(tx, ACTOR, { productId: p, delta: 500, reason: 'seed', idem: 'az-seed' }));
  }, 60000);
  const item = async (ref: string) => (await db.query<any>(`select i.id, i.status, i.dispatch_date::text dd, i.delivered_date::text dl from amazon_shipment_items i join amazon_shipments s on s.id = i.shipment_id where s.shipment_ref = $1`, [ref]))[0];

  it('uses the picked day or today in India, refuses future days, and a delivery before the dispatch', async () => {
    await db.tx(ACTOR, tx => createShipment(tx, ACTOR, { ref: 'A-1', items: [{ productId: p, qty: 10, boxQty: 1 }] }));
    let it = await item('A-1');
    await expect(db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, it.id, 'dispatched', '2026-12-18', NOW))).rejects.toThrow(/future/);
    await expect(db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, it.id, 'dispatched', '2026-02-31', NOW))).rejects.toThrow(/valid date/);
    await db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, it.id, 'dispatched', null, NOW));
    it = await item('A-1'); expect(it.dd).toBe(NOW);
    await expect(db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, it.id, 'delivered', '2026-12-10', NOW))).rejects.toThrow(/earlier than the dispatch date/);
    await db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, it.id, 'delivered', NOW, NOW));
    expect((await item('A-1')).dl).toBe(NOW);
  });

  it('editing dispatch / delivery dates keeps them in order', async () => {
    await db.tx(ACTOR, tx => createShipment(tx, ACTOR, { ref: 'A-2', items: [{ productId: p, qty: 10, boxQty: 1 }] }));
    const it = await item('A-2');
    await db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, it.id, 'dispatched', '2026-12-05', NOW));
    await db.tx(ACTOR, tx => setAmazonLineStatus(tx, ACTOR, it.id, 'delivered', '2026-12-08', NOW));
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, it.id, { deliveredDate: '2026-12-04' }, NOW))).rejects.toThrow(/earlier than the dispatch date/);
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, it.id, { dispatchDate: '2026-12-09' }, NOW))).rejects.toThrow(/earlier than the dispatch date/);
    await db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, it.id, { dispatchDate: '2026-12-10', deliveredDate: '2026-12-12' }, NOW));
    const l = await item('A-2'); expect([l.dd, l.dl]).toEqual(['2026-12-10', '2026-12-12']);
    await expect(db.tx(ACTOR, tx => editShipmentLine(tx, ACTOR, it.id, { apptDate: '2026-02-31' }, NOW))).rejects.toThrow(/valid appointment date/);
  });
});
