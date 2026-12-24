import { bulk, type Tx } from '../db/types';
import type { Godown } from '../godowns';
import { STATUS_RANK, type LineStatus } from '../engine/normalize';
import type { ParsedAmazon } from '../import/amazon';
import type { ParsedBlinkit } from '../import/blinkit';
import type { Issue, RawRecord } from '../import/common';

export interface CommitOptions {
  actor: string | null;
  fileName: string;
  fileSha256: string;
  /** Date of the Amazon stock/sales reports and of the FG stock-take in the workbook (default today). */
  snapshotDate: string;
  /** Post workbook FG stock as an opening balance (only for SKUs with no ledger yet). */
  fgAsOpeningBalance: boolean;
  /** which godown the dispatched rows of this import left from (A-16 when not said) */
  dispatchFrom?: Godown;
}

export const FACTORY_CODE = 'FACTORY';
/** Ledger warehouse that records what left the A-88 godown (its real stock lives in the A-88 ERP). */
export async function ensureA88Warehouse(tx: Tx): Promise<string> {
  const [w] = await tx.query<{ id: string }>(`insert into warehouses (code, name, kind) values ('A88', 'A-88 — finished goods', 'factory')
     on conflict (code) do update set code = excluded.code returning id`);
  return w.id;
}

/** Statuses only move forward. A conflict flag is only ever set on first insert; people resolve it. */
export function advances(from: LineStatus, to: LineStatus): boolean {
  if (to === 'needs_review' || from === 'needs_review') return false;
  return STATUS_RANK[to] > STATUS_RANK[from];
}

export async function ensureFactoryWarehouse(tx: Tx): Promise<string> {
  const r = await tx.query<{ id: string }>(
    `insert into warehouses (code, name, kind) values ($1, 'Factory — finished goods', 'factory')
     on conflict (code) do update set code = excluded.code returning id`, [FACTORY_CODE]);
  return r[0].id;
}

async function createBatch(tx: Tx, kind: string, o: CommitOptions, summary: unknown) {
  const r = await tx.query<{ id: string }>(
    `insert into import_batches (kind, source_file, file_sha256, status, summary, created_by, confirmed_at)
     values ($1,$2,$3,'confirmed',$4::jsonb,$5, now()) returning id`, [kind, o.fileName, o.fileSha256, JSON.stringify(summary), o.actor]);
  return r[0].id;
}

async function saveRaw(tx: Tx, batchId: string, raw: RawRecord[]) {
  await bulk(tx, `insert into import_rows_raw (batch_id, sheet, row_no, row_hash, raw, outcome, message)
    select '${batchId}'::uuid, x.sheet, x."rowNo", x.hash, x.raw, x.outcome, x.message
    from jsonb_to_recordset($1::jsonb) as x(sheet text, "rowNo" int, hash text, raw jsonb, outcome text, message text)`, raw, 500);
}

async function productIds(tx: Tx): Promise<Map<string, string>> {
  const rows = await tx.query<{ id: string; sku: string }>('select id, sku from products');
  return new Map(rows.map(r => [r.sku, r.id]));
}

