import type { Tx } from '../db/types';
import { amazonReplenishment, blendedVelocity, roundToBox, type AmazonResult } from '../engine/amazon';
import type { Settings } from '../engine/settings';
import type { Godown } from '../godowns';
import { godownWarehouse, postTxn, sourceWarehouse } from './inventory';
import { audit } from './audit';
import { today } from '../cn';
import { isRealDate, ledgerTime, notBefore, notFuture } from '../dates';

export interface AmazonPlanRow extends AmazonResult {
  productId: string; asin: string | null; name: string | null; boxQty: number; hsn: string | null; declaredValue: number | null;
  sales7: number; sales15: number; sales30: number; needs: boolean;
}

/** One row per Amazon SKU: stock, sales, shipments, requirement and box maths — all from the engine, nothing stored. */
export async function amazonPlanRows(tx: Tx, s: Settings): Promise<AmazonPlanRow[]> {
  const rows = await tx.query<any>(`
    with fba as (
      select product_id,
             sum(in_transit_between_fc + ending_balance)::int total,
             coalesce(sum(in_transit_between_fc + ending_balance) filter (where upper(fc_code) <> all($1::text[])),0)::int sellable
        from amazon_fba_stock where snapshot_date = (select max(snapshot_date) from amazon_fba_stock) group by 1),
    snap as (select distinct on (product_id) product_id, sales_7d::float s7, sales_15d::float s15, sales_30d::float s30 from amazon_sales_snapshots order by product_id, snapshot_date desc),
    az as (select product_id, coalesce(sum(qty) filter (where status='planned'),0)::int planned, coalesce(sum(qty) filter (where status='dispatched'),0)::int transit from amazon_shipment_items group by 1),
    asin as (select distinct on (product_id) product_id, value from sku_identifiers where kind='asin' order by product_id, created_at)
    select p.id, p.sku, p.display_sku, p.name, p.box_qty, p.hsn_code, p.declared_value::float declared, asin.value asin,
           coalesce(fba.total,0) fba_total, coalesce(fba.sellable,0) fba_sellable, coalesce(snap.s7,0) s7, coalesce(snap.s15,0) s15, coalesce(snap.s30,0) s30,
           coalesce(az.planned,0) planned, coalesce(az.transit,0) transit, coalesce(r.restricted,false) restricted
      from products p left join fba on fba.product_id=p.id left join snap on snap.product_id=p.id left join az on az.product_id=p.id
      left join asin on asin.product_id=p.id left join amazon_restrictions r on r.product_id=p.id
     where p.active and (p.sold_on_amazon or snap.product_id is not null or fba.product_id is not null)
     order by p.sku`, [s.amazon.excludedFcCodes]);
  return rows.map((r: any) => {
    const res = amazonReplenishment({ sku: r.sku, restricted: r.restricted, sales7: r.s7, sales15: r.s15, sales30: r.s30, boxQty: r.box_qty,
      fba: [{ fc: 'SELLABLE', inTransitBetweenFc: 0, endingBalance: r.fba_sellable }], plannedQty: r.planned, inTransitQty: r.transit }, s);
    return { ...res, fbaTotal: r.fba_total, productId: r.id, asin: r.asin, name: r.name, boxQty: r.box_qty, hsn: r.hsn_code, declaredValue: r.declared, sales7: r.s7, sales15: r.s15, sales30: r.s30,
      needs: res.required > 0, sku: r.display_sku ?? r.sku };
  });
}

export async function setRestriction(tx: Tx, actor: string, productId: string, restricted: boolean, reason: string | null) {
  await tx.query(`insert into amazon_restrictions (product_id, restricted, reason, changed_by, changed_at) values ($1::uuid,$2,$3,$4::uuid,now())
    on conflict (product_id) do update set restricted = excluded.restricted, reason = excluded.reason, changed_by = excluded.changed_by, changed_at = now()`, [productId, restricted, reason, actor]);
}

