import type { Tx } from '../db/types';
import { amazonReplenishment, blendedVelocity } from '../engine/amazon';
import { planSku, type PlanningInput, type PlanningResult } from '../engine/planning';
import type { Settings } from '../engine/settings';
import { loadSettings } from './settings';
import { factoryId, postTxn } from './inventory';

/** Everything the consolidated engine needs, aggregated in the database (one pass, no per-SKU round trips). */
export async function loadPlanningInputs(tx: Tx, s: Settings, asOf: string, onlyProductId: string | null = null): Promise<PlanningInput[]> {
  const rows = await tx.query<any>(`
    with fg as (
      select b.product_id, true recorded, sum(b.qty_on_hand)::int qty, sum(b.qty_reserved)::int reserved
        from inventory_balances b join warehouses w on w.id = b.warehouse_id and w.kind = 'factory' group by 1),
    snap as (select distinct on (product_id) product_id, sales_7d, sales_15d, sales_30d from amazon_sales_snapshots order by product_id, snapshot_date desc),
    fba as (
      select product_id,
             sum(in_transit_between_fc + ending_balance) filter (where upper(fc_code) <> all($1::text[]))::int sellable
        from amazon_fba_stock where snapshot_date = (select max(snapshot_date) from amazon_fba_stock) group by 1),
    az as (select product_id,
             coalesce(sum(qty) filter (where status = 'planned'),0)::int planned,
             coalesce(sum(qty) filter (where status = 'dispatched'),0)::int transit
             from amazon_shipment_items group by 1),
    bl as (select product_id,
             coalesce(sum(greatest(qty_required - qty_dispatched, 0)) filter (where status = 'planned' and (not status_blank or $2::boolean)),0)::int open_out,
             coalesce(sum(qty_dispatched) filter (where status = 'dispatched' and coalesce(dispatch_date, (select created_date from blinkit_stos s where s.id = sto_id)) > $3::date - $4::int),0)::int transit,
             coalesce(sum(qty_dispatched) filter (where status in ('dispatched','delivered') and coalesce(dispatch_date, delivered_date, (select created_date from blinkit_stos s where s.id = sto_id)) > $3::date - 7),0)::int d7,
             coalesce(sum(qty_dispatched) filter (where status in ('dispatched','delivered') and coalesce(dispatch_date, delivered_date, (select created_date from blinkit_stos s where s.id = sto_id)) > $3::date - 15),0)::int d15,
             coalesce(sum(qty_dispatched) filter (where status in ('dispatched','delivered') and coalesce(dispatch_date, delivered_date, (select created_date from blinkit_stos s where s.id = sto_id)) > $3::date - 30),0)::int d30
             from blinkit_sto_items where product_id is not null group by 1),
    mo as (select product_id, sum(qty_ordered - qty_received)::int open_qty from manufacturing_order_items i join manufacturing_orders o on o.id = i.mo_id where o.status in ('approved','in_progress') group by 1),
    po as (select product_id, sum(qty_ordered - qty_received)::int open_qty from purchase_order_items i join purchase_orders o on o.id = i.po_id where o.status in ('approved','in_progress') group by 1),
    ov as (select product_id,
             coalesce(sum(value) filter (where kind = 'fixed_qty'),0) fixed, coalesce(sum(value) filter (where kind = 'daily_rate'),0) rate
             from demand_overrides where (valid_from is null or valid_from <= $3::date) and (valid_to is null or valid_to >= $3::date) group by 1),
    upc as (select distinct on (product_id) product_id, value from sku_identifiers where kind = 'upc' order by product_id, created_at)
    select p.*, upc.value as upc, coalesce(fg.recorded,false) fg_recorded, coalesce(fg.qty,0) fg_qty, coalesce(fg.reserved,0) fg_reserved,
           coalesce(snap.sales_7d,0)::float s7, coalesce(snap.sales_15d,0)::float s15, coalesce(snap.sales_30d,0)::float s30,
           coalesce(fba.sellable,0) fba_sellable, coalesce(az.planned,0) az_planned, coalesce(az.transit,0) az_transit,
           coalesce(r.restricted,false) restricted,
           coalesce(bl.open_out,0) bl_open, coalesce(bl.transit,0) bl_transit, coalesce(bl.d7,0) d7, coalesce(bl.d15,0) d15, coalesce(bl.d30,0) d30,
           coalesce(mo.open_qty,0) mo_open, coalesce(po.open_qty,0) po_open, coalesce(ov.fixed,0)::float ov_fixed, coalesce(ov.rate,0)::float ov_rate
      from products p
      left join fg on fg.product_id = p.id left join snap on snap.product_id = p.id left join fba on fba.product_id = p.id
      left join az on az.product_id = p.id left join bl on bl.product_id = p.id left join mo on mo.product_id = p.id
      left join po on po.product_id = p.id left join ov on ov.product_id = p.id left join upc on upc.product_id = p.id
      left join amazon_restrictions r on r.product_id = p.id
     where p.active and ($5::uuid is null or p.id = $5::uuid)`, [s.amazon.excludedFcCodes, s.blinkit.blankStatusCountsAsRequired, asOf, s.blinkit.staleAfterDays, onlyProductId]);

  return rows.map((r: any): PlanningInput => {
    const sourcing = r.sourcing as 'manufacture' | 'purchase' | 'both';
    const amzVel = blendedVelocity(r.s7, r.s15, r.s30, s.velocity);
    const amz = amazonReplenishment({ sku: r.sku, restricted: !!r.restricted, sales7: r.s7, sales15: r.s15, sales30: r.s30, boxQty: r.box_qty, fba: [{ fc: 'ALL', inTransitBetweenFc: 0, endingBalance: r.fba_sellable }], plannedQty: r.az_planned, inTransitQty: r.az_transit }, s);
    return {
      product: { productId: r.id, sku: r.sku, name: r.name, upc: r.upc, boxQty: r.box_qty, moq: r.moq, safetyStockQty: r.safety_stock_qty, minStockLevel: r.min_stock_level,
        mfgLeadTimeDays: r.mfg_lead_time_days, supplierLeadTimeDays: r.supplier_lead_time_days, sourcing, unitCost: r.unit_cost == null ? null : Number(r.unit_cost), landingRate: r.landing_rate == null ? null : Number(r.landing_rate), mrp: r.mrp == null ? null : Number(r.mrp) },
      amazon: { restricted: !!r.restricted, dailyVelocity: amzVel, immediateRequirement: Math.max(0, amz.required), fbaSellable: r.fba_sellable, inTransit: r.az_transit, planned: r.az_planned, plannedQty: r.az_planned },
      blinkit: { openOutstanding: r.bl_open, inTransit: r.bl_transit, dailyVelocity: blendedVelocity(r.d7, r.d15, r.d30, s.velocity) },
      sales: { s7: r.s7, s15: r.s15, s30: r.s30 },
      other: { fixedQty: r.ov_fixed, dailyRate: r.ov_rate },
      stock: { fg: r.fg_qty, manualReserved: r.fg_reserved, amazonPlannedQty: r.az_planned, recorded: r.fg_recorded },
      incoming: { openMo: r.mo_open, openPo: r.po_open },
    };
  });
}

