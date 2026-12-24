import type { Tx } from '../db/types';
import { stockAlerts, stoAlerts, outstanding, isOpenRequirement, type Alert, type StoLine } from '../engine/blinkit';
import type { Settings } from '../engine/settings';
import type { Godown } from '../godowns';
import { godownWarehouse, postTxn, sourceWarehouse } from './inventory';
import { audit } from './audit';
import { productIndex } from './planner';
import { today } from '../cn';
import { isRealDate, ledgerTime, notBefore, notFuture } from '../dates';

export interface LineFilters {
  q?: string; warehouseId?: string; status?: string; priority?: string; from?: string; to?: string;
  /** advanced */ statuses?: string[]; skus?: string[]; ros?: string[]; expFrom?: string; expTo?: string; dispFrom?: string; dispTo?: string; qtyMin?: number; qtyMax?: number; shortOnly?: boolean;
}

export const BLINKIT_STATUSES = ['planned', 'dispatched', 'delivered', 'cancelled', 'expired', 'needs_review'];

/** One reader for the STO filters, used by the page and by the Excel export so both always agree. */
export function lineFiltersFromParams(g: (k: string) => string | null | undefined): LineFilters {
  const v = (k: string) => { const x = g(k); return x && x.trim() ? x.trim() : undefined; };
  const dt = (k: string) => { const x = v(k); return x && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : undefined; };
  const id = (k: string) => { const x = v(k); return x && /^[0-9a-f-]{36}$/i.test(x) ? x : undefined; };
  const list = (k: string) => (v(k) ?? '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean).slice(0, 500);
  const num = (k: string) => { const x = v(k); const n = x === undefined ? NaN : Number(x); return Number.isFinite(n) && n >= 0 ? n : undefined; };
  const st = list('st').filter(x => BLINKIT_STATUSES.includes(x));
  const skus = list('skus'); const ros = list('ros'); const status = v('status');
  return {
    q: v('q'), warehouseId: id('wh'), status: status && BLINKIT_STATUSES.includes(status) ? status : undefined, priority: v('priority'), from: dt('from'), to: dt('to'),
    statuses: st.length ? st : undefined, skus: skus.length ? skus : undefined, ros: ros.length ? ros : undefined,
    expFrom: dt('expFrom'), expTo: dt('expTo'), dispFrom: dt('dispFrom'), dispTo: dt('dispTo'), qtyMin: num('qmin'), qtyMax: num('qmax'), shortOnly: v('short') === '1' ? true : undefined,
  };
}

function where(f: LineFilters) {
  const c: string[] = ['true']; const p: unknown[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); c.push(sql.replace('?', '$' + p.length)); };
  if (f.q) add(`(p.sku ilike ? or s.ro_number ilike ? or i.description ilike ? or i.upc ilike ? or i.item_code ilike ?)`.replaceAll('?', '$' + (p.length + 1)), '%' + f.q.trim() + '%');
  if (f.warehouseId) add('s.warehouse_id = ?::uuid', f.warehouseId);
  if (f.status) add('i.status = ?::line_status', f.status);
  if (f.priority) add('s.priority = ?', f.priority);
  if (f.from) add('s.created_date >= ?::date', f.from);
  if (f.to) add('s.created_date <= ?::date', f.to);
  if (f.statuses?.length) add('i.status::text = any(?::text[])', f.statuses);
  if (f.skus?.length) add('upper(p.sku) = any(?::text[])', f.skus.map(s => s.trim().toUpperCase()));
  if (f.ros?.length) add('s.ro_number = any(?::text[])', f.ros);
  if (f.expFrom) add('s.expected_date >= ?::date', f.expFrom);
  if (f.expTo) add('s.expected_date <= ?::date', f.expTo);
  if (f.dispFrom) add('i.dispatch_date >= ?::date', f.dispFrom);
  if (f.dispTo) add('i.dispatch_date <= ?::date', f.dispTo);
  if (f.qtyMin != null) add('i.qty_required >= ?', f.qtyMin);
  if (f.qtyMax != null) add('i.qty_required <= ?', f.qtyMax);
  if (f.shortOnly) c.push('(i.short_dispatch > 0 or i.short_receipt > 0)');
  return { sql: c.join(' and '), p };
}

export async function listStoLines(tx: Tx, f: LineFilters, page: number, pageSize = 50) {
  const w = where(f);
  // the count and the page are independent: ask for both at once (two round trips become one wait)
  const [[{ n }], rows] = await Promise.all([
    tx.query<{ n: number }>(`select count(*)::int n from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id left join products p on p.id=i.product_id where ${w.sql}`, w.p),
    tx.query<any>(`
    select i.id, s.expected_date::text expected_date, s.created_date::text created_date, wh.name warehouse, coalesce(p.display_sku, i.line_key) sku, s.ro_number, i.item_code, i.hsn_code, i.upc, i.description,
           i.qty_required, i.qty_dispatched, i.qty_received, i.landing_rate::float landing_rate, i.mrp::float mrp, i.total_amount::float total_amount, i.status, i.status_blank, s.priority,
           i.short_dispatch, i.short_receipt, s.appointment_expiry::text appointment_expiry, i.conflict_note,
           i.dispatch_date::text dispatch_date, i.delivered_date::text delivered_date, i.cancelled_date::text cancelled_date
      from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id left join products p on p.id=i.product_id left join warehouses wh on wh.id=s.warehouse_id
     where ${w.sql} order by s.created_date desc nulls last, s.ro_number, p.sku limit ${pageSize} offset ${(Math.max(1, page) - 1) * pageSize}`, w.p),
  ]);
  return { rows, total: n, pages: Math.max(1, Math.ceil(n / pageSize)) };
}

