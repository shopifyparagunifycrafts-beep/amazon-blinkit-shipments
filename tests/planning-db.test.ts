import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import { readWorkbook, sha256 } from '@/lib/import/common';
import { parseAmazonWorkbook } from '@/lib/import/amazon';
import { parseBlinkitWorkbook } from '@/lib/import/blinkit';
import { commitAmazon, commitBlinkit } from '@/lib/services/import-commit';
import { computePlan, savePlanningRun, decide, createOrdersFromDecisions, receiveOrderLine } from '@/lib/services/planning';
import { reconcile, recordInward, manualAdjustment } from '@/lib/services/inventory';
import { saveSettings, loadSettings } from '@/lib/services/settings';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';

const AZ = process.env.AZ_FILE ?? 'C:/Users/DELL/Downloads/AZ SHIPMENT DETAILS .xlsx';
const BL = process.env.BL_FILE ?? 'C:/Users/DELL/Downloads/BLINKIT INVENTORY REQUIRMENT.xlsx';
const has = fs.existsSync(AZ) && fs.existsSync(BL);
const U = '33333333-3333-3333-3333-333333333333';
const ASOF = '2026-12-04';

describe.skipIf(!has)('purchase decision workflow on imported data', () => {
  let db: Db; let runId: string;
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    const a = fs.readFileSync(AZ), b = fs.readFileSync(BL);
    const o = (f: string, buf: Buffer) => ({ actor: U, fileName: f, fileSha256: sha256(buf), snapshotDate: ASOF, fgAsOpeningBalance: true });
    await db.tx(U, tx => commitAmazon(tx, parseAmazonWorkbook(readWorkbook(a)), o('a', a)));
    await db.tx(U, tx => commitBlinkit(tx, parseBlinkitWorkbook(readWorkbook(b)), o('b', b)));
  }, 240000);

  it('plan covers every active SKU and each recommendation is traceable', async () => {
    const { rows } = await db.tx(U, tx => computePlan(tx, ASOF));
    expect(rows.length).toBeGreaterThan(600);
    const recs = rows.filter(r => r.recommendedQty > 0);
    expect(recs.length).toBeGreaterThan(10);
    for (const r of recs.slice(0, 50)) {
      expect(r.trace.length).toBeGreaterThan(10);
      expect(r.recommendedQty % r.inputs.product.boxQty === 0 || r.recommendedQty === (r.inputs.product.moq ?? 0)).toBe(true);
      expect(Math.abs(r.netRequirement - (r.projectedDemand + r.safetyStock - r.netAvailable))).toBeLessThan(1e-6);
    }
  }, 120000);

  it("Blinkit requirement in the plan equals the open (undispatched) STO quantity — nothing doubled", async () => {
    const { rows } = await db.tx(U, tx => computePlan(tx, ASOF));
    const planTotal = rows.reduce((a, r) => a + r.blinkitRequirement, 0);
    const [t] = await db.query<{ n: string }>(`select coalesce(sum(greatest(qty_required-qty_dispatched,0)),0)::int n from blinkit_sto_items where status='planned' and product_id is not null`);
    expect(planTotal).toBe(Number(t.n));
  });

  it('Amazon planned lines are part of the Amazon requirement (not reserved as well)', async () => {
    const { rows } = await db.tx(U, tx => computePlan(tx, ASOF));
    const withPlanned = rows.filter(r => r.inputs.amazon.plannedQty > 0);
    expect(withPlanned.length).toBeGreaterThan(0);
    for (const r of withPlanned) { expect(r.amazonRequirement).toBeGreaterThanOrEqual(r.inputs.amazon.plannedQty); expect(r.reservedStock).toBe(r.inputs.stock.manualReserved); }
  });

  it('freezing a run is immutable; manual approval is stored beside, never over, the recommendation', async () => {
    const r = await db.tx(U, tx => savePlanningRun(tx, U, ASOF)); runId = r.runId;
    const [rec] = await db.query<{ id: string; recommended_qty: number }>(`select id, recommended_qty from purchase_recommendations where run_id=$1::uuid and recommended_qty > 0 order by recommended_qty desc limit 1`, [runId]);
    await db.tx(U, tx => decide(tx, U, { recommendationId: rec.id, status: 'approved', approvedQty: rec.recommended_qty + 7, remarks: 'rounded up for packing' }));
    const [after] = await db.query<{ recommended_qty: number }>(`select recommended_qty from purchase_recommendations where id=$1::uuid`, [rec.id]);
    expect(after.recommended_qty).toBe(rec.recommended_qty);
    const [d] = await db.query<{ approved_qty: number; status: string }>(`select approved_qty, status from purchase_decisions where recommendation_id=$1::uuid`, [rec.id]);
    expect(d.approved_qty).toBe(rec.recommended_qty + 7); expect(d.status).toBe('approved');
    await expect(db.query(`update purchase_recommendations set recommended_qty = 1 where id=$1::uuid`, [rec.id])).rejects.toThrow(/immutable/);
  }, 120000);

  it('held / excluded decisions are never turned into orders', async () => {
    const recs = await db.query<{ id: string }>(`select id from purchase_recommendations where run_id=$1::uuid and recommended_qty > 0 order by recommended_qty limit 2`, [runId]);
    await db.tx(U, tx => decide(tx, U, { recommendationId: recs[0].id, status: 'held', remarks: 'waiting for fabric' }));
    await db.tx(U, tx => decide(tx, U, { recommendationId: recs[1].id, status: 'excluded' }));
    const ds = await db.query<{ id: string }>(`select id from purchase_decisions where recommendation_id = any($1::uuid[])`, [recs.map(r => r.id)]);
    await expect(db.tx(U, tx => createOrdersFromDecisions(tx, U, ds.map(d => d.id), {}))).rejects.toThrow(/Nothing to order/);
  });

  it('approved quantity becomes a manufacturing order; it counts as confirmed incoming and removes the shortage', async () => {
    const [d] = await db.query<{ id: string; approved_qty: number; product_id: string }>(`select d.id, d.approved_qty, r.product_id from purchase_decisions d join purchase_recommendations r on r.id=d.recommendation_id where d.status='approved' limit 1`);
    const made = await db.tx(U, tx => createOrdersFromDecisions(tx, U, [d.id], { expectedDate: '2026-12-20', notes: 'test' }));
    expect(made[0].number).toMatch(/^(MO|PO)-\d{5}$/);
    const again = db.tx(U, tx => createOrdersFromDecisions(tx, U, [d.id], {}));
    await expect(again).rejects.toThrow(/Nothing to order/);            // cannot order the same decision twice
    const { rows } = await db.tx(U, tx => computePlan(tx, ASOF));
    const row = rows.find(r => r.productId === d.product_id)!;
    expect(row.confirmedIncoming).toBe(d.approved_qty);
    const [recOf] = await db.query<{ recommendation_id: string }>(`select recommendation_id from purchase_decisions where id=$1::uuid`, [d.id]);
    await expect(db.tx(U, tx => decide(tx, U, { recommendationId: recOf.recommendation_id, status: 'held' }))).rejects.toThrow(/already produced an order/);
  }, 120000);

  it('receiving goods posts to the ledger once, supports partial receipt, and reconciles', async () => {
    const isMo = (await db.query(`select 1 from manufacturing_order_items limit 1`)).length > 0;
    const [it] = await db.query<{ id: string; product_id: string; qty_ordered: number }>(isMo ? `select id, product_id, qty_ordered from manufacturing_order_items limit 1` : `select id, product_id, qty_ordered from purchase_order_items limit 1`);
    const stock = async () => Number((await db.query<{ q: string }>(`select coalesce(sum(qty_on_hand),0)::int q from inventory_balances where product_id=$1::uuid`, [it.product_id]))[0].q);
    const s0 = await stock(); const half = Math.floor(it.qty_ordered / 2) || 1;
    await db.tx(U, tx => receiveOrderLine(tx, U, { kind: isMo ? 'mo' : 'po', itemId: it.id, qty: half, idem: 'r1' }));
    await db.tx(U, tx => receiveOrderLine(tx, U, { kind: isMo ? 'mo' : 'po', itemId: it.id, qty: half, idem: 'r1' }));  // double-click
    expect(await stock()).toBe(s0 + half);
    await expect(db.tx(U, tx => receiveOrderLine(tx, U, { kind: isMo ? 'mo' : 'po', itemId: it.id, qty: it.qty_ordered, idem: 'r2' }))).rejects.toThrow(/more than ordered/);
    await db.tx(U, tx => receiveOrderLine(tx, U, { kind: isMo ? 'mo' : 'po', itemId: it.id, qty: it.qty_ordered - half, idem: 'r3' }));
    expect(await stock()).toBe(s0 + it.qty_ordered);
    expect(await db.tx(U, tx => reconcile(tx))).toEqual([]);
  }, 120000);

  it('inward is idempotent and manual adjustments need a reason; stock can never go negative by hand', async () => {
    const [p] = await db.query<{ id: string }>(`select id from products where sku = 'ICEIMP12'`);
    const s = async () => Number((await db.query<{ q: string }>(`select qty_on_hand q from inventory_balances where product_id=$1::uuid and warehouse_id=(select id from warehouses where kind='factory')`, [p.id]))[0].q);
    const s0 = await s();
    await db.tx(U, tx => recordInward(tx, U, { date: '2026-12-05', productId: p.id, qty: 250, idem: 'form-1', source: 'Factory' }));
    const dup = await db.tx(U, tx => recordInward(tx, U, { date: '2026-12-05', productId: p.id, qty: 250, idem: 'form-1' }));
    expect(dup.duplicate).toBe(true); expect(await s()).toBe(s0 + 250);
    await expect(db.tx(U, tx => manualAdjustment(tx, U, { productId: p.id, delta: -5, reason: '  ', idem: 'a1' }))).rejects.toThrow(/reason/);
    await expect(db.tx(U, tx => manualAdjustment(tx, U, { productId: p.id, delta: -(s0 + 251), reason: 'recount', idem: 'a2' }))).rejects.toThrow(/Insufficient stock/);
    expect(await db.tx(U, tx => reconcile(tx))).toEqual([]);
  }, 60000);

  it('settings changes are validated, applied to the next run, and audited', async () => {
    await expect(db.tx(U, tx => saveSettings(tx, U, { 'velocity.weight_7d': 0.9 }))).rejects.toThrow(/add up to 1/);
    await db.tx(U, tx => saveSettings(tx, U, { 'planning.safety_days': 14, 'amazon.cover_days': 45 }));
    const s = await db.tx(U, tx => loadSettings(tx));
    expect(s.planning.safetyDays).toBe(14); expect(s.amazon.coverDays).toBe(45);
    const a = await db.query<{ actor: string }>(`select actor from audit_logs where entity='planning_settings' and entity_id='amazon.cover_days'`);
    expect(a.length).toBeGreaterThan(0); expect(a[0].actor).toBe(U);
    await expect(db.tx(U, tx => saveSettings(tx, U, { 'nope.key': 1 }))).rejects.toThrow(/Unknown setting/);
  });
});
