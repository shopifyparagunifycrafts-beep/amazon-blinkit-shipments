import type { Tx } from '../db/types';
import { stockAlerts, stoAlerts, outstanding, isOpenRequirement, type Alert, type StoLine } from '../engine/blinkit';
import type { Settings } from '../engine/settings';
import { factoryId, postTxn } from './inventory';
import { audit } from './audit';

export interface LineFilters { q?: string; warehouseId?: string; status?: string; priority?: string; from?: string; to?: string }

function where(f: LineFilters) {
  const c: string[] = ['true']; const p: unknown[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); c.push(sql.replace('?', '$' + p.length)); };
  if (f.q) add(`(p.sku ilike ? or s.ro_number ilike ? or i.description ilike ? or i.upc ilike ? or i.item_code ilike ?)`.replaceAll('?', '$' + (p.length + 1)), '%' + f.q.trim() + '%');
  if (f.warehouseId) add('s.warehouse_id = ?::uuid', f.warehouseId);
  if (f.status) add('i.status = ?::line_status', f.status);
  if (f.priority) add('s.priority = ?', f.priority);
  if (f.from) add('s.created_date >= ?::date', f.from);
  if (f.to) add('s.created_date <= ?::date', f.to);
  return { sql: c.join(' and '), p };
}

export async function listStoLines(tx: Tx, f: LineFilters, page: number, pageSize = 50) {
  const w = where(f);
  const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int n from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id left join products p on p.id=i.product_id where ${w.sql}`, w.p);
  const rows = await tx.query<any>(`
    select i.id, s.expected_date::text expected_date, s.created_date::text created_date, wh.name warehouse, coalesce(p.display_sku, i.line_key) sku, s.ro_number, i.item_code, i.hsn_code, i.upc, i.description,
           i.qty_required, i.qty_dispatched, i.qty_received, i.landing_rate::float landing_rate, i.mrp::float mrp, i.total_amount::float total_amount, i.status, i.status_blank, s.priority,
           i.short_dispatch, s.appointment_expiry::text appointment_expiry, i.conflict_note
      from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id left join products p on p.id=i.product_id left join warehouses wh on wh.id=s.warehouse_id
     where ${w.sql} order by s.created_date desc nulls last, s.ro_number, p.sku limit ${pageSize} offset ${(Math.max(1, page) - 1) * pageSize}`, w.p);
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
        or (i.status = 'delivered' and i.short_dispatch > 0 and i.delivered_date >= $1::date - 60)`, [today]);
  return rows.map((r: any): StoLine => ({ id: r.id, ro: r.ro, warehouse: r.warehouse, sku: r.sku, productId: r.product_id, status: r.status, statusBlank: r.status_blank, createdDate: r.created_date, dispatchDate: r.dispatch_date,
    deliveredDate: r.delivered_date, appointmentExpiry: r.appointment_expiry, qtyRequired: r.qty_required, qtyDispatched: r.qty_dispatched, qtyReceived: r.qty_received, shortDispatch: r.short_dispatch, shortReceipt: r.short_receipt, priority: r.priority }));
}