/** Lines that can still raise an alert: open, dispatched, expired, recent short-dispatch / cancellations. */
export async function loadAlertLines(tx: Tx, today: string): Promise<StoLine[]> {
  const rows = await tx.query<any>(`
    select i.id, s.ro_number ro, wh.name warehouse, p.display_sku sku, i.product_id, i.status, i.status_blank, s.created_date::text created_date, i.dispatch_date::text dispatch_date, i.delivered_date::text delivered_date,
           s.appointment_expiry::text appointment_expiry, i.qty_required, i.qty_dispatched, i.qty_received, i.short_dispatch, i.short_receipt, s.priority
      from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id left join products p on p.id=i.product_id left join warehouses wh on wh.id=s.warehouse_id
     where i.status in ('planned','dispatched','expired','needs_review')
        or (i.status = 'cancelled' and i.cancelled_date >= $1::date - 30)
        or (i.status = 'delivered' and (i.short_dispatch > 0 or i.short_receipt > 0) and i.delivered_date >= $1::date - 60)`, [today]);
  return rows.map((r: any): StoLine => ({ id: r.id, ro: r.ro, warehouse: r.warehouse, sku: r.sku, productId: r.product_id, status: r.status, statusBlank: r.status_blank, createdDate: r.created_date, dispatchDate: r.dispatch_date,
    deliveredDate: r.delivered_date, appointmentExpiry: r.appointment_expiry, qtyRequired: r.qty_required, qtyDispatched: r.qty_dispatched, qtyReceived: r.qty_received, shortDispatch: r.short_dispatch, shortReceipt: r.short_receipt, priority: r.priority }));
}

export async function blinkitAlerts(tx: Tx, s: Settings, today: string): Promise<{ alerts: Alert[]; lines: StoLine[] }> {
  const lines = await loadAlertLines(tx, today);
  const stock = await tx.query<any>(`select p.id product_id, p.display_sku sku, coalesce(sum(b.qty_on_hand),0)::int fg from products p left join (inventory_balances b join warehouses w on w.id=b.warehouse_id and w.code='FACTORY') on b.product_id=p.id where p.sold_on_blinkit and p.active group by 1,2`);
  const req = new Map<string, number>();
  for (const l of lines) if (l.productId && isOpenRequirement(l, s)) req.set(l.productId, (req.get(l.productId) ?? 0) + outstanding(l));
  const alerts = [...stoAlerts(lines, s, today), ...stockAlerts(stock.map((r: any) => ({ sku: r.sku, productId: r.product_id, fgStock: r.fg, openRequirement: req.get(r.product_id) ?? 0 })), s)];
  return { alerts, lines };
}

/** Per Blinkit warehouse × SKU flows. NOTE: the source files contain no Blinkit on-hand stock, so none is invented here. */
export async function warehouseFlows(tx: Tx, f: { warehouseId?: string; q?: string }, staleDays: number, today: string) {
  const p: unknown[] = [staleDays, today]; const c = ['wh.kind = \'blinkit_wh\''];
  if (f.warehouseId) { p.push(f.warehouseId); c.push(`wh.id = $${p.length}::uuid`); }
  if (f.q) { p.push('%' + f.q + '%'); c.push(`p.sku ilike $${p.length}`); }
  return tx.query<any>(`
    select wh.id warehouse_id, wh.name warehouse, p.id product_id, p.display_sku sku,
      coalesce(sum(greatest(i.qty_required - i.qty_dispatched,0)) filter (where i.status='planned'),0)::int pending_sto,
      coalesce(sum(i.qty_required) filter (where i.status='planned'),0)::int current_requirement,
      coalesce(sum(i.qty_dispatched) filter (where i.status in ('dispatched','delivered','expired')),0)::int dispatched,
      coalesce(sum(i.qty_dispatched) filter (where i.status = 'dispatched' and coalesce(i.dispatch_date, s.created_date) > $2::date - $1::int),0)::int in_transit,
      coalesce(sum(i.qty_dispatched) filter (where i.status = 'dispatched' and coalesce(i.dispatch_date, s.created_date) <= $2::date - $1::int),0)::int stale_dispatched,
      coalesce(sum(i.qty_received) filter (where i.status = 'delivered'),0)::int received,
      coalesce(sum(i.short_dispatch) filter (where i.status <> 'cancelled'),0)::int short_qty
      from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id join warehouses wh on wh.id=s.warehouse_id join products p on p.id=i.product_id
     where ${c.join(' and ')} group by 1,2,3,4 order by wh.name, p.display_sku limit 2000`, p);
}

const NEXT: Record<string, string[]> = { planned: ['dispatched', 'cancelled'], dispatched: ['delivered', 'cancelled', 'expired'], delivered: [], cancelled: [], expired: ['cancelled'], needs_review: ['planned', 'dispatched', 'delivered', 'cancelled'] };