export interface PlanRow extends PlanningResult { name: string | null; upc: string | null; sales7: number; sales15: number; sales30: number; inputs: PlanningInput }

export async function computePlan(tx: Tx, asOf: string, s?: Settings, onlyProductId: string | null = null): Promise<{ rows: PlanRow[]; settings: Settings }> {
  const settings = s ?? await loadSettings(tx);
  const inputs = await loadPlanningInputs(tx, settings, asOf, onlyProductId);                     // one query carries the sales figures too
  const rows = inputs.map(i => ({ ...planSku(i, settings), name: i.product.name, upc: i.product.upc, sales7: i.sales?.s7 ?? 0, sales15: i.sales?.s15 ?? 0, sales30: i.sales?.s30 ?? 0, inputs: i }));
  return { rows, settings };
}

/** When the Amazon reports were last uploaded (nothing to compute from without them). */
export async function amazonFeed(tx: Tx) {
  const [r] = await tx.query<{ salesDate: string | null; salesSkus: number; fbaDate: string | null }>(
    `select (select max(snapshot_date)::text from amazon_sales_snapshots) "salesDate", (select count(distinct product_id)::int from amazon_sales_snapshots) "salesSkus", (select max(snapshot_date)::text from amazon_fba_stock) "fbaDate"`);
  return r;
}

