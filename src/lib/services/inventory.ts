import type { Tx } from '../db/types';
import type { Godown } from '../godowns';
import { FACTORY_CODE, ensureA88Warehouse, ensureFactoryWarehouse } from './import-commit';

export async function factoryId(tx: Tx) { return ensureFactoryWarehouse(tx); }

/** Where a dispatch from this godown is posted. A-88's balance here may go below zero: its real stock is in the A-88 ERP. */
export async function godownWarehouse(tx: Tx, g: Godown = 'A16') {
  return g === 'A88' ? { id: await ensureA88Warehouse(tx), allowNegative: true } : { id: await factoryId(tx), allowNegative: false };
}

/** The godown a shipment line was last dispatched from, so a cancel / return / correction goes back to the same place. */
export async function sourceWarehouse(tx: Tx, refType: 'amazon_item' | 'blinkit_item', refId: string) {
  const [t] = await tx.query<{ id: string; code: string }>(`select w.id, w.code from inventory_transactions t join warehouses w on w.id = t.warehouse_id
     where t.ref_type = $1 and t.ref_id = $2 and t.txn_type = 'dispatch_out' order by t.id desc limit 1`, [refType, refId]);
  return t ? { id: t.id, allowNegative: t.code === 'A88' } : { id: await factoryId(tx), allowNegative: false };
}

/** The ONLY way stock changes. Wraps the post_inventory_txn() SQL function (row-locked, idempotent, never negative). */
export async function postTxn(tx: Tx, p: { productId: string; warehouseId: string; type: string; qty: number; reserved?: number; occurred?: string; refType?: string; refId?: string; remarks?: string; idem?: string | null; actor: string; allowNegative?: boolean }) {
  try {
    const r = await tx.query<{ post_inventory_txn: number }>(
      `select post_inventory_txn($1::uuid,$2::uuid,$3::txn_type,$4::int,$5::int,$6::timestamptz,$7,$8,$9,$10,$11::uuid,$12::boolean)`,
      [p.productId, p.warehouseId, p.type, p.qty, p.reserved ?? 0, p.occurred ?? new Date().toISOString(), p.refType ?? null, p.refId ?? null, p.remarks ?? null, p.idem ?? null, p.actor, p.allowNegative ?? false]);
    return r[0].post_inventory_txn;
  } catch (e: any) {
    if (/Insufficient stock|Cannot release/.test(e?.message ?? '')) throw new Error(e.message.replace(/^.*?(Insufficient|Cannot)/, '$1'));
    throw e;
  }
}

export async function recordInward(tx: Tx, actor: string, i: { date: string; productId: string; qty: number; amount?: number | null; source?: string; remarks?: string; idem: string }) {
  if (!(i.qty > 0)) throw new Error('Inward quantity must be positive');
  const wh = await factoryId(tx);
  const ex = await tx.query(`select 1 from inward_records where import_key = $1`, [i.idem]);
  if (ex.length) return { duplicate: true };
  const [rec] = await tx.query<{ id: string }>(`insert into inward_records (inward_date, product_id, warehouse_id, qty, amount, source, remarks, import_key, created_by)
    values ($1::date,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9::uuid) returning id`, [i.date, i.productId, wh, i.qty, i.amount ?? null, i.source ?? null, i.remarks ?? null, i.idem, actor]);
  const txn = await postTxn(tx, { productId: i.productId, warehouseId: wh, type: 'inward', qty: i.qty, occurred: i.date + 'T00:00:00Z', refType: 'inward_record', refId: rec.id, remarks: i.remarks ?? 'Inward', idem: 'inward:' + i.idem, actor });
  await tx.query(`update inward_records set txn_id = $2 where id = $1::uuid`, [rec.id, txn]);
  return { duplicate: false, id: rec.id };
}

export async function manualAdjustment(tx: Tx, actor: string, a: { productId: string; delta: number; reason: string; idem: string }) {
  if (!a.delta) throw new Error('Adjustment cannot be zero');
  if (!a.reason.trim()) throw new Error('A reason is required for a manual stock adjustment');
  const wh = await factoryId(tx);
  return postTxn(tx, { productId: a.productId, warehouseId: wh, type: 'adjustment', qty: a.delta, refType: 'manual', remarks: a.reason.trim(), idem: 'adj:' + a.idem, actor });
}

export async function reserve(tx: Tx, actor: string, r: { productId: string; qty: number; reason: string; idem: string }) {
  const wh = await factoryId(tx);
  return postTxn(tx, { productId: r.productId, warehouseId: wh, type: r.qty > 0 ? 'reserve' : 'unreserve', qty: 0, reserved: r.qty, refType: 'manual', remarks: r.reason, idem: 'rsv:' + r.idem, actor });
}

/** Stock reconciliation: ledger sum vs stored balance, per product/warehouse. Should always return no rows. */
export async function reconcile(tx: Tx) {
  return tx.query<{ product_id: string; sku: string; warehouse: string; balance: number; ledger: number }>(`
    select b.product_id, p.sku, w.code as warehouse, b.qty_on_hand as balance,
           coalesce((select sum(qty_delta) from inventory_transactions t where t.product_id=b.product_id and t.warehouse_id=b.warehouse_id),0)::int as ledger
      from inventory_balances b join products p on p.id=b.product_id join warehouses w on w.id=b.warehouse_id
     where b.qty_on_hand <> coalesce((select sum(qty_delta) from inventory_transactions t where t.product_id=b.product_id and t.warehouse_id=b.warehouse_id),0)`);
}
export { FACTORY_CODE };