/** Manual STO line workflow. Dispatch moves stock out of the factory ledger; the dispatched qty may be less than required (short). */
export async function setBlinkitLineStatus(tx: Tx, actor: string, itemId: string, to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null; date?: string | null; today?: string; from?: Godown } = {}) {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty_required, i.qty_dispatched, i.product_id, i.dispatch_date::text dispatch_date, s.ro_number from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id where i.id=$1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found');
  if (!NEXT[it.status]?.includes(to)) throw new Error(`A ${it.status} line cannot become ${to}`);
  // The day recorded for the action: the one the user picked, otherwise today in India (never the database's own UTC day).
  const now = o.today ?? today();
  const on = o.date || now;
  if (o.date && !isRealDate(o.date)) throw new Error('Enter a valid date');
  if (to === 'dispatched') {
    notFuture(on, now, 'The dispatch date');
    const q = o.qty ?? it.qty_required;
    if (!Number.isInteger(q) || q < 0 || q > it.qty_required) throw new Error(`Dispatch quantity must be between 0 and ${it.qty_required}`);
    if (!it.product_id) throw new Error('This line has no SKU mapping yet — resolve it in the mapping queue first');
    // A line sent back to the STO ("return") can be dispatched again: each dispatch gets its own ledger key, otherwise the repeat would be ignored as a duplicate and stock would not move.
    const [rt] = await tx.query<{ n: number }>(`select count(*)::int n from shipment_status_history where entity_type = 'blinkit_item' and entity_id = $1::uuid and from_status in ('dispatched', 'cancelled') and to_status = 'planned'`, [itemId]);
    if (q > 0) { const wh = await godownWarehouse(tx, o.from); await postTxn(tx, { productId: it.product_id, warehouseId: wh.id, allowNegative: wh.allowNegative, type: 'dispatch_out', qty: -q, occurred: ledgerTime(on, now), refType: 'blinkit_item', refId: it.id, remarks: `Blinkit STO ${it.ro_number} dispatched`, idem: 'bl-dispatch:' + it.id + (rt.n ? ':' + rt.n : ''), actor }); }
    await tx.query(`update blinkit_sto_items set status='dispatched', qty_dispatched=$2, short_dispatch=$3, status_blank=false, dispatch_date=$4::date where id=$1::uuid`, [itemId, q, it.qty_required - q, on]);
  } else if (to === 'delivered') {
    notFuture(on, now, 'The delivery date');
    notBefore(on, it.dispatch_date, 'The delivery date', 'the dispatch date');
    const q = o.qty ?? it.qty_dispatched;
    if (!Number.isInteger(q) || q < 0 || q > it.qty_dispatched) throw new Error(`Received quantity must be between 0 and ${it.qty_dispatched}`);
    await tx.query(`update blinkit_sto_items set status='delivered', qty_received=$2, short_receipt=$3, delivered_date=$4::date where id=$1::uuid`, [itemId, q, it.qty_dispatched - q, on]);
  } else if (to === 'cancelled') {
    notFuture(on, now, 'The cancellation date');
    const [rt] = await tx.query<{ n: number }>(`select count(*)::int n from shipment_status_history where entity_type = 'blinkit_item' and entity_id = $1::uuid and from_status in ('dispatched', 'cancelled') and to_status = 'planned'`, [itemId]);
    if (it.status === 'dispatched' && it.product_id && it.qty_dispatched > 0) {
      const wh = await sourceWarehouse(tx, 'blinkit_item', it.id);
      await postTxn(tx, { productId: it.product_id, warehouseId: wh.id, allowNegative: wh.allowNegative, type: 'adjustment', qty: it.qty_dispatched, occurred: ledgerTime(on, now), refType: 'blinkit_item', refId: it.id, remarks: `Blinkit STO ${it.ro_number} cancelled after dispatch — stock returned`, idem: 'bl-cancel:' + it.id + (rt.n ? ':' + rt.n : ''), actor });
    }
    await tx.query(`update blinkit_sto_items set status='cancelled', cancel_reason=$2, cancelled_date=$3::date, status_blank=false where id=$1::uuid`, [itemId, o.reason ?? null, on]);
  } else await tx.query(`update blinkit_sto_items set status=$2::line_status, conflict_note=null where id=$1::uuid`, [itemId, to]);
  await tx.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source) values ('blinkit_item',$1::uuid,$2,$3,$4::uuid,'manual')`, [itemId, it.status, to, actor]);
}

// ---------------------------------------------------------------- send a line (or a whole STO) one step back

export type ReturnTarget = 'planned' | 'dispatched';
const RETURN_FROM: Record<ReturnTarget, string[]> = { planned: ['dispatched', 'cancelled'], dispatched: ['delivered', 'expired'] };

/**
 * Sends one line one step back:
 *  - "Return to STO"      (target planned):    dispatched or cancelled → required / planned. The dispatched quantity, short and dispatch date are cleared, and any stock that really left the
 *                                              factory ledger for this line is put back (an adjustment entry — the ledger is never edited).
 *  - "Return to dispatch" (target dispatched): delivered or appointment-expired → dispatched. The received quantity, short on delivery and delivery date are cleared.
 * Imported history that never went through the ledger moves no stock. Every move is written to the status history and the audit log.
 */
export async function returnBlinkitLine(tx: Tx, actor: string, itemId: string, to: ReturnTarget, now: string = today()) {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty_dispatched, i.product_id, s.ro_number ro, coalesce(p.display_sku, i.line_key) sku
      from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id left join products p on p.id = i.product_id where i.id = $1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found');
  if (!RETURN_FROM[to].includes(it.status)) throw new Error(`${it.sku} is ${it.status.replace('_', ' ')} — only a ${RETURN_FROM[to].join(' / ')} line can be returned to ${to === 'planned' ? 'the STO (required)' : 'dispatched'}.`);
  let stockBack = 0;
  if (to === 'planned') {
    // put back exactly what this line took out of the factory ledger (0 when it never went through the ledger)
    const [led] = await tx.query<{ net: number }>(`select coalesce(sum(qty_delta), 0)::int net from inventory_transactions where ref_type = 'blinkit_item' and ref_id = $1::text`, [itemId]);
    if (led.net < 0 && it.product_id) {
      stockBack = -led.net;
      const wh = await sourceWarehouse(tx, 'blinkit_item', itemId);
      await postTxn(tx, { productId: it.product_id, warehouseId: wh.id, allowNegative: wh.allowNegative, type: 'adjustment', qty: stockBack, occurred: ledgerTime(now, now), refType: 'blinkit_item', refId: itemId,
        remarks: `Blinkit STO ${it.ro} ${it.sku}: returned to STO (required) — stock put back`, idem: `bl-return:${itemId}:${crypto.randomUUID()}`, actor });
    }
    await tx.query(`update blinkit_sto_items set status = 'planned', qty_dispatched = 0, short_dispatch = 0, dispatch_date = null, cancel_reason = null, cancelled_date = null, status_blank = false, conflict_note = null where id = $1::uuid`, [itemId]);
  } else {
    await tx.query(`update blinkit_sto_items set status = 'dispatched', qty_received = 0, short_receipt = 0, delivered_date = null, conflict_note = null where id = $1::uuid`, [itemId]);
  }
  await tx.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source) values ('blinkit_item',$1::uuid,$2,$3,$4::uuid,'manual')`, [itemId, it.status, to, actor]);
  return { sku: it.sku as string, ro: it.ro as string, from: it.status as string, stockBack };
}

/** "Return to dispatch" / "Return to STO" for a whole STO: every line that is in a state that can go back moves; the others are left exactly as they are. */
export async function returnBlinkitSto(tx: Tx, actor: string, ro: string, to: ReturnTarget, now: string = today()) {
  const [sto] = await tx.query<{ id: string }>(`select id from blinkit_stos where ro_number = $1`, [ro.trim()]);
  if (!sto) throw new Error(`STO ${ro.trim()} not found`);
  const lines = await tx.query<{ id: string; status: string }>(`select id, status::text from blinkit_sto_items where sto_id = $1::uuid order by id`, [sto.id]);
  const eligible = lines.filter(l => RETURN_FROM[to].includes(l.status));
  if (!eligible.length) {
    const have = [...new Set(lines.map(l => l.status.replace('_', ' ')))].join(', ') || 'no lines';
    throw new Error(`STO ${ro.trim()} has no ${RETURN_FROM[to].join(' / ')} lines to return (its lines are: ${have}).`);
  }
  let stockBack = 0;
  for (const l of eligible) stockBack += (await returnBlinkitLine(tx, actor, l.id, to, now)).stockBack;
  return { ro: ro.trim(), moved: eligible.length, untouched: lines.length - eligible.length, stockBack };
}

