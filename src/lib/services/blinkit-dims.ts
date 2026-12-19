import type { Tx } from '../db/types';
import { checkDimensions } from '../engine/dimensions';
import { cleanText, normId, normSku } from '../engine/normalize';

/**
 * Carton size and weight of every Blinkit SKU — the "ItemDataBase" of the Blinkit workbook, kept in the app so a size can be
 * added, corrected or removed without going through the Excel file. It is stored on the SKU (products.box_l / box_b / box_h /
 * box_weight, pieces per carton = box_qty), which is what the dispatch summary reads. Every change is written to the audit log by
 * the database's own row trigger on products.
 */
export interface DimRow { id: string; sku: string; name: string | null; boxQty: number; l: number | null; b: number | null; h: number | null; w: number | null; stoLines: number; blinkit: boolean; active: boolean }

/** Blinkit SKUs (sold on Blinkit, already sized, or on any STO). One query, no per-row lookups. */
export async function listDimensions(tx: Tx): Promise<DimRow[]> {
  const rows = await tx.query<any>(`
    select p.id, p.display_sku sku, p.name, p.box_qty, p.box_l::float l, p.box_b::float b, p.box_h::float h, p.box_weight::float w, coalesce(s.n, 0)::int sto_lines, p.sold_on_blinkit, p.active
      from products p left join (select product_id, count(*) n from blinkit_sto_items group by 1) s on s.product_id = p.id
     where p.sold_on_blinkit or s.n > 0 or p.box_l is not null or p.box_b is not null or p.box_h is not null or p.box_weight is not null
     order by p.display_sku`);
  return rows.map((r: any) => ({ id: r.id, sku: r.sku, name: r.name, boxQty: r.box_qty, l: r.l, b: r.b, h: r.h, w: r.w, stoLines: r.sto_lines, blinkit: r.sold_on_blinkit, active: r.active }));
}

/** SKU codes for the "add a size" box: just the code, newest-friendly, capped. Used on demand, never on page load. */
export async function skuCodes(tx: Tx, limit = 5000): Promise<string[]> {
  return (await tx.query<{ s: string }>(`select display_sku s from products order by 1 limit ${Math.min(Math.max(limit, 1), 20000)}`)).map(r => r.s);
}

export interface SaveDimension { sku: string; l: unknown; b: unknown; h: unknown; w: unknown; boxQty: unknown; /** create the SKU when it is not in the SKU Master yet */ create?: boolean; name?: string | null }

/** Adds or corrects the carton size of one SKU. A SKU that is not in the SKU Master is only created when `create` is set. */
export async function saveDimension(tx: Tx, actor: string, i: SaveDimension): Promise<{ id: string; sku: string; created: boolean }> {
  const sku = normSku(i.sku); if (!sku) throw new Error('Enter the SKU');
  if (sku.length > 80) throw new Error('The SKU is too long');
  const d = checkDimensions(i);
  let [p] = await tx.query<{ id: string; display_sku: string }>(`select id, display_sku from products where sku = $1`, [sku]);
  if (!p) { // the code may be a UPC / item code of an existing SKU
    const id = normId(i.sku);
    if (id) [p] = await tx.query<{ id: string; display_sku: string }>(`select p.id, p.display_sku from sku_identifiers x join products p on p.id = x.product_id where x.value = $1 limit 1`, [id]);
  }
  if (p) {
    await tx.query(`update products set box_l = $2, box_b = $3, box_h = $4, box_weight = $5, box_qty = $6 where id = $1::uuid`, [p.id, d.l, d.b, d.h, d.w, d.boxQty]);
    return { id: p.id, sku: p.display_sku, created: false };
  }
  if (!i.create) throw new Error(`${sku} is not in the SKU Master. Tick “Create this SKU” to add it as a new Blinkit SKU.`);
  const [n] = await tx.query<{ id: string }>(`insert into products (sku, display_sku, name, box_qty, box_l, box_b, box_h, box_weight, sold_on_blinkit) values ($1,$2,$3,$4,$5,$6,$7,$8,true) returning id`,
    [sku, sku, cleanText(i.name)?.slice(0, 300) ?? null, d.boxQty, d.l, d.b, d.h, d.w]);
  return { id: n.id, sku, created: true };
}

/** Removes the carton size and weight of a SKU (the SKU itself, its STOs and its pieces-per-carton stay). */
export async function removeDimension(tx: Tx, productId: string): Promise<string> {
  const r = await tx.query<{ display_sku: string }>(`update products set box_l = null, box_b = null, box_h = null, box_weight = null where id = $1::uuid returning display_sku`, [productId]);
  if (!r.length) throw new Error('SKU not found');
  return r[0].display_sku;
}