async function ensureProducts(tx: Tx, drafts: { sku: string; displaySku: string; name?: string | null; hsn?: string | null; gst?: number | null; boxQty?: number | null; landing?: number | null; mrp?: number | null; amazonPrice?: number | null; declared?: number | null; amazon?: boolean; blinkit?: boolean; boxL?: number | null; boxB?: number | null; boxH?: number | null; boxW?: number | null }[]) {
  const rows = await bulk<any, { inserted: boolean }>(tx, `
    insert into products (sku, display_sku, name, hsn_code, gst_percent, box_qty, landing_rate, mrp, amazon_price, declared_value, sold_on_amazon, sold_on_blinkit, box_l, box_b, box_h, box_weight)
    select x.sku, x.display_sku, x.name, x.hsn, x.gst, coalesce(x.box_qty, 1), x.landing, x.mrp, x.amazon_price, x.declared, coalesce(x.amazon,false), coalesce(x.blinkit,false), x.box_l, x.box_b, x.box_h, x.box_w
    from jsonb_to_recordset($1::jsonb) as x(sku text, display_sku text, name text, hsn text, gst numeric, box_qty int, landing numeric, mrp numeric, amazon_price numeric, declared numeric, amazon bool, blinkit bool, box_l numeric, box_b numeric, box_h numeric, box_w numeric)
    on conflict (sku) do update set
      name = coalesce(products.name, excluded.name),
      hsn_code = coalesce(products.hsn_code, excluded.hsn_code),
      gst_percent = coalesce(products.gst_percent, excluded.gst_percent),
      box_qty = case when products.box_qty = 1 and excluded.box_qty > 1 then excluded.box_qty else products.box_qty end,
      landing_rate = coalesce(products.landing_rate, excluded.landing_rate),
      mrp = coalesce(products.mrp, excluded.mrp),
      amazon_price = coalesce(products.amazon_price, excluded.amazon_price),
      declared_value = coalesce(products.declared_value, excluded.declared_value),
      box_l = coalesce(products.box_l, excluded.box_l), box_b = coalesce(products.box_b, excluded.box_b), box_h = coalesce(products.box_h, excluded.box_h), box_weight = coalesce(products.box_weight, excluded.box_weight),
      sold_on_amazon = products.sold_on_amazon or excluded.sold_on_amazon,
      sold_on_blinkit = products.sold_on_blinkit or excluded.sold_on_blinkit
    returning (xmax = 0) as inserted`,
    drafts.map(d => ({ sku: d.sku, display_sku: d.displaySku, name: d.name ?? null, hsn: d.hsn ?? null, gst: d.gst ?? null, box_qty: d.boxQty ?? null, landing: d.landing ?? null, mrp: d.mrp ?? null, amazon_price: d.amazonPrice ?? null, declared: d.declared ?? null, amazon: d.amazon ?? false, blinkit: d.blinkit ?? false, box_l: d.boxL ?? null, box_b: d.boxB ?? null, box_h: d.boxH ?? null, box_w: d.boxW ?? null })));
  return { created: rows.filter(r => r.inserted).length, existing: rows.filter(r => !r.inserted).length };
}

async function addIdentifiers(tx: Tx, ids: Map<string, string>, items: { sku: string; kind: 'asin' | 'upc' | 'item_code'; value: string; channel: string }[]) {
  const rows = items.filter(i => ids.has(i.sku)).map(i => ({ product_id: ids.get(i.sku)!, kind: i.kind, value: i.value, channel: i.channel }));
  const out = await bulk(tx, `insert into sku_identifiers (product_id, kind, value, channel)
    select x.product_id::uuid, x.kind::identifier_kind, x.value, x.channel from jsonb_to_recordset($1::jsonb) as x(product_id text, kind text, value text, channel text)
    on conflict (kind, value) do nothing returning 1`, rows);
  return out.length;
}

async function postTxn(tx: Tx, p: { product: string; warehouse: string; type: string; qty: number; occurred: string; refType: string; refId: string; remarks: string; idem: string; actor: string | null; allowNeg: boolean }) {
  const r = await tx.query<{ post_inventory_txn: number }>(
    `select post_inventory_txn($1::uuid,$2::uuid,$3::txn_type,$4::int,0,$5::timestamptz,$6,$7,$8,$9,$10::uuid,$11::boolean)`,
    [p.product, p.warehouse, p.type, p.qty, p.occurred, p.refType, p.refId, p.remarks, p.idem, p.actor, p.allowNeg]);
  return r[0].post_inventory_txn;
}