export async function blinkitWarehouses(tx: Tx) {
  return tx.query<{ id: string; name: string }>(`select id, name from warehouses where kind = 'blinkit_wh' order by name`);
}
/** The code the Excel import gives a Blinkit warehouse of this name, so a hand-added warehouse and an imported one are the same row. */
export function blinkitWarehouseCode(name: string): string {
  return 'BL-' + name.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
}

/**
 * Adds Blinkit warehouses by name (so STOs can be raised for them). Only new rows are inserted: a name that already exists
 * (any capitalisation) is left exactly as it is and reported back.
 */
export async function addBlinkitWarehouses(tx: Tx, actor: string, names: string[]): Promise<{ added: string[]; existing: string[] }> {
  const byKey = new Map<string, string>();                      // first spelling of a name wins
  for (const n of names.map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean)) if (!byKey.has(n.toLowerCase())) byKey.set(n.toLowerCase(), n);
  const clean = [...byKey.values()];
  if (!clean.length) throw new Error('Enter the warehouse name');
  if (clean.length > 50) throw new Error('Add at most 50 warehouses at a time');
  const added: string[] = []; const existing: string[] = [];
  for (const name of clean) {
    if (name.length < 3 || name.length > 80) throw new Error(`"${name}": the name must be 3 to 80 characters`);
    if (!/[A-Za-z0-9]/.test(name)) throw new Error(`"${name}": the name needs letters or numbers`);
    const dup = await tx.query(`select 1 from warehouses where kind = 'blinkit_wh' and lower(name) = lower($1)`, [name]);
    if (dup.length) { existing.push(name); continue; }
    const [w] = await tx.query<{ id: string }>(`insert into warehouses (code, name, kind) values ($1, $2, 'blinkit_wh') on conflict do nothing returning id`, [blinkitWarehouseCode(name), name]);
    if (!w) { existing.push(name); continue; }          // the code belongs to a different warehouse: do not touch it
    await audit(tx, actor, 'create', 'warehouses', w.id, null, { name, kind: 'blinkit_wh' });
    added.push(name);
  }
  return { added, existing };
}

export async function blinkitFacets(tx: Tx) {
  const pr = await tx.query<{ priority: string }>(`select distinct priority from blinkit_stos where priority is not null order by 1`);
  return { priorities: pr.map(p => p.priority) };
}
export async function blinkitCounts(tx: Tx) {
  const [c] = await tx.query<any>(`select count(*)::int lines, count(*) filter (where status='planned')::int planned, count(*) filter (where status='dispatched')::int dispatched, count(*) filter (where status='delivered')::int delivered,
    count(*) filter (where status='cancelled')::int cancelled, count(*) filter (where status='expired')::int expired, count(*) filter (where status='needs_review')::int review, count(*) filter (where status='planned' and status_blank)::int blank,
    (select count(*)::int from blinkit_stos) stos from blinkit_sto_items`);
  return c as { lines: number; planned: number; dispatched: number; delivered: number; cancelled: number; expired: number; review: number; blank: number; stos: number };
}

export interface BlinkitLineEdit {
  /** required quantity — only while the line is still planned */
  qty?: number | null;
  /** STO level dates (shared by every line of the STO) */
  createdDate?: string | null; expectedDate?: string | null; apptExpiry?: string | null;
  /** line level dates */
  dispatchDate?: string | null; deliveredDate?: string | null; cancelledDate?: string | null;
  /** corrected quantities: what really left the factory / what Blinkit really received */
  qtyDispatched?: number | null; qtyReceived?: number | null;
}

/**
 * Manual edit of one STO line: quantity, every date, the Blinkit appointment expiry and the dispatched / received quantity
 * (the "short" figures are always worked out from them). Only what is sent is changed; every change is written to the audit log.
 * Correcting a dispatched quantity that already left the factory ledger posts the difference as an adjustment, so stock stays true.
 */