/** Creates a shipment with PLANNED lines. Restricted SKUs are rejected on the server regardless of what the screen sent. */
export async function createShipment(tx: Tx, actor: string, s: { ref: string; appointmentDate?: string | null; appointmentTime?: string | null; items: { productId: string; qty: number; boxQty?: number | null }[] }) {
  const ref = s.ref.trim(); if (!ref) throw new Error('Shipment ID is required');
  const items = s.items.filter(i => i.qty > 0); if (!items.length) throw new Error('Add at least one SKU with a quantity');
  const restricted = await tx.query<{ sku: string }>(`select p.sku from amazon_restrictions r join products p on p.id=r.product_id where r.restricted and r.product_id = any($1::uuid[])`, [items.map(i => i.productId)]);
  if (restricted.length) throw new Error(`Restricted SKUs cannot be shipped until an authorised user lifts the restriction: ${restricted.map(r => r.sku).join(', ')}`);
  const dup = await tx.query(`select 1 from amazon_shipments where shipment_ref = $1`, [ref]);
  if (dup.length) throw new Error(`Shipment ${ref} already exists`);
  const [h] = await tx.query<{ id: string }>(`insert into amazon_shipments (shipment_ref, appointment_date, appointment_time, created_by) values ($1,$2::date,$3,$4::uuid) returning id`, [ref, s.appointmentDate ?? null, s.appointmentTime ?? null, actor]);
  for (const i of items) {
    const [row] = await tx.query<{ id: string }>(`insert into amazon_shipment_items (shipment_id, product_id, qty, box_qty, status) values ($1::uuid,$2::uuid,$3,$4,'planned') returning id`, [h.id, i.productId, Math.round(i.qty), i.boxQty ?? null]);
    await tx.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source) values ('amazon_item',$1::uuid,null,'planned',$2::uuid,'manual')`, [row.id, actor]);
  }
  return { id: h.id, lines: items.length };
}

const NEXT: Record<string, string[]> = { planned: ['dispatched', 'cancelled'], dispatched: ['delivered', 'cancelled'], delivered: [], cancelled: [], needs_review: ['planned', 'dispatched', 'delivered', 'cancelled'], expired: [] };

/** Manual status change. Dispatch takes stock out of the factory through the ledger; cancelling a dispatched line puts it back. */
export async function setAmazonLineStatus(tx: Tx, actor: string, itemId: string, to: 'planned' | 'dispatched' | 'delivered' | 'cancelled', date?: string | null, now: string = today(), from: Godown = 'A16') {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty, i.product_id, i.dispatch_date::text dispatch_date, s.shipment_ref from amazon_shipment_items i join amazon_shipments s on s.id=i.shipment_id where i.id=$1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found');
  if (!NEXT[it.status]?.includes(to)) throw new Error(`A ${it.status} line cannot become ${to}`);
  // The day recorded: the one the user picked, otherwise today in India (not the database's UTC day).
  if (date && !isRealDate(date)) throw new Error('Enter a valid date');
  const on = date || now;
  if (to === 'dispatched') notFuture(on, now, 'The dispatch date');
  if (to === 'delivered') { notFuture(on, now, 'The delivery date'); notBefore(on, it.dispatch_date, 'The delivery date', 'the dispatch date'); }
  if (to === 'dispatched' && it.status !== 'needs_review') { const wh = await godownWarehouse(tx, from); await postTxn(tx, { productId: it.product_id, warehouseId: wh.id, allowNegative: wh.allowNegative, type: 'dispatch_out', qty: -it.qty, occurred: ledgerTime(on, now), refType: 'amazon_item', refId: it.id, remarks: `Amazon ${it.shipment_ref} dispatched`, idem: 'amz-dispatch:' + it.id, actor }); }
  if (to === 'cancelled' && it.status === 'dispatched') { const wh = await sourceWarehouse(tx, 'amazon_item', it.id); await postTxn(tx, { productId: it.product_id, warehouseId: wh.id, allowNegative: wh.allowNegative, type: 'adjustment', qty: it.qty, occurred: ledgerTime(date || now, now), refType: 'amazon_item', refId: it.id, remarks: `Amazon ${it.shipment_ref} cancelled after dispatch — stock returned`, idem: 'amz-cancel:' + it.id, actor }); }
  await tx.query(`update amazon_shipment_items set status=$2::line_status, dispatch_date = case when $2 = 'dispatched' then $3::date else dispatch_date end,
      delivered_date = case when $2 = 'delivered' then $3::date else delivered_date end, conflict_note = null where id=$1::uuid`, [itemId, to, on]);
  await tx.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source) values ('amazon_item',$1::uuid,$2,$3,$4::uuid,'manual')`, [itemId, it.status, to, actor]);
}