// ===========================================================================================
export async function commitAmazon(tx: Tx, parsed: ParsedAmazon, o: CommitOptions) {
  const factory = await ensureFactoryWarehouse(tx);
  const batchId = await createBatch(tx, 'amazon_workbook', o, parsed.stats);
  const summary: Record<string, number> = {};

  // products (everything referenced anywhere gets a master record; new ones are listed in the summary)
  const known = new Set(parsed.products.map(p => p.sku));
  const extra = new Map<string, string>();
  for (const s of parsed.restrictedSkus) if (!known.has(s)) extra.set(s, s);
  for (const s of parsed.sales) if (!known.has(s.sku)) extra.set(s.sku, s.sku);
  for (const f of parsed.fba) if (!known.has(f.sku)) extra.set(f.sku, f.sku);
  for (const sh of parsed.shipments) for (const i of sh.items) if (!known.has(i.sku)) extra.set(i.sku, i.sku);
  const pr = await ensureProducts(tx, [
    ...parsed.products.map(p => ({ sku: p.sku, displaySku: p.displaySku, hsn: p.hsn, gst: p.gstPercent, boxQty: p.boxQty, amazonPrice: p.amazonPrice, declared: p.declaredValue, amazon: true })),
    ...[...extra.keys()].map(sku => ({ sku, displaySku: sku, amazon: true })),
  ]);
  summary.products_created = pr.created; summary.products_existing = pr.existing; summary.products_created_from_other_sheets = extra.size;
  const ids = await productIds(tx);
  summary.identifiers_added = await addIdentifiers(tx, ids, parsed.products.filter(p => p.asin).map(p => ({ sku: p.sku, kind: 'asin' as const, value: p.asin!, channel: 'amazon' })));

  // restrictions — never re-restrict something an authorised user has lifted (row exists → do nothing)
  const rr = await bulk(tx, `insert into amazon_restrictions (product_id, restricted, reason, changed_by)
    select x.product_id::uuid, true, 'Imported from Restricted SKU sheet', null from jsonb_to_recordset($1::jsonb) as x(product_id text)
    on conflict (product_id) do nothing returning 1`, parsed.restrictedSkus.filter(s => ids.has(s)).map(s => ({ product_id: ids.get(s)! })));
  summary.restrictions_added = rr.length;

  // sales + FBA snapshots (re-importing the same snapshot date replaces it — it is a report, not a ledger)
  await bulk(tx, `insert into amazon_sales_snapshots (product_id, snapshot_date, sales_7d, sales_15d, sales_30d, source)
    select x.product_id::uuid, $2::date, x.s7, x.s15, x.s30, 'import' from jsonb_to_recordset($1::jsonb) as x(product_id text, s7 numeric, s15 numeric, s30 numeric)
    on conflict (product_id, snapshot_date) do update set sales_7d = excluded.sales_7d, sales_15d = excluded.sales_15d, sales_30d = excluded.sales_30d`.replace('$2::date', `'${o.snapshotDate}'::date`),
    parsed.sales.map(s => ({ product_id: ids.get(s.sku)!, s7: s.s7, s15: s.s15, s30: s.s30 })));
  await bulk(tx, `insert into amazon_fba_stock (snapshot_date, product_id, fc_code, in_transit_between_fc, ending_balance)
    select '${o.snapshotDate}'::date, x.product_id::uuid, x.fc, x.t, x.e from jsonb_to_recordset($1::jsonb) as x(product_id text, fc text, t int, e int)
    on conflict (snapshot_date, product_id, fc_code) do update set in_transit_between_fc = excluded.in_transit_between_fc, ending_balance = excluded.ending_balance`,
    parsed.fba.map(f => ({ product_id: ids.get(f.sku)!, fc: f.fc, t: f.inTransit, e: f.ending })));
  summary.sales_rows = parsed.sales.length; summary.fba_rows = parsed.fba.length;

  // shipments
  const heads = await bulk<any, { id: string; shipment_ref: string }>(tx, `
    insert into amazon_shipments (shipment_ref, appointment_date, appointment_time, source_batch, created_by)
    select x.ref, x.appt::date, x.time, '${batchId}'::uuid, ${o.actor ? `'${o.actor}'::uuid` : 'null'} from jsonb_to_recordset($1::jsonb) as x(ref text, appt text, time text)
    on conflict (shipment_ref) do update set appointment_date = coalesce(amazon_shipments.appointment_date, excluded.appointment_date), appointment_time = coalesce(amazon_shipments.appointment_time, excluded.appointment_time)
    returning id, shipment_ref`, parsed.shipments.map(s => ({ ref: s.ref, appt: s.appointmentDate, time: s.appointmentTime })));
  const shipId = new Map(heads.map(h => [h.shipment_ref, h.id]));
  const existing = await tx.query<{ id: string; shipment_id: string; product_id: string; status: LineStatus; qty: number }>(
    `select id, shipment_id, product_id, status, qty from amazon_shipment_items where shipment_id = any($1::uuid[])`, [[...shipId.values()]]);
  const exMap = new Map(existing.map(e => [e.shipment_id + '|' + e.product_id, e]));
  const inserts: any[] = [], updates: any[] = [];
  for (const sh of parsed.shipments) for (const it of sh.items) {
    const sid = shipId.get(sh.ref)!, pid = ids.get(it.sku)!; const ex = exMap.get(sid + '|' + pid);
    if (!ex) inserts.push({ shipment_id: sid, product_id: pid, qty: it.qty, box_qty: it.boxQty, status: it.status, dispatch_date: it.dispatchDate, conflict_note: it.conflict ?? null, source_hash: it.hash });
    else if (advances(ex.status, it.status)) updates.push({ id: ex.id, status: it.status, dispatch_date: it.dispatchDate, from: ex.status, qty: ex.qty, product_id: pid, ref: sh.ref });
  }
  const ins = await bulk<any, { id: string; status: string }>(tx, `
    insert into amazon_shipment_items (shipment_id, product_id, qty, box_qty, status, dispatch_date, conflict_note, source_hash)
    select x.shipment_id::uuid, x.product_id::uuid, x.qty, x.box_qty, x.status::line_status, x.dispatch_date::date, x.conflict_note, x.source_hash
    from jsonb_to_recordset($1::jsonb) as x(shipment_id text, product_id text, qty int, box_qty int, status text, dispatch_date text, conflict_note text, source_hash text)
    returning id, status`, inserts);
  await bulk(tx, `insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source, batch_id)
    select 'amazon_item', x.id::uuid, null, x.status, ${o.actor ? `'${o.actor}'::uuid` : 'null'}, 'import', '${batchId}'::uuid from jsonb_to_recordset($1::jsonb) as x(id text, status text)`, ins);
  await bulk(tx, `update amazon_shipment_items i set status = x.status::line_status, dispatch_date = coalesce(x.dispatch_date::date, i.dispatch_date)
    from jsonb_to_recordset($1::jsonb) as x(id text, status text, dispatch_date text) where i.id = x.id::uuid`, updates);
  await bulk(tx, `insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source, batch_id)
    select 'amazon_item', x.id::uuid, x."from", x.status, ${o.actor ? `'${o.actor}'::uuid` : 'null'}, 'import', '${batchId}'::uuid from jsonb_to_recordset($1::jsonb) as x(id text, "from" text, status text)`, updates);
  // A line that we ALREADY knew as planned and that has now been dispatched leaves the factory → ledger outward (idempotent)
  let posted = 0;
  for (const u of updates) if (u.from === 'planned' && (u.status === 'dispatched' || u.status === 'delivered')) {
    await postTxn(tx, { product: u.product_id, warehouse: factory, type: 'dispatch_out', qty: -u.qty, occurred: new Date().toISOString(), refType: 'amazon_item', refId: u.id, remarks: `Amazon shipment ${u.ref} dispatched (import)`, idem: 'amz-dispatch:' + u.id, actor: o.actor, allowNeg: true });
    posted++;
  }
  summary.shipments = parsed.shipments.length; summary.lines_inserted = inserts.length; summary.lines_advanced = updates.length;
  summary.lines_unchanged = parsed.stats.shipment_lines - inserts.length - updates.length; summary.ledger_dispatches_posted = posted;

  await saveRaw(tx, batchId, parsed.raw);
  await tx.query(`update import_batches set summary = $2::jsonb where id = $1::uuid`, [batchId, JSON.stringify({ stats: parsed.stats, result: summary, issues: summarizeIssues(parsed.issues) })]);
  return { batchId, summary };
}