export async function editBlinkitLine(tx: Tx, actor: string, itemId: string, e: BlinkitLineEdit, now: string = today()) {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty_required, i.qty_dispatched, i.qty_received, i.product_id, i.dispatch_date::text dd, i.delivered_date::text dl, i.cancelled_date::text cd,
      s.id sto_id, s.ro_number, s.created_date::text created, s.expected_date::text expected, s.appointment_expiry::text expiry
    from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id where i.id=$1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found');
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const note = (k: string, from: unknown, to: unknown) => { changes[k] = { from, to }; };
  for (const [k, v] of Object.entries({ createdDate: e.createdDate, expectedDate: e.expectedDate, apptExpiry: e.apptExpiry, dispatchDate: e.dispatchDate, deliveredDate: e.deliveredDate, cancelledDate: e.cancelledDate }))
    if (v != null && !isRealDate(v)) throw new Error(`Enter a valid date (${k})`);

  // ---- quantity required
  if (e.qty != null && e.qty !== it.qty_required) {
    if (it.status !== 'planned') throw new Error('The required quantity can only be changed while the line is still planned.');
    if (!Number.isInteger(e.qty) || e.qty <= 0 || e.qty > 10_000_000) throw new Error('Quantity must be a whole number above zero');
    await tx.query(`update blinkit_sto_items set qty_required = $2 where id = $1::uuid`, [itemId, e.qty]);
    note('qty_required', it.qty_required, e.qty);
  }

  // ---- dispatched / received quantity (the short figures follow)
  const dispatchedStates = ['dispatched', 'delivered', 'expired'];
  let nd: number = it.qty_dispatched; let nr: number = it.qty_received;
  if (e.qtyDispatched != null && e.qtyDispatched !== it.qty_dispatched) {
    if (!dispatchedStates.includes(it.status)) throw new Error('The dispatched quantity can only be corrected once the line is dispatched.');
    if (!Number.isInteger(e.qtyDispatched) || e.qtyDispatched < 0 || e.qtyDispatched > it.qty_required) throw new Error(`Dispatched quantity must be between 0 and ${it.qty_required}`);
    nd = e.qtyDispatched;
  }
  if (e.qtyReceived != null && e.qtyReceived !== it.qty_received) {
    if (it.status !== 'delivered') throw new Error('The received quantity can only be corrected once the line is delivered.');
    if (!Number.isInteger(e.qtyReceived) || e.qtyReceived < 0) throw new Error('Received quantity must be a whole number');
    nr = e.qtyReceived;
  }
  if (it.status === 'delivered' && nr > nd) throw new Error(`Received quantity (${nr}) cannot be more than dispatched (${nd})`);
  if (nd !== it.qty_dispatched) {
    // Stock only moves if this line's dispatch went through the ledger: a stock-out entry exists, or it was dispatched here by hand
    // (a hand dispatch of 0 posts nothing yet). Lines that came from imported history without a ledger entry are left alone.
    const [led] = await tx.query<{ n: number }>(`select (select count(*) from inventory_transactions where ref_type = 'blinkit_item' and ref_id = $1::text and txn_type = 'dispatch_out')::int
      + (select count(*) from shipment_status_history where entity_type = 'blinkit_item' and entity_id = $1::uuid and to_status = 'dispatched' and source = 'manual')::int n`, [itemId]);
    if (led.n > 0 && it.product_id) {
      const wh = await sourceWarehouse(tx, 'blinkit_item', itemId);
      const back = it.qty_dispatched - nd; // positive: stock returns to the factory, negative: more leaves
      await postTxn(tx, { productId: it.product_id, warehouseId: wh.id, allowNegative: wh.allowNegative, type: 'adjustment', qty: back, occurred: ledgerTime(now, now), refType: 'blinkit_item', refId: itemId,
        remarks: `Blinkit STO ${it.ro_number}: dispatched quantity corrected ${it.qty_dispatched} → ${nd}`, idem: `bl-qtyfix:${itemId}:${crypto.randomUUID()}`, actor });
    }
    await tx.query(`update blinkit_sto_items set qty_dispatched = $2, short_dispatch = $3 where id = $1::uuid`, [itemId, nd, it.qty_required - nd]);
    note('qty_dispatched', it.qty_dispatched, nd);
  }
  if (it.status === 'delivered' && (nr !== it.qty_received || nd !== it.qty_dispatched)) {
    await tx.query(`update blinkit_sto_items set qty_received = $2, short_receipt = $3 where id = $1::uuid`, [itemId, nr, nd - nr]);
    if (nr !== it.qty_received) note('qty_received', it.qty_received, nr);
  }

  // ---- line dates
  const dd = e.dispatchDate !== undefined ? e.dispatchDate : it.dd;
  const dl = e.deliveredDate !== undefined ? e.deliveredDate : it.dl;
  if (e.dispatchDate !== undefined && e.dispatchDate !== it.dd) {
    if (!dispatchedStates.includes(it.status)) throw new Error('A dispatch date only exists once the line is dispatched');
    if (!e.dispatchDate) throw new Error('A dispatched line needs a dispatch date');
    notFuture(e.dispatchDate, now, 'The dispatch date');
    notBefore(dl, e.dispatchDate, 'The delivery date', 'the dispatch date');
    await tx.query(`update blinkit_sto_items set dispatch_date = $2::date where id = $1::uuid`, [itemId, e.dispatchDate]); note('dispatch_date', it.dd, e.dispatchDate);
  }
  if (e.deliveredDate !== undefined && e.deliveredDate !== it.dl) {
    if (it.status !== 'delivered') throw new Error('A delivery date only exists once the line is delivered');
    if (!e.deliveredDate) throw new Error('A delivered line needs a delivery date');
    notFuture(e.deliveredDate, now, 'The delivery date');
    notBefore(e.deliveredDate, dd, 'The delivery date', 'the dispatch date');
    await tx.query(`update blinkit_sto_items set delivered_date = $2::date where id = $1::uuid`, [itemId, e.deliveredDate]); note('delivered_date', it.dl, e.deliveredDate);
  }
  if (e.cancelledDate !== undefined && e.cancelledDate !== it.cd) {
    if (it.status !== 'cancelled') throw new Error('A cancellation date only exists once the line is cancelled');
    if (!e.cancelledDate) throw new Error('A cancelled line needs a cancellation date');
    notFuture(e.cancelledDate, now, 'The cancellation date');
    await tx.query(`update blinkit_sto_items set cancelled_date = $2::date where id = $1::uuid`, [itemId, e.cancelledDate]); note('cancelled_date', it.cd, e.cancelledDate);
  }
  if (Object.keys(changes).length) await audit(tx, actor, 'update', 'blinkit_sto_items', itemId, { sto: it.ro_number, ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.from])) }, { sto: it.ro_number, ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.to])) });

  // ---- STO level dates (apply to every line of the STO)
  const sto: Record<string, { col: string; from: string | null; to: string | null | undefined; required?: boolean }> = {
    created_date: { col: 'created_date', from: it.created, to: e.createdDate, required: true },
    expected_date: { col: 'expected_date', from: it.expected, to: e.expectedDate },
    appointment_expiry: { col: 'appointment_expiry', from: it.expiry, to: e.apptExpiry },
  };
  for (const [name, f] of Object.entries(sto)) {
    if (f.to === undefined || f.to === f.from) continue;
    if (f.required && !f.to) throw new Error('The STO date cannot be empty');
    if (name === 'created_date') notFuture(f.to, now, 'The STO date');
    await tx.query(`update blinkit_stos set ${f.col} = $2::date where id = $1::uuid`, [it.sto_id, f.to]);
    await audit(tx, actor, 'update', 'blinkit_stos', it.sto_id, { sto: it.ro_number, [name]: f.from }, { sto: it.ro_number, [name]: f.to });
  }
}

// ---------------------------------------------------------------- new STO entered by hand

export interface NewSto { ro: string; warehouseId: string; createdDate: string; expectedDate?: string | null; /** Blinkit appointment expiry, typed by hand */ apptExpiry?: string | null; priority?: string | null; items: { sku: string; qty: number }[] }