/** Freezes a system recommendation. Rows are immutable afterwards; decisions are stored separately. */
export async function savePlanningRun(tx: Tx, actor: string, asOf: string) {
  const { rows, settings } = await computePlan(tx, asOf);
  const actionable = rows.filter(r => r.recommendedQty > 0 || r.grossRequirement > 0 || r.priority !== 'No Action');
  const summary = {
    skus: rows.length, recommended: actionable.filter(r => r.recommendedQty > 0).length,
    units: rows.reduce((a, r) => a + r.recommendedQty, 0), value: rows.reduce((a, r) => a + (r.estValue ?? 0), 0),
  };
  const [run] = await tx.query<{ id: string }>(`insert into planning_runs (created_by, as_of, settings, summary) values ($1::uuid,$2::date,$3::jsonb,$4::jsonb) returning id`, [actor, asOf, JSON.stringify(settings), JSON.stringify(summary)]);
  const toSave = rows.filter(r => r.recommendedQty > 0 || r.grossRequirement > 0 || r.fgStock > 0 || r.projectedDemand > 0);
  const chunk = 400;
  for (let i = 0; i < toSave.length; i += chunk) {
    const part = toSave.slice(i, i + chunk).map(r => ({
      product_id: r.productId, amz: r.amazonRequirement, bl: r.blinkitRequirement, oth: r.otherRequirement, gross: r.grossRequirement,
      fg: r.fgStock, res: r.reservedStock, av: r.availableStock, inc: r.confirmedIncoming, net_av: r.netAvailable, proj: r.projectedDemand, safety: r.safetyStock, net_req: r.netRequirement,
      rec: r.recommendedQty, purch: r.recommendedPurchase, manu: r.recommendedManufacture, val: r.estValue, prio: r.priority, over: r.overstock,
      inputs: r.inputs, calc: { trace: r.trace, leadTimeDays: r.leadTimeDays, horizonDays: r.horizonDays, coverDays: r.coverDays, dailyDemand: r.dailyDemand, valuationNote: r.valuationNote },
    }));
    await tx.query(`insert into purchase_recommendations (run_id, product_id, amazon_requirement, blinkit_requirement, other_requirement, gross_requirement, fg_stock, reserved_stock, available_stock, confirmed_incoming,
        net_available, projected_demand, safety_stock, net_requirement, recommended_qty, recommended_purchase, recommended_manufacture, est_value, priority, overstock, inputs, calc)
      select $2::uuid, x.product_id::uuid, x.amz, x.bl, x.oth, x.gross, x.fg, x.res, x.av, x.inc, x.net_av, x.proj, x.safety, x.net_req, x.rec, x.purch, x.manu, x.val, x.prio, x.over, x.inputs, x.calc
      from jsonb_to_recordset($1::jsonb) as x(product_id text, amz numeric, bl numeric, oth numeric, gross numeric, fg int, res int, av int, inc int, net_av int, proj numeric, safety numeric, net_req numeric, rec int, purch int, manu int, val numeric, prio text, over bool, inputs jsonb, calc jsonb)`,
      [JSON.stringify(part), run.id]);
  }
  await tx.query(`insert into purchase_decisions (recommendation_id, status)
    select id, 'pending' from purchase_recommendations where run_id = $1::uuid and recommended_qty > 0`, [run.id]);
  return { runId: run.id, summary };
}

export type DecisionInput = { recommendationId: string; status: 'approved' | 'held' | 'excluded' | 'pending'; approvedQty?: number | null; remarks?: string | null };

/** Records a management decision. The original recommendation is never touched. */
export async function decide(tx: Tx, actor: string, d: DecisionInput) {
  const [rec] = await tx.query<{ recommended_qty: number }>(`select recommended_qty from purchase_recommendations where id = $1::uuid`, [d.recommendationId]);
  if (!rec) throw new Error('Recommendation not found');
  const [cur] = await tx.query<{ id: string; status: string }>(`select id, status from purchase_decisions where recommendation_id = $1::uuid`, [d.recommendationId]);
  if (cur) {
    const used = await tx.query(`select 1 from manufacturing_order_items where decision_id = $1::uuid union all select 1 from purchase_order_items where decision_id = $1::uuid`, [cur.id]);
    if (used.length) throw new Error('This decision already produced an order and can no longer be changed');
  }
  let qty: number | null = d.approvedQty ?? null;
  if (d.status === 'approved') {
    qty = qty ?? rec.recommended_qty;
    if (!Number.isFinite(qty) || qty < 0) throw new Error('Approved quantity must be zero or more');
  } else qty = null;
  await tx.query(`insert into purchase_decisions (recommendation_id, status, approved_qty, remarks, decided_by, decided_at)
    values ($1::uuid,$2::decision_status,$3,$4,$5::uuid, now())
    on conflict (recommendation_id) do update set status = excluded.status, approved_qty = excluded.approved_qty, remarks = excluded.remarks, decided_by = excluded.decided_by, decided_at = excluded.decided_at`,
    [d.recommendationId, d.status, qty, d.remarks ?? null, actor]);
}