// ===========================================================================================
export async function commitBlinkit(tx: Tx, parsed: ParsedBlinkit, o: CommitOptions) {
  const factory = await ensureFactoryWarehouse(tx);
  const batchId = await createBatch(tx, 'blinkit_workbook', o, parsed.stats);
  const summary: Record<string, number> = {};

  const known = new Set(parsed.products.map(p => p.sku));
  const extra = new Set<string>();
  for (const f of parsed.fgStock) if (!known.has(f.sku)) extra.add(f.sku);
  for (const i of parsed.inward) if (!known.has(i.sku)) extra.add(i.sku);
  const pr = await ensureProducts(tx, [
    ...parsed.products.map(p => ({ sku: p.sku, displaySku: p.displaySku, name: p.name, hsn: p.hsn, boxQty: p.boxQty, landing: p.landing, mrp: p.mrp, blinkit: true, boxL: p.boxL, boxB: p.boxB, boxH: p.boxH, boxW: p.boxW })),
    ...[...extra].map(sku => ({ sku, displaySku: sku, blinkit: true })),
  ]);
  summary.products_created = pr.created; summary.products_existing = pr.existing; summary.products_created_from_other_sheets = extra.size;
  const ids = await productIds(tx);
  const idents = parsed.products.flatMap(p => [...p.upcs.map(v => ({ sku: p.sku, kind: 'upc' as const, value: v, channel: 'blinkit' })), ...p.itemCodes.map(v => ({ sku: p.sku, kind: 'item_code' as const, value: v, channel: 'blinkit' }))]);
  summary.identifiers_added = await addIdentifiers(tx, ids, idents);

  // warehouses
  await bulk(tx, `insert into warehouses (code, name, kind) select 'BL-' || upper(regexp_replace(x.name, '[^A-Za-z0-9]+', '-', 'g')), x.name, 'blinkit_wh'
    from jsonb_to_recordset($1::jsonb) as x(name text) on conflict do nothing`, parsed.warehouses.map(name => ({ name })));
  const whRows = await tx.query<{ id: string; name: string }>(`select id, name from warehouses where kind = 'blinkit_wh'`);
  const whId = new Map(whRows.map(w => [w.name.toLowerCase(), w.id]));

  // unmapped identifiers → queue (never dropped)
  const unmapped = parsed.lines.filter(l => !l.sku).map(l => ({ raw_value: l.upc ?? l.itemCode ?? l.lineKey, kind: l.upc ? 'upc' : 'item_code', source: 'blinkit STO', context: { ro: l.ro, description: l.description } }));
  if (unmapped.length) await bulk(tx, `insert into sku_mapping_queue (raw_value, kind, source, context, batch_id)
    select x.raw_value, x.kind, x.source, x.context, '${batchId}'::uuid from jsonb_to_recordset($1::jsonb) as x(raw_value text, kind text, source text, context jsonb)
    on conflict (kind, raw_value, source) do nothing`, unmapped);
  summary.unmapped_lines = unmapped.length;

  // STO headers (one per RO)
  const byRo = new Map<string, typeof parsed.lines>();
  for (const l of parsed.lines) (byRo.get(l.ro) ?? byRo.set(l.ro, []).get(l.ro)!).push(l);
  const heads = [...byRo.entries()].map(([ro, ls]) => {
    const first = <K extends keyof typeof ls[0]>(k: K) => ls.map(l => l[k]).find(v => v !== null && v !== undefined && v !== '') as any;
    const created = ls.map(l => l.createdDate).filter(Boolean).sort()[0] ?? null;
    const wh = first('warehouse') as string | undefined;
    return { ro, wh: wh ? whId.get(wh.toLowerCase()) ?? null : null, created, expected: first('expectedDate') ?? null, expiry: first('apptExpiry') ?? null, priority: first('priority') ?? null };
  });
  const stos = await bulk<any, { id: string; ro_number: string }>(tx, `
    insert into blinkit_stos (ro_number, warehouse_id, created_date, expected_date, appointment_expiry, priority, source_batch)
    select x.ro, x.wh::uuid, x.created::date, x.expected::date, x.expiry::date, x.priority, '${batchId}'::uuid
    from jsonb_to_recordset($1::jsonb) as x(ro text, wh text, created text, expected text, expiry text, priority text)
    on conflict (ro_number) do update set warehouse_id = coalesce(blinkit_stos.warehouse_id, excluded.warehouse_id), created_date = coalesce(blinkit_stos.created_date, excluded.created_date),
      expected_date = coalesce(blinkit_stos.expected_date, excluded.expected_date), appointment_expiry = coalesce(blinkit_stos.appointment_expiry, excluded.appointment_expiry), priority = coalesce(blinkit_stos.priority, excluded.priority)
    returning id, ro_number`, heads);
  const stoId = new Map(stos.map(s => [s.ro_number, s.id]));
  summary.stos = stos.length;

  const existing = await tx.query<{ id: string; sto_id: string; line_key: string; status: LineStatus; qty_dispatched: number }>(
    `select id, sto_id, line_key, status, qty_dispatched from blinkit_sto_items where sto_id = any($1::uuid[])`, [[...stoId.values()]]);
  const exMap = new Map(existing.map(e => [e.sto_id + '|' + e.line_key, e]));
  const inserts: any[] = [], updates: any[] = [];
  const row = (l: ParsedBlinkit['lines'][0], sid: string) => ({
    sto_id: sid, product_id: l.sku ? ids.get(l.sku) ?? null : null, line_key: l.lineKey, upc: l.upc, item_code: l.itemCode, hsn: l.hsn, description: l.description, grammage: l.grammage,
    cgst: l.cgst, sgst: l.sgst, igst: l.igst, cess: l.cess, tax: l.tax, landing: l.landing, mrp: l.mrp, total: l.total,
    qty_required: l.qtyRequired, qty_dispatched: l.qtyDispatched, qty_received: l.qtyReceived, short_dispatch: l.shortDispatch, short_receipt: l.shortReceipt,
    status: l.status, status_blank: l.statusBlank, dispatch_date: l.dispatchDate, delivered_date: l.deliveredDate, cancelled_date: l.cancelledDate, cancel_reason: l.cancelReason, conflict_note: l.conflict ?? null, source_hash: l.hash,
  });
  for (const l of parsed.lines) {
    const sid = stoId.get(l.ro)!; const ex = exMap.get(sid + '|' + l.lineKey);
    if (!ex) inserts.push(row(l, sid));
    else if (advances(ex.status, l.status)) updates.push({ ...row(l, sid), id: ex.id, from: ex.status, ro: l.ro });
  }
  const ins = await bulk<any, { id: string; status: string }>(tx, `
    insert into blinkit_sto_items (sto_id, product_id, line_key, upc, item_code, hsn_code, description, grammage, cgst_pct, sgst_pct, igst_pct, cess_pct, tax_amount, landing_rate, mrp, total_amount,
      qty_required, qty_dispatched, qty_received, short_dispatch, short_receipt, status, status_blank, dispatch_date, delivered_date, cancelled_date, cancel_reason, conflict_note, source_hash)
    select x.sto_id::uuid, x.product_id::uuid, x.line_key, x.upc, x.item_code, x.hsn, x.description, x.grammage, x.cgst, x.sgst, x.igst, x.cess, x.tax, x.landing, x.mrp, x.total,
      x.qty_required, x.qty_dispatched, x.qty_received, x.short_dispatch, x.short_receipt, x.status::line_status, x.status_blank, x.dispatch_date::date, x.delivered_date::date, x.cancelled_date::date, x.cancel_reason, x.conflict_note, x.source_hash
    from jsonb_to_recordset($1::jsonb) as x(sto_id text, product_id text, line_key text, upc text, item_code text, hsn text, description text, grammage text, cgst numeric, sgst numeric, igst numeric, cess numeric, tax numeric, landing numeric, mrp numeric, total numeric,
      qty_required int, qty_dispatched int, qty_received int, short_dispatch int, short_receipt int, status text, status_blank bool, dispatch_date text, delivered_date text, cancelled_date text, cancel_reason text, conflict_note text, source_hash text)
    returning id, status`, inserts);
  const actorSql = o.actor ? `'${o.actor}'::uuid` : 'null';
  await bulk(tx, `insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source, batch_id)
    select 'blinkit_item', x.id::uuid, null, x.status, ${actorSql}, 'import', '${batchId}'::uuid from jsonb_to_recordset($1::jsonb) as x(id text, status text)`, ins);
  await bulk(tx, `update blinkit_sto_items i set status = x.status::line_status, status_blank = false, qty_dispatched = x.qty_dispatched, qty_received = x.qty_received, short_dispatch = x.short_dispatch,
      dispatch_date = coalesce(x.dispatch_date::date, i.dispatch_date), delivered_date = coalesce(x.delivered_date::date, i.delivered_date), cancelled_date = coalesce(x.cancelled_date::date, i.cancelled_date),
      cancel_reason = coalesce(x.cancel_reason, i.cancel_reason), source_hash = x.source_hash
    from jsonb_to_recordset($1::jsonb) as x(id text, status text, qty_dispatched int, qty_received int, short_dispatch int, dispatch_date text, delivered_date text, cancelled_date text, cancel_reason text, source_hash text) where i.id = x.id::uuid`, updates);
  await bulk(tx, `insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source, batch_id)
    select 'blinkit_item', x.id::uuid, x."from", x.status, ${actorSql}, 'import', '${batchId}'::uuid from jsonb_to_recordset($1::jsonb) as x(id text, "from" text, status text)`, updates);
  // one statement per few hundred lines: a database round trip per line made a big import run past the server's time limit
  const dispatches = updates.filter(u => u.from === 'planned' && u.product_id && u.qty_dispatched > 0 && (u.status === 'dispatched' || u.status === 'delivered'))
    .map(u => ({ id: u.id, product: u.product_id, qty: u.qty_dispatched, remarks: `Blinkit STO ${u.ro} dispatched (import)` }));
  // a line that was sent back and is dispatched again needs its own ledger key, or the stock would not move
  const source = o.dispatchFrom === 'A88' && dispatches.length ? await ensureA88Warehouse(tx) : factory;
  await bulk(tx, `select post_inventory_txn(x.product::uuid, '${source}'::uuid, 'dispatch_out'::txn_type, -x.qty, 0, now(), 'blinkit_item', x.id, x.remarks,
      'bl-dispatch:' || x.id || coalesce(':' || nullif((select count(*) from shipment_status_history h where h.entity_type = 'blinkit_item' and h.entity_id = x.id::uuid
        and h.from_status in ('dispatched', 'cancelled') and h.to_status = 'planned'), 0), ''), ${actorSql}, true)
    from jsonb_to_recordset($1::jsonb) as x(id text, product text, qty int, remarks text)`, dispatches, 500);
  const posted = dispatches.length;
  summary.lines_inserted = inserts.length; summary.lines_advanced = updates.length; summary.lines_unchanged = parsed.lines.length - inserts.length - updates.length; summary.ledger_dispatches_posted = posted;

  // FG opening balance (only where the ledger is empty for that SKU → re-import never double-counts)
  let opened = 0, differs = 0;
  if (o.fgAsOpeningBalance) for (const f of parsed.fgStock) {
    const pid = ids.get(f.sku); if (!pid || f.qty === 0) continue;
    const had = await tx.query(`select 1 from inventory_transactions where product_id = $1::uuid and warehouse_id = $2::uuid limit 1`, [pid, factory]);
    if (had.length) { const bal = await tx.query<{ qty_on_hand: number }>(`select qty_on_hand from inventory_balances where product_id=$1::uuid and warehouse_id=$2::uuid`, [pid, factory]); if (bal[0] && bal[0].qty_on_hand !== f.qty) differs++; continue; }
    await postTxn(tx, { product: pid, warehouse: factory, type: 'opening_balance', qty: f.qty, occurred: o.snapshotDate + 'T00:00:00Z', refType: 'import', refId: batchId, remarks: 'Opening balance from workbook ItemDataBase "Avail. Pcs"', idem: 'opening:' + f.sku, actor: o.actor, allowNeg: false });
    opened++;
  }
  summary.fg_opening_posted = opened; summary.fg_differs_from_ledger = differs;

  // Inward: always stored as history; only rows dated AFTER the stock-take move the ledger (earlier ones are already inside the snapshot)
  let inwardNew = 0, inwardLedger = 0;
  for (const w of parsed.inward) {
    const pid = ids.get(w.sku); if (!pid) continue;
    const r = await tx.query<{ id: string }>(`insert into inward_records (inward_date, product_id, warehouse_id, qty, amount, source, remarks, import_key, created_by)
      values ($1::date,$2::uuid,$3::uuid,$4,$5,'workbook import',$6,$7,$8::uuid) on conflict (import_key) do nothing returning id`, [w.date, pid, factory, w.qty, w.amount, w.name, w.key, o.actor]);
    if (!r.length) continue; inwardNew++;
    if (w.date > o.snapshotDate) {
      const t = await postTxn(tx, { product: pid, warehouse: factory, type: 'inward', qty: w.qty, occurred: w.date + 'T00:00:00Z', refType: 'inward_record', refId: r[0].id, remarks: 'Inward (import)', idem: 'inward:' + w.key, actor: o.actor, allowNeg: false });
      await tx.query(`update inward_records set txn_id = $2 where id = $1::uuid`, [r[0].id, t]); inwardLedger++;
    }
  }
  summary.inward_new = inwardNew; summary.inward_ledger_posted = inwardLedger; summary.inward_history_only = inwardNew - inwardLedger;

  await saveRaw(tx, batchId, parsed.raw);
  await tx.query(`update import_batches set summary = $2::jsonb where id = $1::uuid`, [batchId, JSON.stringify({ stats: parsed.stats, result: summary, issues: summarizeIssues(parsed.issues) })]);
  return { batchId, summary };
}

export function summarizeIssues(issues: Issue[]) {
  const by: Record<string, number> = {};
  for (const i of issues) by[`${i.severity}:${i.code}`] = (by[`${i.severity}:${i.code}`] ?? 0) + 1;
  return by;
}