/** Creates an STO with PLANNED lines (what Blinkit asked for). Dispatching is done afterwards, line by line, as for any other STO. */
export async function createSto(tx: Tx, actor: string, o: NewSto) {
  const ro = o.ro.trim(); if (!ro) throw new Error('Enter the STO number');
  for (const [v, l] of [[o.createdDate, 'STO date'], [o.expectedDate, 'Expected date'], [o.apptExpiry, 'Appointment expiry']] as const) if (v && !isRealDate(v)) throw new Error(`${l}: enter a valid date`);
  if ((await tx.query(`select 1 from blinkit_stos where ro_number = $1`, [ro])).length) throw new Error(`STO ${ro} already exists`);
  const [wh] = await tx.query<{ id: string; name: string }>(`select id, name from warehouses where id = $1::uuid and kind = 'blinkit_wh'`, [o.warehouseId]);
  if (!wh) throw new Error('Choose the Blinkit warehouse');
  const idx = await productIndex(tx);
  const unknown: string[] = []; const merged = new Map<string, number>();
  for (const i of o.items) {
    const q = Math.round(Number(i.qty)); const s = String(i.sku ?? '').trim(); if (!s && !q) continue;
    const pid = idx.resolve({ sku: s, asin: null, upc: s });
    if (!pid) { unknown.push(s || '(blank)'); continue; }
    if (!(q > 0) || q > 10_000_000) throw new Error(`Enter a quantity above zero for ${idx.name.get(pid)}`);
    merged.set(pid, (merged.get(pid) ?? 0) + q);
  }
  if (unknown.length) throw new Error(`Not in the SKU Master: ${unknown.join(', ')}`);
  if (!merged.size) throw new Error('Add at least one SKU with a quantity');
  const [sto] = await tx.query<{ id: string }>(`insert into blinkit_stos (ro_number, warehouse_id, created_date, expected_date, appointment_expiry, priority) values ($1,$2::uuid,$3::date,$4::date,$5::date,$6) returning id`,
    [ro, wh.id, o.createdDate, o.expectedDate ?? null, o.apptExpiry ?? null, o.priority?.trim() || null]);
  const ids = [...merged.keys()];
  const prod = await tx.query<any>(`select p.id, p.display_sku, p.name, p.hsn_code, p.landing_rate::float landing, p.mrp::float mrp,
      (select value from sku_identifiers where product_id = p.id and kind = 'upc' order by created_at limit 1) upc,
      (select value from sku_identifiers where product_id = p.id and kind = 'item_code' order by created_at limit 1) item_code
    from products p where p.id = any($1::uuid[])`, [ids]);
  for (const p of prod) {
    const [row] = await tx.query<{ id: string }>(`insert into blinkit_sto_items (sto_id, product_id, line_key, upc, item_code, hsn_code, description, landing_rate, mrp, qty_required, status)
      values ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,$10,'planned') returning id`, [sto.id, p.id, p.display_sku, p.upc, p.item_code, p.hsn_code, p.name, p.landing, p.mrp, merged.get(p.id)]);
    await tx.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source) values ('blinkit_item',$1::uuid,null,'planned',$2::uuid,'manual')`, [row.id, actor]);
  }
  await audit(tx, actor, 'create', 'blinkit_stos', sto.id, null, { sto: ro, warehouse: wh.name, lines: prod.length, units: [...merged.values()].reduce((a, b) => a + b, 0), created: o.createdDate, expected: o.expectedDate ?? null, appointment_expiry: o.apptExpiry ?? null });
  return { id: sto.id, lines: prod.length };
}

// ---------------------------------------------------------------- add / delete a line of an existing STO

/** Adds one SKU to an STO that already exists, as a PLANNED line (what Blinkit asked for). A SKU can be on an STO only once — change its quantity instead. */
export async function addStoLine(tx: Tx, actor: string, ro: string, skuText: string, qtyIn: number) {
  const [sto] = await tx.query<{ id: string }>(`select id from blinkit_stos where ro_number = $1 for update`, [ro]);
  if (!sto) throw new Error(`STO ${ro} not found`);
  const qty = Math.round(Number(qtyIn));
  if (!(qty > 0) || qty > 10_000_000) throw new Error('Enter a quantity above zero');
  const s = String(skuText ?? '').trim(); if (!s) throw new Error('Enter the SKU');
  const pid = (await productIndex(tx)).resolve({ sku: s, asin: null, upc: s });
  if (!pid) throw new Error(`Not in the SKU Master: ${s}`);
  const [p] = await tx.query<any>(`select p.id, p.display_sku, p.name, p.hsn_code, p.landing_rate::float landing, p.mrp::float mrp,
      (select value from sku_identifiers where product_id = p.id and kind = 'upc' order by created_at limit 1) upc,
      (select value from sku_identifiers where product_id = p.id and kind = 'item_code' order by created_at limit 1) item_code
    from products p where p.id = $1::uuid`, [pid]);
  const dup = await tx.query(`select 1 from blinkit_sto_items where sto_id = $1::uuid and (product_id = $2::uuid or line_key = $3)`, [sto.id, p.id, p.display_sku]);
  if (dup.length) throw new Error(`${p.display_sku} is already on STO ${ro} — edit that line's quantity instead`);
  const [row] = await tx.query<{ id: string }>(`insert into blinkit_sto_items (sto_id, product_id, line_key, upc, item_code, hsn_code, description, landing_rate, mrp, qty_required, status)
    values ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,$10,'planned') returning id`, [sto.id, p.id, p.display_sku, p.upc, p.item_code, p.hsn_code, p.name, p.landing, p.mrp, qty]);
  await tx.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source) values ('blinkit_item',$1::uuid,null,'planned',$2::uuid,'manual')`, [row.id, actor]);
  return { id: row.id, sku: p.display_sku as string };
}

/**
 * Deletes a line that has not left the factory: still planned (or needing review) with nothing dispatched and no stock entry.
 * A line that was dispatched must be CANCELLED instead (that puts the stock back). When the last line goes, the empty STO goes too.
 * The deleted line is kept in the audit log (the database row trigger records it).
 */
export async function deleteStoLine(tx: Tx, actor: string, itemId: string): Promise<{ sku: string; ro: string; stoDeleted: boolean }> {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty_dispatched, i.qty_required, i.sto_id, s.ro_number ro, coalesce(p.display_sku, i.line_key) sku,
      (select count(*)::int from inventory_transactions where ref_type = 'blinkit_item' and ref_id = i.id::text) ledger
    from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id left join products p on p.id = i.product_id where i.id = $1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found — it may already be deleted');
  if (!['planned', 'needs_review'].includes(it.status) || it.qty_dispatched > 0 || it.ledger > 0)
    throw new Error('Only a line that has not been dispatched can be deleted. Use Cancel for a dispatched line — that puts its stock back.');
  await tx.query(`delete from blinkit_sto_items where id = $1::uuid`, [itemId]);
  const [left] = await tx.query<{ n: number }>(`select count(*)::int n from blinkit_sto_items where sto_id = $1::uuid`, [it.sto_id]);
  let stoDeleted = false;
  if (left.n === 0) {
    const [h] = await tx.query<any>(`select ro_number, created_date::text created, expected_date::text expected, priority from blinkit_stos where id = $1::uuid`, [it.sto_id]);
    await tx.query(`delete from blinkit_stos where id = $1::uuid`, [it.sto_id]);
    await audit(tx, actor, 'delete', 'blinkit_stos', it.sto_id, { sto: h.ro_number, created: h.created, expected: h.expected, priority: h.priority, reason: 'last line deleted' }, null);
    stoDeleted = true;
  }
  return { sku: it.sku, ro: it.ro, stoDeleted };
}

// ---------------------------------------------------------------- dispatch summary ("Took a SS" sheet)

export interface SummaryLine { sku: string; qty: number; short: number; boxQty: number; l: number | null; b: number | null; h: number | null; w: number | null }
/** Which lines the dispatch summary counts: what has gone out (the sheet's own rule) or what is still only requested (planned). */
export type SummaryBasis = 'dispatched' | 'planned';
export const summaryBasis = (v: unknown): SummaryBasis => (v === 'planned' ? 'planned' : 'dispatched');
/** STOs that have something dispatched (or, for the planned basis, still requested), newest first — the list to pick from. */
export async function stosWithDispatches(tx: Tx, basis: SummaryBasis = 'dispatched') {
  const planned = basis === 'planned';
  return tx.query<{ ro: string; warehouse: string | null; created: string | null; lines: number; units: number }>(`
    select s.ro_number ro, wh.name warehouse, s.created_date::text created, count(*)::int lines, sum(${planned ? 'i.qty_required' : 'i.qty_dispatched'})::int units
      from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id left join warehouses wh on wh.id = s.warehouse_id
     where i.status = '${planned ? 'planned' : 'dispatched'}' group by s.id, s.ro_number, wh.name, s.created_date order by s.created_date desc nulls last, s.ro_number desc limit 400`);
}
/** The lines of one STO with each SKU's carton size, exactly what the sheet needs to work out boxes, volume and weight. */
export async function stoSummary(tx: Tx, ro: string, basis: SummaryBasis = 'dispatched'): Promise<{ ro: string; warehouse: string | null; lines: SummaryLine[] } | null> {
  const planned = basis === 'planned';
  const [header, lines] = await Promise.all([
    tx.query<{ warehouse: string | null }>(`select wh.name warehouse from blinkit_stos s left join warehouses wh on wh.id = s.warehouse_id where s.ro_number = $1`, [ro]),
    tx.query<any>(`
    select coalesce(p.display_sku, i.line_key) sku, sum(${planned ? 'i.qty_required' : 'i.qty_dispatched'})::int qty, ${planned ? '0' : 'sum(i.short_dispatch)'}::int short, coalesce(p.box_qty, 1) box_qty,
           p.box_l::float l, p.box_b::float b, p.box_h::float h, p.box_weight::float w
      from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id left join products p on p.id = i.product_id
     where s.ro_number = $1 and i.status = '${planned ? 'planned' : 'dispatched'}' group by 1, p.box_qty, p.box_l, p.box_b, p.box_h, p.box_weight order by 1`, [ro]),
  ]);
  if (!header.length) return null;
  return { ro, warehouse: header[0].warehouse, lines: lines.map((r: any) => ({ sku: r.sku, qty: r.qty, short: r.short, boxQty: r.box_qty, l: r.l, b: r.b, h: r.h, w: r.w })) };
}

// ---------------------------------------------------------------- one row per STO, and everything you can do to a whole STO

export interface StoRow {
  ro: string; warehouse: string | null; created: string | null; expected: string | null; expiry: string | null; priority: string | null;
  lines: number; required: number; dispatched: number; received: number; shortDispatch: number; shortReceipt: number;
  by: { planned: number; dispatched: number; delivered: number; cancelled: number; expired: number; needs_review: number };
}

/** The STOs that have at least one line matching the filters — with the totals of ALL their lines. Same filters as the line list. */
export async function listStos(tx: Tx, f: LineFilters, page: number, pageSize = 50) {
  const w = where(f);
  const has = `exists (select 1 from blinkit_sto_items i left join products p on p.id = i.product_id where i.sto_id = s.id and ${w.sql})`;
  const [[{ n }], rows] = await Promise.all([
    tx.query<{ n: number }>(`select count(*)::int n from blinkit_stos s where ${has}`, w.p),
    tx.query<any>(`
      select s.ro_number ro, wh.name warehouse, s.created_date::text created, s.expected_date::text expected, s.appointment_expiry::text expiry, s.priority,
             a.lines, a.required, a.dispatched, a.received, a.short_d, a.short_r, a.n_planned, a.n_dispatched, a.n_delivered, a.n_cancelled, a.n_expired, a.n_review
        from blinkit_stos s left join warehouses wh on wh.id = s.warehouse_id
        join lateral (select count(*)::int lines,
               coalesce(sum(i.qty_required) filter (where i.status <> 'cancelled'), 0)::int required, coalesce(sum(i.qty_dispatched) filter (where i.status <> 'cancelled'), 0)::int dispatched,
               coalesce(sum(i.qty_received) filter (where i.status = 'delivered'), 0)::int received,
               coalesce(sum(i.short_dispatch) filter (where i.status <> 'cancelled'), 0)::int short_d, coalesce(sum(i.short_receipt) filter (where i.status = 'delivered'), 0)::int short_r,
               count(*) filter (where i.status = 'planned')::int n_planned, count(*) filter (where i.status = 'dispatched')::int n_dispatched, count(*) filter (where i.status = 'delivered')::int n_delivered,
               count(*) filter (where i.status = 'cancelled')::int n_cancelled, count(*) filter (where i.status = 'expired')::int n_expired, count(*) filter (where i.status = 'needs_review')::int n_review
          from blinkit_sto_items i where i.sto_id = s.id) a on true
       where ${has} order by s.created_date desc nulls last, s.ro_number desc limit ${pageSize} offset ${(Math.max(1, page) - 1) * pageSize}`, w.p),
  ]);
  const list: StoRow[] = rows.map((r: any) => ({ ro: r.ro, warehouse: r.warehouse, created: r.created, expected: r.expected, expiry: r.expiry, priority: r.priority, lines: r.lines, required: r.required, dispatched: r.dispatched, received: r.received,
    shortDispatch: r.short_d, shortReceipt: r.short_r, by: { planned: r.n_planned, dispatched: r.n_dispatched, delivered: r.n_delivered, cancelled: r.n_cancelled, expired: r.n_expired, needs_review: r.n_review } }));
  return { rows: list, total: n, pages: Math.max(1, Math.ceil(n / pageSize)) };
}

export interface StoLineDetail {
  id: string; sku: string; itemCode: string | null; description: string | null; status: string; required: number; dispatched: number; received: number; shortDispatch: number; shortReceipt: number;
  dispatchDate: string | null; deliveredDate: string | null; cancelledDate: string | null; created: string | null; expected: string | null; expiry: string | null;
  boxQty: number; l: number | null; b: number | null; h: number | null; w: number | null; deletable: boolean; godown: string | null;
}
/** One STO with all its lines (and each SKU's carton size, for the VM / DM figures). Loaded when the STO is opened, not with the list. */
export async function stoDetail(tx: Tx, ro: string): Promise<{ ro: string; warehouse: string | null; created: string | null; expected: string | null; expiry: string | null; priority: string | null; lines: StoLineDetail[] } | null> {
  const [h] = await tx.query<any>(`select s.id, wh.name warehouse, s.created_date::text created, s.expected_date::text expected, s.appointment_expiry::text expiry, s.priority from blinkit_stos s left join warehouses wh on wh.id = s.warehouse_id where s.ro_number = $1`, [ro]);
  if (!h) return null;
  const rows = await tx.query<any>(`
    select i.id, coalesce(p.display_sku, i.line_key) sku, i.item_code, i.description, i.status, i.qty_required, i.qty_dispatched, i.qty_received, i.short_dispatch, i.short_receipt,
           i.dispatch_date::text dd, i.delivered_date::text vd, i.cancelled_date::text cd, coalesce(p.box_qty, 1) box_qty, p.box_l::float l, p.box_b::float b, p.box_h::float h, p.box_weight::float w,
           (select count(*)::int from inventory_transactions t where t.ref_type = 'blinkit_item' and t.ref_id = i.id::text) ledger,
           case when i.status in ('dispatched','delivered','expired') then (select case w.code when 'A88' then 'A-88' else 'A-16' end from inventory_transactions t join warehouses w on w.id = t.warehouse_id where t.ref_type = 'blinkit_item' and t.ref_id = i.id::text and t.txn_type = 'dispatch_out' order by t.id desc limit 1) end godown
      from blinkit_sto_items i left join products p on p.id = i.product_id where i.sto_id = $1::uuid order by coalesce(p.display_sku, i.line_key)`, [h.id]);
  return { ro, warehouse: h.warehouse, created: h.created, expected: h.expected, expiry: h.expiry, priority: h.priority,
    lines: rows.map((r: any) => ({ id: r.id, sku: r.sku, itemCode: r.item_code, description: r.description, status: r.status, required: r.qty_required, dispatched: r.qty_dispatched, received: r.qty_received, shortDispatch: r.short_dispatch, shortReceipt: r.short_receipt,
      dispatchDate: r.dd, deliveredDate: r.vd, cancelledDate: r.cd, created: h.created, expected: h.expected, expiry: h.expiry, boxQty: r.box_qty, l: r.l, b: r.b, h: r.h, w: r.w,
      deletable: ['planned', 'needs_review'].includes(r.status) && r.qty_dispatched === 0 && r.ledger === 0, godown: r.godown })) };
}

async function stoLineIds(tx: Tx, ro: string, ids: string[]) {
  const have = await tx.query<{ id: string }>(`select i.id from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id where s.ro_number = $1 and i.id = any($2::uuid[])`, [ro, ids]);
  if (have.length !== new Set(ids).size) throw new Error('A line does not belong to this STO — reload and try again');
}

/**
 * Dispatch (or deliver) several lines of one STO in one go, each with its own quantity — a smaller number than required (or dispatched) is recorded as SHORT.
 * Everything is one transaction: if any line is refused, none of them is changed.
 */
export async function moveStoLines(tx: Tx, actor: string, ro: string, to: 'dispatched' | 'delivered', items: { id: string; qty: number }[], date: string | null, now: string = today(), from: Godown = 'A16') {
  if (!items.length) throw new Error(`Select at least one line to mark ${to}`);
  if (items.length > 500) throw new Error('Too many lines');
  await stoLineIds(tx, ro, items.map(i => i.id));
  for (const it of items) await setBlinkitLineStatus(tx, actor, it.id, to, { qty: it.qty, date, today: now, from });
  return { moved: items.length, units: items.reduce((s, i) => s + i.qty, 0) };
}

/** Cancels every line of the STO that can still be cancelled (planned, dispatched, expired, to review). Dispatched lines put their stock back. Delivered / already cancelled lines stay. */
export async function cancelSto(tx: Tx, actor: string, ro: string, reason: string | null, date: string | null, now: string = today()) {
  const lines = await tx.query<{ id: string; status: string }>(`select i.id, i.status from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id where s.ro_number = $1 order by i.id`, [ro]);
  if (!lines.length) throw new Error(`STO ${ro} not found`);
  const open = lines.filter(l => ['planned', 'dispatched', 'expired', 'needs_review'].includes(l.status));
  if (!open.length) throw new Error(`STO ${ro} has no line left to cancel (its lines are: ${[...new Set(lines.map(l => l.status))].join(', ')})`);
  for (const l of open) await setBlinkitLineStatus(tx, actor, l.id, 'cancelled', { reason, date, today: now });
  return { cancelled: open.length, kept: lines.length - open.length };
}

/** Deletes a whole STO — only when none of its lines has left the factory (otherwise cancel it). The audit log keeps every deleted line. */
export async function deleteSto(tx: Tx, actor: string, ro: string) {
  const lines = await tx.query<{ id: string }>(`select i.id from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id where s.ro_number = $1`, [ro]);
  if (!lines.length) throw new Error(`STO ${ro} not found`);
  for (const l of lines) await deleteStoLine(tx, actor, l.id);
  return { deleted: lines.length };
}