export async function savePlan(tx: Tx, actor: string, name: string, s: Settings, rows: AmazonPlanRow[], adjust: Record<string, { qty?: number | null; remarks?: string }>) {
  const [p] = await tx.query<{ id: string }>(`insert into amazon_plans (name, settings, created_by) values ($1,$2::jsonb,$3::uuid) returning id`, [name, JSON.stringify(s), actor]);
  for (const r of rows.filter(r => r.needs || adjust[r.productId]?.qty != null)) {
    const a = adjust[r.productId]; const aq = a?.qty ?? null;
    await tx.query(`insert into amazon_plan_items (plan_id, product_id, system_required, system_qty, system_boxes, adjusted_qty, adjusted_boxes, remarks, calc) values ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
      [p.id, r.productId, r.required, r.recommendedQty, r.recommendedBoxes, aq, aq == null ? null : roundToBox(aq, r.boxQty, s.amazon).boxes, a?.remarks ?? null, JSON.stringify(r.trace)]);
  }
  return p.id;
}
/** Removes a saved plan (its lines go with it). Shipments already created from it are not touched. */
export async function deletePlan(tx: Tx, actor: string, id: string) {
  const [p] = await tx.query<{ name: string; items: number }>(`select a.name, (select count(*)::int from amazon_plan_items i where i.plan_id = a.id) items from amazon_plans a where a.id = $1::uuid for update`, [id]);
  if (!p) throw new Error('This plan was already deleted');
  await tx.query(`delete from amazon_plans where id = $1::uuid`, [id]);
  await audit(tx, actor, 'delete', 'amazon_plans', id, { name: p.name, skus: p.items }, null);
}
export { blendedVelocity };

export interface AmazonLineRow { id: string; ref: string; apptDate: string | null; apptTime: string | null; sku: string; qty: number; boxes: number | null; status: string; dispatchDate: string | null; deliveredDate: string | null; note: string | null; restricted: boolean; godown: string | null }
export async function amazonLines(tx: Tx): Promise<AmazonLineRow[]> {
  const rows = await tx.query<any>(`select i.id, s.shipment_ref ref, s.appointment_date::text appt_date, s.appointment_time appt_time, p.display_sku sku, i.qty, i.box_qty, i.status, i.dispatch_date::text dispatch_date, i.delivered_date::text delivered_date, i.conflict_note,
      coalesce(r.restricted,false) restricted,
      case when i.status in ('dispatched','delivered') then (select case w.code when 'A88' then 'A-88' else 'A-16' end from inventory_transactions t join warehouses w on w.id = t.warehouse_id where t.ref_type = 'amazon_item' and t.ref_id = i.id::text and t.txn_type = 'dispatch_out' order by t.id desc limit 1) end godown
    from amazon_shipment_items i join amazon_shipments s on s.id=i.shipment_id join products p on p.id=i.product_id left join amazon_restrictions r on r.product_id=p.id
    order by s.appointment_date desc nulls last, s.shipment_ref desc, p.sku`);
  return rows.map((r: any) => ({ id: r.id, ref: r.ref, apptDate: r.appt_date, apptTime: r.appt_time, sku: r.sku, qty: r.qty, boxes: r.box_qty, status: r.status, dispatchDate: r.dispatch_date, deliveredDate: r.delivered_date, note: r.conflict_note, restricted: r.restricted, godown: r.godown }));
}

export async function amazonFbaRows(tx: Tx, s: Settings) {
  const rows = await tx.query<any>(`select f.snapshot_date::text snapshot_date, p.display_sku sku, f.fc_code, f.in_transit_between_fc, f.ending_balance
    from amazon_fba_stock f join products p on p.id=f.product_id where f.snapshot_date = (select max(snapshot_date) from amazon_fba_stock) order by p.sku, f.fc_code`);
  const ex = new Set(s.amazon.excludedFcCodes.map(x => x.toUpperCase()));
  return rows.map((r: any) => ({ date: r.snapshot_date as string, sku: r.sku as string, fc: r.fc_code as string, inTransit: r.in_transit_between_fc as number, ending: r.ending_balance as number, excluded: ex.has(String(r.fc_code).toUpperCase()) }));
}

export async function amazonRestrictions(tx: Tx) {
  return tx.query<{ product_id: string; sku: string; name: string | null; reason: string | null; changed_at: string; by: string | null }>(
    `select r.product_id, p.display_sku sku, p.name, r.reason, r.changed_at::text, u.full_name by from amazon_restrictions r join products p on p.id=r.product_id left join profiles u on u.id=r.changed_by where r.restricted order by p.sku`);
}

export async function amazonPlans(tx: Tx) {
  return tx.query<{ id: string; name: string; created_at: string; items: number; adjusted: number; by: string | null }>(
    `select a.id, a.name, a.created_at::text, (select count(*)::int from amazon_plan_items i where i.plan_id=a.id) items, (select count(*)::int from amazon_plan_items i where i.plan_id=a.id and i.adjusted_qty is not null) adjusted, u.full_name by
       from amazon_plans a left join profiles u on u.id=a.created_by order by a.created_at desc limit 20`);
}