export async function blinkitAlerts(tx: Tx, s: Settings, today: string): Promise<{ alerts: Alert[]; lines: StoLine[] }> {
  const lines = await loadAlertLines(tx, today);
  const stock = await tx.query<any>(`select p.id product_id, p.display_sku sku, coalesce(sum(b.qty_on_hand),0)::int fg from products p left join inventory_balances b on b.product_id=p.id left join warehouses w on w.id=b.warehouse_id and w.kind='factory' where p.sold_on_blinkit and p.active group by 1,2`);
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
export async function setBlinkitLineStatus(tx: Tx, actor: string, itemId: string, to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null; date?: string | null } = {}) {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty_required, i.qty_dispatched, i.product_id, s.ro_number from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id where i.id=$1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found');
  if (!NEXT[it.status]?.includes(to)) throw new Error(`A ${it.status} line cannot become ${to}`);
  const wh = await factoryId(tx);
  if (to === 'dispatched') {
    const q = o.qty ?? it.qty_required;
    if (!Number.isInteger(q) || q < 0 || q > it.qty_required) throw new Error(`Dispatch quantity must be between 0 and ${it.qty_required}`);
    if (!it.product_id) throw new Error('This line has no SKU mapping yet — resolve it in the mapping queue first');
    if (q > 0) await postTxn(tx, { productId: it.product_id, warehouseId: wh, type: 'dispatch_out', qty: -q, refType: 'blinkit_item', refId: it.id, remarks: `Blinkit STO ${it.ro_number} dispatched`, idem: 'bl-dispatch:' + it.id, actor });
    await tx.query(`update blinkit_sto_items set status='dispatched', qty_dispatched=$2, short_dispatch=$3, status_blank=false, dispatch_date=coalesce($4::date,current_date) where id=$1::uuid`, [itemId, q, it.qty_required - q, o.date ?? null]);
  } else if (to === 'delivered') {
    const q = o.qty ?? it.qty_dispatched;
    if (!Number.isInteger(q) || q < 0 || q > it.qty_dispatched) throw new Error(`Received quantity must be between 0 and ${it.qty_dispatched}`);
    await tx.query(`update blinkit_sto_items set status='delivered', qty_received=$2, short_receipt=$3, delivered_date=coalesce($4::date,current_date) where id=$1::uuid`, [itemId, q, it.qty_dispatched - q, o.date ?? null]);
  } else if (to === 'cancelled') {
    if (it.status === 'dispatched' && it.product_id && it.qty_dispatched > 0)
      await postTxn(tx, { productId: it.product_id, warehouseId: wh, type: 'adjustment', qty: it.qty_dispatched, refType: 'blinkit_item', refId: it.id, remarks: `Blinkit STO ${it.ro_number} cancelled after dispatch — stock returned`, idem: 'bl-cancel:' + it.id, actor });
    await tx.query(`update blinkit_sto_items set status='cancelled', cancel_reason=$2, cancelled_date=coalesce($3::date,current_date), status_blank=false where id=$1::uuid`, [itemId, o.reason ?? null, o.date ?? null]);
  } else await tx.query(`update blinkit_sto_items set status=$2::line_status, conflict_note=null where id=$1::uuid`, [itemId, to]);
  await tx.query(`insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source) values ('blinkit_item',$1::uuid,$2,$3,$4::uuid,'manual')`, [itemId, it.status, to, actor]);
}

export async function blinkitWarehouses(tx: Tx) {
  return tx.query<{ id: string; name: string }>(`select id, name from warehouses where kind = 'blinkit_wh' order by name`);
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

/** Manual edit of one STO line (quantity, only while still planned) and/or the STO's expected date. */
export async function editBlinkitLine(tx: Tx, actor: string, itemId: string, e: { qty?: number | null; expectedDate?: string | null }) {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty_required, i.qty_dispatched, s.id sto_id, s.ro_number, s.expected_date::text expected from blinkit_sto_items i join blinkit_stos s on s.id=i.sto_id where i.id=$1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found');
  if (e.qty != null && e.qty !== it.qty_required) {
    if (it.status !== 'planned') throw new Error('The required quantity can only be changed while the line is still planned.');
    if (!Number.isInteger(e.qty) || e.qty <= 0 || e.qty > 10_000_000) throw new Error('Quantity must be a whole number above zero');
    await tx.query(`update blinkit_sto_items set qty_required = $2 where id = $1::uuid`, [itemId, e.qty]);
  }
  if (e.expectedDate !== undefined && e.expectedDate !== it.expected) {
    await tx.query(`update blinkit_stos set expected_date = $2::date where id = $1::uuid`, [it.sto_id, e.expectedDate]);
    await audit(tx, actor, 'update', 'blinkit_stos', it.sto_id, { sto: it.ro_number, expected_date: it.expected }, { sto: it.ro_number, expected_date: e.expectedDate });
  }
}
