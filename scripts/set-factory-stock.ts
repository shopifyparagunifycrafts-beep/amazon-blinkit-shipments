/**
 * Sets the FACTORY stock of every ACTIVE SKU to one number, through stock adjustments (so the movement ledger shows each change).
 *   npx tsx --env-file=.env.remote scripts/set-factory-stock.ts 100000 --dry-run     (only reports what would change)
 *   npx tsx --env-file=.env.remote scripts/set-factory-stock.ts 100000               (does it)
 * Safe to run twice: SKUs already at the number are skipped.
 */
import { getDb } from '../src/lib/db';
import { factoryId, postTxn } from '../src/lib/services/inventory';

const target = Number(process.argv[2]); const dry = process.argv.includes('--dry-run');
if (!Number.isInteger(target) || target < 0) { console.error('usage: tsx scripts/set-factory-stock.ts <quantity> [--dry-run]'); process.exit(1); }
const ACTOR = '00000000-0000-0000-0000-0000000000a0';   // the fixed "open access" user
(async () => {
  const db = getDb();
  const res = await db.tx(ACTOR, async tx => {
    const wh = await factoryId(tx);
    const rows = await tx.query<{ id: string; sku: string; qty: number }>(`select p.id, p.sku, coalesce(b.qty_on_hand,0)::int qty from products p left join inventory_balances b on b.product_id = p.id and b.warehouse_id = $1::uuid where p.active order by p.sku`, [wh]);
    const todo = rows.filter(r => r.qty !== target);
    if (!dry) for (const r of todo) await postTxn(tx, { productId: r.id, warehouseId: wh, type: 'adjustment', qty: target - r.qty, refType: 'manual', remarks: `Bulk set to ${target} (requested by owner)`, idem: `bulkset:${target}:${r.id}:${r.qty}`, actor: ACTOR, allowNegative: true });
    return { total: rows.length, change: todo.length, zero: rows.filter(r => r.qty === 0).length, sample: todo.slice(0, 3).map(r => `${r.sku}: ${r.qty} → ${target}`) };
  });
  console.log(`${dry ? '[dry run] ' : ''}Active SKUs: ${res.total} · to change: ${res.change} · currently 0: ${res.zero}`); console.log(res.sample.join('\n'));
})().then(() => process.exit(0)).catch(e => { console.error('FAILED:', (e.message ?? String(e)).replace(/postgres(ql)?:\/\/\S+/g, 'postgres://[hidden]')); process.exit(1); });