/** Turns approved decisions into manufacturing orders (and purchase orders for purchase-sourced SKUs). One order per call. */
export async function createOrdersFromDecisions(tx: Tx, actor: string, decisionIds: string[], opts: { expectedDate?: string | null; notes?: string | null; supplier?: string | null }) {
  const rows = await tx.query<any>(`
    select d.id decision_id, d.approved_qty, r.product_id, p.sourcing, p.sku
      from purchase_decisions d join purchase_recommendations r on r.id = d.recommendation_id join products p on p.id = r.product_id
     where d.id = any($1::uuid[]) and d.status = 'approved' and coalesce(d.approved_qty,0) > 0
       and not exists (select 1 from manufacturing_order_items m where m.decision_id = d.id)
       and not exists (select 1 from purchase_order_items q where q.decision_id = d.id)`, [decisionIds]);
  if (!rows.length) throw new Error('Nothing to order: select approved decisions with a quantity that are not already on an order');
  const made: { type: 'MO' | 'PO'; number: string }[] = [];
  const mo = rows.filter((r: any) => r.sourcing !== 'purchase'), po = rows.filter((r: any) => r.sourcing === 'purchase');
  if (mo.length) {
    const [{ n }] = await tx.query<{ n: number }>(`select nextval('mo_number_seq')::int n`);
    const number = `MO-${String(n).padStart(5, '0')}`;
    const [o] = await tx.query<{ id: string }>(`insert into manufacturing_orders (mo_number, status, expected_date, notes, created_by, approved_by) values ($1,'approved',$2::date,$3,$4::uuid,$4::uuid) returning id`, [number, opts.expectedDate ?? null, opts.notes ?? null, actor]);
    for (const r of mo) await tx.query(`insert into manufacturing_order_items (mo_id, product_id, decision_id, qty_ordered) values ($1::uuid,$2::uuid,$3::uuid,$4)`, [o.id, r.product_id, r.decision_id, r.approved_qty]);
    made.push({ type: 'MO', number });
  }
  if (po.length) {
    const [{ n }] = await tx.query<{ n: number }>(`select nextval('po_number_seq')::int n`);
    const number = `PO-${String(n).padStart(5, '0')}`;
    const [o] = await tx.query<{ id: string }>(`insert into purchase_orders (po_number, supplier, status, expected_date, notes, created_by, approved_by) values ($1,$2,'approved',$3::date,$4,$5::uuid,$5::uuid) returning id`, [number, opts.supplier ?? null, opts.expectedDate ?? null, opts.notes ?? null, actor]);
    for (const r of po) await tx.query(`insert into purchase_order_items (po_id, product_id, decision_id, qty_ordered) values ($1::uuid,$2::uuid,$3::uuid,$4)`, [o.id, r.product_id, r.decision_id, r.approved_qty]);
    made.push({ type: 'PO', number });
  }
  return made;
}

/** Goods receipt against an order line → inventory ledger (idempotent per `idem`). */
export async function receiveOrderLine(tx: Tx, actor: string, o: { kind: 'mo' | 'po'; itemId: string; qty: number; idem: string }) {
  if (!(o.qty > 0)) throw new Error('Receipt quantity must be positive');
  const t = o.kind === 'mo' ? { items: 'manufacturing_order_items', head: 'manufacturing_orders', fk: 'mo_id' } : { items: 'purchase_order_items', head: 'purchase_orders', fk: 'po_id' };
  const [it] = await tx.query<any>(`select i.id, i.${t.fk} as oid, i.product_id, i.qty_ordered, i.qty_received, h.status from ${t.items} i join ${t.head} h on h.id = i.${t.fk} where i.id = $1::uuid for update of i`, [o.itemId]);
  if (!it) throw new Error('Order line not found');
  if (!['approved', 'in_progress'].includes(it.status)) throw new Error(`Order is ${it.status}; receipts are only allowed on approved / in-progress orders`);
  if (it.qty_received + o.qty > it.qty_ordered) throw new Error(`Cannot receive more than ordered (${it.qty_ordered - it.qty_received} outstanding)`);
  const wh = await factoryId(tx);
  const seen = await tx.query(`select 1 from inventory_transactions where idempotency_key = $1`, ['rcpt:' + o.idem]);
  if (seen.length) return { duplicate: true };
  await postTxn(tx, { productId: it.product_id, warehouseId: wh, type: o.kind === 'mo' ? 'receipt_mo' : 'receipt_po', qty: o.qty, refType: t.items, refId: o.itemId, remarks: `${o.kind.toUpperCase()} receipt`, idem: 'rcpt:' + o.idem, actor });
  await tx.query(`update ${t.items} set qty_received = qty_received + $2 where id = $1::uuid`, [o.itemId, o.qty]);
  const [left] = await tx.query<{ n: number }>(`select count(*)::int n from ${t.items} where ${t.fk} = $1::uuid and qty_received < qty_ordered`, [it.oid]);
  await tx.query(`update ${t.head} set status = $2::order_status where id = $1::uuid`, [it.oid, left.n === 0 ? 'received' : 'in_progress']);
  return { duplicate: false };
}

