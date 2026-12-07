import type { Tx } from '../db/types';
import { normSku } from '../engine/normalize';
import { factoryId, manualAdjustment, recordInward, reserve } from './inventory';

export interface FactoryRow { id: string; sku: string; name: string | null; onHand: number; reserved: number; available: number; recorded: boolean; lastMove: string | null; box: number; minStock: number | null }
export async function factoryStock(tx: Tx): Promise<FactoryRow[]> {
  const rows = await tx.query<any>(`
    select p.id, p.display_sku sku, p.name, p.box_qty, p.min_stock_level, b.qty_on_hand, b.qty_reserved, (b.product_id is not null) recorded,
           (select max(t.occurred_at)::text from inventory_transactions t where t.product_id = p.id and t.warehouse_id = w.id) last_move
      from products p left join warehouses w on w.code = 'FACTORY'
      left join inventory_balances b on b.product_id = p.id and b.warehouse_id = w.id
     where p.active order by p.sku`);
  return rows.map((r: any) => ({ id: r.id, sku: r.sku, name: r.name, onHand: r.qty_on_hand ?? 0, reserved: r.qty_reserved ?? 0, available: (r.qty_on_hand ?? 0) - (r.qty_reserved ?? 0), recorded: r.recorded, lastMove: r.last_move ? String(r.last_move).slice(0, 10) : null, box: r.box_qty, minStock: r.min_stock_level }));
}

export type StockOp = { sku: string; mode: 'delta' | 'count'; qty: number; reason: string; idem: string };
async function productBySku(tx: Tx, skuRaw: string) {
  const sku = normSku(skuRaw); if (!sku) throw new Error('Enter a SKU');
  const [p] = await tx.query<{ id: string; sku: string }>(`select id, sku from products where sku = $1`, [sku]);
  if (!p) throw new Error(`SKU ${sku} is not in the SKU Master`);
  return p;
}
/** Manual adjustment: either "change by" or "physical count" (the difference is posted). */
export async function adjustStock(tx: Tx, actor: string, o: StockOp) {
  if (!Number.isInteger(o.qty)) throw new Error('Quantity must be a whole number');
  if (!o.reason.trim()) throw new Error('A reason is required');
  const p = await productBySku(tx, o.sku);
  let delta = o.qty;
  if (o.mode === 'count') {
    if (o.qty < 0) throw new Error('A counted quantity cannot be negative');
    const wh = await factoryId(tx);
    const [b] = await tx.query<{ q: number }>(`select coalesce((select qty_on_hand from inventory_balances where product_id = $1::uuid and warehouse_id = $2::uuid),0) q`, [p.id, wh]);
    delta = o.qty - b.q;
    if (delta === 0) throw new Error('The count equals the current stock — nothing to adjust');
  }
  await manualAdjustment(tx, actor, { productId: p.id, delta, reason: (o.mode === 'count' ? 'Stock count: ' : '') + o.reason, idem: o.idem });
  return { sku: p.sku, delta };
}
export async function reserveStock(tx: Tx, actor: string, o: { sku: string; qty: number; reason: string; idem: string }) {
  if (!Number.isInteger(o.qty) || o.qty === 0) throw new Error('Enter a whole number (positive to reserve, negative to release)');
  if (!o.reason.trim()) throw new Error('A reason is required');
  const p = await productBySku(tx, o.sku);
  await reserve(tx, actor, { productId: p.id, qty: o.qty, reason: o.reason.trim(), idem: o.idem });
  return { sku: p.sku };
}

