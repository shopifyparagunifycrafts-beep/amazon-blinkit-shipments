import type { Tx } from '../db/types';
import { checkDimensions } from '../engine/dimensions';
import { cleanText, normId, normSku } from '../engine/normalize';
import { audit } from './audit';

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

// ---------------------------------------------------------------- import from the workbook's ItemDataBase sheet

export interface ImportOpts {
  /** fill: only empty fields are filled, nothing existing is changed.  overwrite: the workbook's values replace the ones in the app. */
  mode: 'fill' | 'overwrite';
  /** also take pieces per carton from the sheet (it is the SKU Master box quantity, shared with Amazon) */
  boxQty: boolean;
  /** create the SKUs that are on the sheet but not in the app yet */
  create: boolean;
}
export interface ImportItem {
  sku: string; action: 'create' | 'fill' | 'update' | 'same' | 'differs' | 'skip'; apply: boolean; changes: string[];
  sheet: { l: number | null; b: number | null; h: number | null; w: number | null; boxQty: number | null };
  app: { l: number | null; b: number | null; h: number | null; w: number | null; boxQty: number } | null;
  /** what the SKU will have after the import */
  next: { l: number | null; b: number | null; h: number | null; w: number | null; boxQty: number };
  id: string | null; display: string;
}
const same = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-6);

/** Works out, for every SKU on the sheet, what the import would do. Nothing is written. */
export async function planDimensionImport(tx: Tx, sheet: { sku: string; display: string; l: number | null; b: number | null; h: number | null; w: number | null; boxQty: number | null }[], o: ImportOpts) {
  const found = await tx.query<any>(`select id, sku, box_qty, box_l::float l, box_b::float b, box_h::float h, box_weight::float w from products where sku = any($1::text[])`, [sheet.map(s => s.sku)]);
  const bySku = new Map(found.map((p: any) => [p.sku, p]));
  const items: ImportItem[] = sheet.map(s => {
    const sh = { l: s.l, b: s.b, h: s.h, w: s.w, boxQty: s.boxQty };
    const p: any = bySku.get(s.sku);
    if (!p) {
      const next = { l: s.l, b: s.b, h: s.h, w: s.w, boxQty: s.boxQty ?? 1 };
      return { sku: s.sku, display: s.display, id: null, sheet: sh, app: null, next, action: o.create ? 'create' : 'skip', apply: o.create, changes: o.create ? ['new SKU'] : ['not in the app'] };
    }
    const app = { l: p.l as number | null, b: p.b as number | null, h: p.h as number | null, w: p.w as number | null, boxQty: p.box_qty as number };
    const pick = (a: number | null, b: number | null) => (o.mode === 'overwrite' ? (b ?? a) : (a ?? b));
    const sizeOk = s.l !== null && s.b !== null && s.h !== null;
    const next = {
      l: sizeOk ? pick(app.l, s.l) : app.l, b: sizeOk ? pick(app.b, s.b) : app.b, h: sizeOk ? pick(app.h, s.h) : app.h, w: pick(app.w, s.w),
      boxQty: s.boxQty && (o.mode === 'overwrite' ? o.boxQty : app.boxQty <= 1 && s.boxQty > 1) ? s.boxQty : app.boxQty,
    };
    const labels: [string, number | null, number | null][] = [['L', app.l, next.l], ['B', app.b, next.b], ['H', app.h, next.h], ['weight', app.w, next.w], ['pcs/carton', app.boxQty, next.boxQty]];
    const changes = labels.filter(([, a, b]) => !same(a, b)).map(([n, a, b]) => `${n} ${a ?? '—'} → ${b}`);
    // would the sheet differ from the app in a way this mode leaves alone?
    const leftAlone = !changes.length && [[app.l, s.l], [app.b, s.b], [app.h, s.h], [app.w, s.w]].some(([a, b]) => b !== null && a !== null && !same(a, b));
    const overwrites = labels.some(([, a, b]) => a !== null && !same(a, b) && !(a === 1 && b !== null));
    return { sku: s.sku, display: s.display, id: p.id as string, sheet: sh, app, next, action: changes.length ? (overwrites ? 'update' : 'fill') : leftAlone ? 'differs' : 'same', apply: changes.length > 0, changes } as ImportItem;
  });
  const count = (a: ImportItem['action']) => items.filter(i => i.action === a).length;
  return { items, counts: { create: count('create'), fill: count('fill'), update: count('update'), same: count('same'), differs: count('differs'), skip: count('skip') } };
}

/** Applies a plan: updates the changed SKUs in one statement and creates the new ones. The row trigger on products logs every before / after. */
export async function commitDimensionImport(tx: Tx, actor: string, items: ImportItem[], meta: { fileName: string; sha256: string; opts: ImportOpts }) {
  const upd = items.filter(i => i.apply && i.id).map(i => ({ id: i.id, l: i.next.l, b: i.next.b, h: i.next.h, w: i.next.w, q: i.next.boxQty }));
  for (let k = 0; k < upd.length; k += 500)
    await tx.query(`update products p set box_l = x.l, box_b = x.b, box_h = x.h, box_weight = x.w, box_qty = x.q from jsonb_to_recordset($1::jsonb) as x(id uuid, l numeric, b numeric, h numeric, w numeric, q int) where p.id = x.id`, [JSON.stringify(upd.slice(k, k + 500))]);
  let created = 0;
  for (const i of items.filter(i => i.apply && !i.id)) {
    const r = await tx.query(`insert into products (sku, display_sku, box_qty, box_l, box_b, box_h, box_weight, sold_on_blinkit) values ($1,$2,$3,$4,$5,$6,$7,true) on conflict (sku) do nothing returning 1`, [i.sku, i.sku, i.next.boxQty, i.next.l, i.next.b, i.next.h, i.next.w]);
    created += r.length;
  }
  const result = { updated: upd.length, created };
  await audit(tx, actor, 'import', 'blinkit_dimensions', null, null, { file: meta.fileName, sha256: meta.sha256, ...meta.opts, ...result });
  return result;
}

/** Removes the carton size and weight of a SKU (the SKU itself, its STOs and its pieces-per-carton stay). */
export async function removeDimension(tx: Tx, productId: string): Promise<string> {
  const r = await tx.query<{ display_sku: string }>(`update products set box_l = null, box_b = null, box_h = null, box_weight = null where id = $1::uuid returning display_sku`, [productId]);
  if (!r.length) throw new Error('SKU not found');
  return r[0].display_sku;
}