export interface DecisionRow {
  recommendationId: string; decisionId: string | null; productId: string; sku: string; name: string | null; priority: string; overstock: boolean;
  fgStock: number; reservedStock: number; confirmedIncoming: number; netAvailable: number; amazonReq: number; blinkitReq: number; otherReq: number;
  projectedDemand: number; safetyStock: number; netRequirement: number; recommendedQty: number; estValue: number | null; boxQty: number; moq: number | null; sourcing: string;
  status: 'pending' | 'approved' | 'held' | 'excluded'; approvedQty: number | null; remarks: string | null; decidedBy: string | null; decidedAt: string | null; ordered: boolean; stockRecorded: boolean;
}

export async function listRuns(tx: Tx) {
  return tx.query<{ id: string; created_at: string; as_of: string; summary: any; created_by_name: string | null }>(
    `select r.id, r.created_at, r.as_of::text as_of, r.summary, p.full_name created_by_name from planning_runs r left join profiles p on p.id = r.created_by order by r.created_at desc limit 50`);
}

/** Recommendations of one frozen run with the management decision (if any) beside them. */
export async function listDecisionRows(tx: Tx, runId: string): Promise<DecisionRow[]> {
  const rows = await tx.query<any>(`
    select r.id rec_id, d.id decision_id, r.product_id, p.sku, p.name, r.priority, r.overstock,
           r.fg_stock, r.reserved_stock, r.confirmed_incoming, r.net_available,
           r.amazon_requirement::float amz, r.blinkit_requirement::float bl, r.other_requirement::float oth,
           r.projected_demand::float proj, r.safety_stock::float safety, r.net_requirement::float net_req,
           r.recommended_qty, r.est_value::float est_value,
           coalesce((r.inputs->'product'->>'boxQty')::int, 1) box_qty, (r.inputs->'product'->>'moq')::int moq, r.inputs->'product'->>'sourcing' sourcing,
           coalesce((r.inputs->'stock'->>'recorded')::boolean, true) stock_recorded,
           coalesce(d.status::text, 'pending') status, d.approved_qty, d.remarks, d.decided_at, pr.full_name decided_by,
           (exists(select 1 from manufacturing_order_items m where m.decision_id = d.id) or exists(select 1 from purchase_order_items q where q.decision_id = d.id)) ordered
      from purchase_recommendations r
      join products p on p.id = r.product_id
      left join purchase_decisions d on d.recommendation_id = r.id
      left join profiles pr on pr.id = d.decided_by
     where r.run_id = $1::uuid and r.recommended_qty > 0
     order by case r.priority when 'Critical' then 0 when 'Urgent' then 1 when 'Normal' then 2 else 3 end, r.recommended_qty desc`, [runId]);
  return rows.map((r: any): DecisionRow => ({
    recommendationId: r.rec_id, decisionId: r.decision_id, productId: r.product_id, sku: r.sku, name: r.name, priority: r.priority, overstock: r.overstock,
    fgStock: r.fg_stock, reservedStock: r.reserved_stock, confirmedIncoming: r.confirmed_incoming, netAvailable: r.net_available,
    amazonReq: r.amz, blinkitReq: r.bl, otherReq: r.oth, projectedDemand: r.proj, safetyStock: r.safety, netRequirement: r.net_req,
    recommendedQty: r.recommended_qty, estValue: r.est_value, boxQty: r.box_qty, moq: r.moq, sourcing: r.sourcing ?? 'manufacture',
    status: r.status, approvedQty: r.approved_qty, remarks: r.remarks, decidedBy: r.decided_by, decidedAt: r.decided_at ? String(r.decided_at) : null, ordered: r.ordered, stockRecorded: r.stock_recorded,
  }));
}

export type TraceView = { sku: string; name: string | null; recommended: number; trace: { label: string; formula: string; value: number | string | boolean }[]; note?: string };

/** The stored (frozen) trace of one recommendation. */
export async function recommendationTrace(tx: Tx, recommendationId: string): Promise<TraceView> {
  const [r] = await tx.query<any>(`select r.calc, p.sku, p.name, r.recommended_qty from purchase_recommendations r join products p on p.id = r.product_id where r.id = $1::uuid`, [recommendationId]);
  if (!r) throw new Error('Recommendation not found');
  return { sku: r.sku, name: r.name, recommended: r.recommended_qty, trace: r.calc?.trace ?? [], note: r.calc?.valuationNote };
}