export interface LedgerFilters { q?: string; type?: string; from?: string; to?: string }
export async function ledger(tx: Tx, f: LedgerFilters, page: number, size = 50) {
  const c: string[] = ['true']; const p: unknown[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); c.push(sql.replaceAll('?', '$' + p.length)); };
  if (f.q) add('(pr.sku ilike ? or t.remarks ilike ?)', '%' + f.q + '%');
  if (f.type) add('t.txn_type = ?::txn_type', f.type);
  if (f.from) add('t.occurred_at >= ?::date', f.from);
  if (f.to) add("t.occurred_at < (?::date + 1)", f.to);
  const from = `inventory_transactions t join products pr on pr.id = t.product_id join warehouses w on w.id = t.warehouse_id left join profiles u on u.id = t.created_by where ${c.join(' and ')}`;
  const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int n from ${from}`, p);
  const rows = await tx.query<any>(`select t.id, t.occurred_at::text at, pr.display_sku sku, w.code wh, t.txn_type::text type, t.qty_delta, t.reserved_delta, t.ref_type, t.remarks, u.full_name by from ${from} order by t.id desc limit ${size} offset ${(Math.max(1, page) - 1) * size}`, p);
  return { rows, total: n, pages: Math.max(1, Math.ceil(n / size)) };
}

export interface InwardFilters { q?: string; from?: string; to?: string }
export async function listInward(tx: Tx, f: InwardFilters, page: number, size = 50) {
  const c: string[] = ['true']; const p: unknown[] = [];
  const add = (sql: string, v: unknown) => { p.push(v); c.push(sql.replaceAll('?', '$' + p.length)); };
  if (f.q) add('(pr.sku ilike ? or i.remarks ilike ? or i.source ilike ?)', '%' + f.q + '%');
  if (f.from) add('i.inward_date >= ?::date', f.from);
  if (f.to) add('i.inward_date <= ?::date', f.to);
  const from = `inward_records i join products pr on pr.id = i.product_id left join profiles u on u.id = i.created_by where ${c.join(' and ')}`;
  const [t] = await tx.query<any>(`select count(*)::int n, coalesce(sum(i.qty),0)::int units from ${from}`, p);
  const rows = await tx.query<any>(`select i.id, i.inward_date::text date, pr.display_sku sku, i.qty, i.amount::float amount, i.source, i.remarks, (i.txn_id is not null) posted, u.full_name by from ${from} order by i.inward_date desc, i.created_at desc limit ${size} offset ${(Math.max(1, page) - 1) * size}`, p);
  return { rows, total: t.n, units: t.units, pages: Math.max(1, Math.ceil(t.n / size)) };
}
export async function addInward(tx: Tx, actor: string, o: { date: string; sku: string; qty: number; amount?: number | null; source?: string; remarks?: string; idem: string }) {
  const p = await productBySku(tx, o.sku);
  const r = await recordInward(tx, actor, { date: o.date, productId: p.id, qty: o.qty, amount: o.amount ?? null, source: o.source, remarks: o.remarks, idem: 'manual:' + o.idem });
  return { sku: p.sku, duplicate: r.duplicate };
}

export interface OrderView { id: string; number: string; status: string; expected: string | null; notes: string | null; supplier?: string | null; created: string; by: string | null; items: { id: string; sku: string; name: string | null; ordered: number; received: number; recommended: number | null }[] }
export async function listOrders(tx: Tx, kind: 'mo' | 'po', status?: string): Promise<OrderView[]> {
  const t = kind === 'mo' ? { h: 'manufacturing_orders', i: 'manufacturing_order_items', fk: 'mo_id', num: 'mo_number', sup: `null::text` } : { h: 'purchase_orders', i: 'purchase_order_items', fk: 'po_id', num: 'po_number', sup: 'h.supplier' };
  const heads = await tx.query<any>(`select h.id, h.${t.num} number, h.status::text, h.expected_date::text expected, h.notes, ${t.sup} supplier, h.created_at::text created, u.full_name by from ${t.h} h left join profiles u on u.id = h.created_by ${status ? 'where h.status = $1::order_status' : ''} order by h.created_at desc limit 100`, status ? [status] : []);
  if (!heads.length) return [];
  const items = await tx.query<any>(`select i.id, i.${t.fk} oid, p.display_sku sku, p.name, i.qty_ordered, i.qty_received, r.recommended_qty from ${t.i} i join products p on p.id = i.product_id left join purchase_decisions d on d.id = i.decision_id left join purchase_recommendations r on r.id = d.recommendation_id where i.${t.fk} = any($1::uuid[]) order by p.sku`, [heads.map((h: any) => h.id)]);
  return heads.map((h: any) => ({ id: h.id, number: h.number, status: h.status, expected: h.expected, notes: h.notes, supplier: h.supplier, created: h.created, by: h.by,
    items: items.filter((i: any) => i.oid === h.id).map((i: any) => ({ id: i.id, sku: i.sku, name: i.name, ordered: i.qty_ordered, received: i.qty_received, recommended: i.recommended_qty })) }));
}
export async function cancelOrder(tx: Tx, kind: 'mo' | 'po', id: string) {
  const t = kind === 'mo' ? { h: 'manufacturing_orders', i: 'manufacturing_order_items', fk: 'mo_id' } : { h: 'purchase_orders', i: 'purchase_order_items', fk: 'po_id' };
  const [o] = await tx.query<{ status: string }>(`select status::text from ${t.h} where id = $1::uuid for update`, [id]);
  if (!o) throw new Error('Order not found');
  if (['received', 'cancelled'].includes(o.status)) throw new Error(`A ${o.status} order cannot be cancelled`);
  const [r] = await tx.query<{ n: number }>(`select count(*)::int n from ${t.i} where ${t.fk} = $1::uuid and qty_received > 0`, [id]);
  if (r.n > 0) throw new Error('Goods were already received against this order, so it cannot be cancelled. Receive the rest or leave it open.');
  await tx.query(`update ${t.h} set status = 'cancelled' where id = $1::uuid`, [id]);
}
