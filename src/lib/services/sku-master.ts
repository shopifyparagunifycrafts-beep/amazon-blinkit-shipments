import { z } from 'zod';
import type * as XLSX from 'xlsx';
import { bulk, type Tx } from '../db/types';
import { cleanText, normId, normSku, toNum } from '../engine/normalize';
import { blank, mapByHeader, rowHash, sheetRows, toRaw, type Issue, type RawRecord, type Row } from '../import/common';
import { factoryId, postTxn } from './inventory';

// ---------------------------------------------------------------- validation
const optNum = (max: number, int = false) => z.preprocess(v => (v === '' || v === undefined ? null : v), (int ? z.coerce.number().int() : z.coerce.number()).min(0).max(max).nullable());
export const productPatch = z.object({
  name: z.string().trim().max(300).nullable(), category: z.string().trim().max(100).nullable(), hsn_code: z.string().trim().max(20).nullable(),
  gst_percent: optNum(100), box_qty: z.coerce.number().int().min(1).max(100000), moq: optNum(10_000_000, true), safety_stock_qty: optNum(10_000_000, true), min_stock_level: optNum(10_000_000, true),
  mfg_lead_time_days: optNum(730, true), supplier_lead_time_days: optNum(730, true), unit_cost: optNum(10_000_000), landing_rate: optNum(10_000_000), mrp: optNum(10_000_000), amazon_price: optNum(10_000_000), declared_value: optNum(10_000_000),
  box_l: optNum(1000), box_b: optNum(1000), box_h: optNum(1000), box_weight: optNum(10_000),
  sourcing: z.enum(['manufacture', 'purchase', 'both']), sold_on_amazon: z.boolean(), sold_on_blinkit: z.boolean(), active: z.boolean(),
}).partial();
export type ProductPatch = z.infer<typeof productPatch>;
const COLS = Object.keys(productPatch.shape);

export async function updateProduct(tx: Tx, id: string, input: unknown) {
  const patch = productPatch.parse(input);
  const keys = Object.keys(patch).filter(k => COLS.includes(k));
  if (!keys.length) return;
  const vals = keys.map(k => { const v = (patch as any)[k]; return typeof v === 'string' && v === '' ? null : v; });
  const r = await tx.query(`update products set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1::uuid returning 1`, [id, ...vals]);
  if (!r.length) throw new Error('SKU not found');
}

export async function createProduct(tx: Tx, input: Record<string, unknown>) {
  const sku = normSku((input as any)?.sku);
  if (!sku) throw new Error('SKU is required');
  if (sku.length > 80) throw new Error('SKU is too long');
  const patch = productPatch.parse({ ...(input as object), sku: undefined });
  const dup = await tx.query(`select 1 from products where sku = $1`, [sku]);
  if (dup.length) throw new Error(`SKU ${sku} already exists`);
  const keys = Object.keys(patch).filter(k => COLS.includes(k));
  const [p] = await tx.query<{ id: string }>(`insert into products (sku, display_sku${keys.map(k => ', ' + k).join('')}) values ($1, $2${keys.map((_, i) => `, $${i + 3}`).join('')}) returning id`,
    [sku, cleanText((input as any).sku) ?? sku, ...keys.map(k => (patch as any)[k])]);
  return p.id;
}

export async function addIdentifier(tx: Tx, productId: string, kind: 'upc' | 'asin' | 'item_code' | 'alias', rawValue: string) {
  const value = normId(rawValue); if (!value) throw new Error('Enter a value');
  if (value.length > 60) throw new Error('Value is too long');
  const own = await tx.query<{ sku: string; product_id: string }>(`select p.sku, i.product_id from sku_identifiers i join products p on p.id = i.product_id where i.kind = $1::identifier_kind and i.value = $2`, [kind, value]);
  if (own.length) throw new Error(own[0].product_id === productId ? 'This identifier is already on this SKU' : `${value} is already linked to ${own[0].sku}`);
  await tx.query(`insert into sku_identifiers (product_id, kind, value, channel) values ($1::uuid,$2::identifier_kind,$3,'manual')`, [productId, kind, value]);
}
export async function removeIdentifier(tx: Tx, productId: string, identifierId: string) {
  await tx.query(`delete from sku_identifiers where id = $1::uuid and product_id = $2::uuid`, [identifierId, productId]);
}

// ---------------------------------------------------------------- queries
export interface SkuRow {
  id: string; sku: string; name: string | null; upc: string; asin: string; itemCode: string; hsn: string | null; gst: number | null; boxQty: number; moq: number | null; sourcing: string;
  mfgLead: number | null; supLead: number | null; safety: number | null; minStock: number | null; unitCost: number | null; landing: number | null; mrp: number | null;
  amazon: boolean; blinkit: boolean; restricted: boolean; active: boolean; fg: number; reserved: number;
}
export async function listProducts(tx: Tx): Promise<SkuRow[]> {
  const rows = await tx.query<any>(`
    select p.id, p.display_sku sku, p.name, coalesce(string_agg(i.value, ', ') filter (where i.kind='upc'),'') upc, coalesce(string_agg(i.value, ', ') filter (where i.kind='asin'),'') asin,
           coalesce(string_agg(i.value, ', ') filter (where i.kind='item_code'),'') item_code, p.hsn_code, p.gst_percent::float gst, p.box_qty, p.moq, p.sourcing::text, p.mfg_lead_time_days, p.supplier_lead_time_days,
           p.safety_stock_qty, p.min_stock_level, p.unit_cost::float unit_cost, p.landing_rate::float landing, p.mrp::float mrp, p.sold_on_amazon, p.sold_on_blinkit, p.active,
           coalesce(r.restricted,false) restricted, coalesce(b.qty_on_hand,0) fg, coalesce(b.qty_reserved,0) reserved
      from products p left join sku_identifiers i on i.product_id = p.id left join amazon_restrictions r on r.product_id = p.id
      left join (select b.product_id, sum(b.qty_on_hand)::int qty_on_hand, sum(b.qty_reserved)::int qty_reserved from inventory_balances b join warehouses w on w.id=b.warehouse_id and w.kind='factory' group by 1) b on b.product_id = p.id
     group by p.id, r.restricted, b.qty_on_hand, b.qty_reserved order by p.sku`);
  return rows.map((r: any) => ({ id: r.id, sku: r.sku, name: r.name, upc: r.upc, asin: r.asin, itemCode: r.item_code, hsn: r.hsn_code, gst: r.gst, boxQty: r.box_qty, moq: r.moq, sourcing: r.sourcing, mfgLead: r.mfg_lead_time_days, supLead: r.supplier_lead_time_days,
    safety: r.safety_stock_qty, minStock: r.min_stock_level, unitCost: r.unit_cost, landing: r.landing, mrp: r.mrp, amazon: r.sold_on_amazon, blinkit: r.sold_on_blinkit, restricted: r.restricted, active: r.active, fg: r.fg, reserved: r.reserved }));
}

export async function productDetail(tx: Tx, id: string) {
  const [p] = await tx.query<any>(`select * from products where id = $1::uuid`, [id]);
  if (!p) return null;
  const identifiers = await tx.query<{ id: string; kind: string; value: string; channel: string | null }>(`select id, kind::text, value, channel from sku_identifiers where product_id = $1::uuid order by kind, value`, [id]);
  const [stock] = await tx.query<any>(`select coalesce(sum(b.qty_on_hand),0)::int on_hand, coalesce(sum(b.qty_reserved),0)::int reserved, bool_or(true) recorded from inventory_balances b join warehouses w on w.id=b.warehouse_id and w.kind='factory' where b.product_id = $1::uuid`, [id]);
  const moves = await tx.query<any>(`select t.id, t.occurred_at::text at, t.txn_type::text type, t.qty_delta, t.reserved_delta, t.remarks, u.full_name by from inventory_transactions t left join profiles u on u.id = t.created_by where t.product_id = $1::uuid order by t.id desc limit 25`, [id]);
  const az = await tx.query<any>(`select status::text, count(*)::int n, sum(qty)::int qty from amazon_shipment_items where product_id = $1::uuid group by 1 order by 1`, [id]);
  const bl = await tx.query<any>(`select status::text, count(*)::int n, sum(qty_required)::int qty from blinkit_sto_items where product_id = $1::uuid group by 1 order by 1`, [id]);
  const [restr] = await tx.query<any>(`select restricted, reason from amazon_restrictions where product_id = $1::uuid`, [id]);
  const audit = await tx.query<any>(`select a.at::text at, a.action, a.before, a.after, coalesce(u.full_name, a.actor_email, 'system') who from audit_logs a left join profiles u on u.id = a.actor where a.entity = 'products' and a.entity_id = $1 order by a.id desc limit 15`, [id]);
  return { p, identifiers, stock: { onHand: stock?.on_hand ?? 0, reserved: stock?.reserved ?? 0, recorded: !!stock?.recorded }, moves, az, bl, restricted: restr?.restricted ? { reason: restr.reason as string | null } : null, audit };
}

// ---------------------------------------------------------------- Excel import
export const SKU_TEMPLATE_HEADERS = ['SKU', 'Name', 'UPC', 'ASIN', 'Item Code', 'HSN', 'GST %', 'Box Qty', 'MOQ', 'Sourcing', 'Mfg Lead Time (days)', 'Supplier Lead Time (days)', 'Safety Stock', 'Min Stock', 'Landing Rate', 'Active', 'FG Stock (set to)'] as const;
const WANT: Record<string, { names: string[]; fallback: number }> = {
  sku: { names: ['sku', 'seller sku', 'item sku', 'sku code'], fallback: -1 }, name: { names: ['name', 'product name', 'description', 'item name'], fallback: -1 }, upc: { names: ['upc', 'ean', 'barcode'], fallback: -1 }, asin: { names: ['asin'], fallback: -1 },
  itemCode: { names: ['item code', 'itemcode', 'item_code', 'blinkit item code'], fallback: -1 }, hsn: { names: ['hsn', 'hsn code'], fallback: -1 }, gst: { names: ['gst %', 'gst', 'gst percent', 'gst%'], fallback: -1 },
  box: { names: ['box qty', 'box quantity', 'carton qty', 'pcs per box', 'box'], fallback: -1 }, moq: { names: ['moq'], fallback: -1 }, sourcing: { names: ['sourcing', 'source', 'sourcing type'], fallback: -1 },
  mfgLead: { names: ['mfg lead time (days)', 'mfg lead time', 'manufacturing lead time', 'mfg lead time days'], fallback: -1 }, supLead: { names: ['supplier lead time (days)', 'supplier lead time', 'supplier lead time days'], fallback: -1 },
  safety: { names: ['safety stock', 'safety stock qty'], fallback: -1 }, minStock: { names: ['min stock', 'min stock level', 'minimum stock'], fallback: -1 }, unitCost: { names: ['unit cost', 'cost', 'cost price'], fallback: -1 },
  landing: { names: ['landing rate', 'landing price'], fallback: -1 }, mrp: { names: ['mrp'], fallback: -1 }, active: { names: ['active', 'status'], fallback: -1 },
  fg: { names: ['fg stock (set to)', 'fg stock', 'opening stock', 'finished goods stock'], fallback: -1 },
};

export interface SkuDraft { row: number; sku: string; display: string; fields: Record<string, unknown>; ids: { kind: 'upc' | 'asin' | 'item_code'; value: string }[]; fg: number | null; hash: string; raw: Row }
export function parseSkuSheet(wb: XLSX.WorkBook) {
  const issues: Issue[] = []; const raw: RawRecord[] = [];
  const sheetName = wb.SheetNames.find(n => /sku/i.test(n)) ?? wb.SheetNames[0];
  const rows = sheetRows(wb, sheetName) ?? [];
  const hi = rows.findIndex(r => r.some(c => typeof c === 'string' && /^\s*(sku|seller sku|item sku|sku code)\s*$/i.test(c)));
  if (hi < 0) { issues.push({ severity: 'error', code: 'missing_header', sheet: sheetName, message: 'No header row with a "SKU" column was found' }); return { drafts: [] as SkuDraft[], issues, raw, sheet: sheetName }; }
  const m = mapByHeader(rows[hi], WANT);
  const drafts: SkuDraft[] = []; const seen = new Set<string>();
  const num = (r: Row, k: string, row: number, o: { int?: boolean; min?: number; max?: number } = {}) => {
    const c = r[m[k]]; if (m[k] < 0 || c === null || c === undefined || c === '') return undefined;
    const n = toNum(c);
    if (n === null || (o.int && !Number.isInteger(n)) || n < (o.min ?? 0) || n > (o.max ?? 1e9)) { issues.push({ severity: 'error', code: 'invalid_number', sheet: sheetName, row, message: `${WANT[k].names[0]}: "${String(c)}" is not a valid ${o.int ? 'whole ' : ''}number` }); return null; }
    return n;
  };
  rows.forEach((r, i) => {
    if (i <= hi || blank(r)) return;
    const row = i + 1; const sku = normSku(r[m.sku]);
    const keep = (outcome: string, message?: string) => raw.push({ sheet: sheetName, rowNo: row, hash: rowHash(sheetName, r), raw: toRaw(r), outcome, message });
    if (!sku) { issues.push({ severity: 'warning', code: 'missing_sku', sheet: sheetName, row, message: 'Row has no SKU — skipped' }); keep('error', 'missing SKU'); return; }
    if (seen.has(sku)) { issues.push({ severity: 'warning', code: 'duplicate_sku', sheet: sheetName, row, message: `${sku} appears more than once — the first row is used, this one is ignored` }); keep('duplicate', 'duplicate SKU in file'); return; }
    seen.add(sku);
    const f: Record<string, unknown> = {}; let bad = false;
    const put = (k: string, v: unknown) => { if (v === null) bad = true; else if (v !== undefined) f[k] = v; };
    const txt = (k: string, max: number) => { const v = m[k] >= 0 ? cleanText(r[m[k]]) : null; if (v) f[k === 'hsn' ? 'hsn_code' : k] = v.slice(0, max); };
    txt('name', 300); txt('hsn', 20);
    put('gst_percent', num(r, 'gst', row, { max: 100 })); put('box_qty', num(r, 'box', row, { int: true, min: 1, max: 100000 })); put('moq', num(r, 'moq', row, { int: true }));
    put('mfg_lead_time_days', num(r, 'mfgLead', row, { int: true, max: 730 })); put('supplier_lead_time_days', num(r, 'supLead', row, { int: true, max: 730 }));
    put('safety_stock_qty', num(r, 'safety', row, { int: true })); put('min_stock_level', num(r, 'minStock', row, { int: true }));
    put('unit_cost', num(r, 'unitCost', row)); put('landing_rate', num(r, 'landing', row)); put('mrp', num(r, 'mrp', row));
    const sv = m.sourcing >= 0 ? cleanText(r[m.sourcing])?.toLowerCase() : null;
    if (sv) { if (['manufacture', 'purchase', 'both'].includes(sv)) f.sourcing = sv; else { bad = true; issues.push({ severity: 'error', code: 'invalid_value', sheet: sheetName, row, message: `Sourcing "${sv}" must be manufacture, purchase or both` }); } }
    const av = m.active >= 0 ? cleanText(r[m.active])?.toLowerCase() : null;
    if (av) { if (['y', 'yes', 'true', '1', 'active'].includes(av)) f.active = true; else if (['n', 'no', 'false', '0', 'inactive'].includes(av)) f.active = false; else { bad = true; issues.push({ severity: 'error', code: 'invalid_value', sheet: sheetName, row, message: `Active "${av}" must be Y or N` }); } }
    const fg = num(r, 'fg', row, { int: true, max: 10_000_000 }); if (fg === null) bad = true;
    if (bad) { keep('error', 'invalid value'); return; }
    const ids: SkuDraft['ids'] = [];
    for (const [k, kind] of [['upc', 'upc'], ['asin', 'asin'], ['itemCode', 'item_code']] as const) { const v = m[k] >= 0 ? normId(r[m[k]]) : null; if (v) ids.push({ kind, value: v }); }
    drafts.push({ row, sku, display: (m.sku >= 0 ? cleanText(r[m.sku]) : null) ?? sku, fields: f, ids, fg: fg === undefined ? null : fg, hash: rowHash(sheetName, r), raw: r });
  });
  return { drafts, issues, raw, sheet: sheetName };
}

export interface SkuPlanRow { row: number; sku: string; action: 'create' | 'update' | 'unchanged'; changes: string[]; conflicts: string[]; fgCurrent: number | null; fgSet: number | null }
const LABEL: Record<string, string> = { name: 'name', hsn_code: 'HSN', gst_percent: 'GST %', box_qty: 'box qty', moq: 'MOQ', mfg_lead_time_days: 'mfg lead time', supplier_lead_time_days: 'supplier lead time', safety_stock_qty: 'safety stock', min_stock_level: 'min stock', unit_cost: 'unit cost', landing_rate: 'landing rate', mrp: 'MRP', sourcing: 'sourcing', active: 'active' };

/** Compares the file with the database. Blank cells never clear existing values. An identifier already owned by another SKU is reported and NOT applied. */
export async function planSkuImport(tx: Tx, drafts: SkuDraft[]) {
  const existing = new Map((await tx.query<any>(`select * from products where sku = any($1::text[])`, [drafts.map(d => d.sku)])).map(p => [p.sku, p]));
  const idOwners = new Map<string, string>();
  const fileOwner = new Map<string, string>();
  const allIds = drafts.flatMap(d => d.ids.map(i => i.kind + '|' + i.value));
  if (allIds.length) for (const r of await tx.query<{ k: string; sku: string }>(`select i.kind::text || '|' || i.value k, p.sku from sku_identifiers i join products p on p.id = i.product_id where (i.kind::text || '|' || i.value) = any($1::text[])`, [allIds])) idOwners.set(r.k, r.sku);
  const fgNow = new Map((await tx.query<{ sku: string; qty: number }>(`select p.sku, coalesce(sum(b.qty_on_hand),0)::int qty from products p left join inventory_balances b on b.product_id=p.id left join warehouses w on w.id=b.warehouse_id and w.kind='factory' where p.sku = any($1::text[]) group by 1`, [drafts.map(d => d.sku)])).map(r => [r.sku, r.qty]));
  const plan: SkuPlanRow[] = [];
  const apply: { draft: SkuDraft; existing: any | null; fields: Record<string, unknown>; ids: SkuDraft['ids'] }[] = [];
  for (const d of drafts) {
    const ex = existing.get(d.sku) ?? null; const conflicts: string[] = []; const ids: SkuDraft['ids'] = [];
    for (const i of d.ids) {
      const k = i.kind + '|' + i.value; const owner = idOwners.get(k) ?? fileOwner.get(k);
      if (owner && owner !== d.sku) conflicts.push(`${i.kind.toUpperCase()} ${i.value} already belongs to ${owner} — not applied`);
      else { if (!owner) fileOwner.set(k, d.sku); if (!idOwners.has(k)) ids.push(i); }
    }
    const changes: string[] = []; const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d.fields)) { const cur = ex?.[k]; const same = cur != null && (typeof v === 'number' ? Number(cur) === v : cur === v); if (!ex || !same) { fields[k] = v; changes.push(LABEL[k] ?? k); } }
    if (ids.length) changes.push(...ids.map(i => i.kind.toUpperCase() + ' ' + i.value));
    const cur = fgNow.get(d.sku) ?? 0; const fgSet = d.fg != null && (!ex || d.fg !== cur) ? d.fg : null;
    if (fgSet != null) changes.push(`FG stock ${cur} → ${fgSet}`);
    plan.push({ row: d.row, sku: d.sku, action: !ex ? 'create' : changes.length ? 'update' : 'unchanged', changes, conflicts, fgCurrent: d.fg != null ? cur : null, fgSet });
    apply.push({ draft: d, existing: ex, fields, ids });
  }
  return { plan, apply };
}

export async function commitSkuImport(tx: Tx, actor: string, meta: { fileName: string; sha256: string }, parsed: ReturnType<typeof parseSkuSheet>, planned: Awaited<ReturnType<typeof planSkuImport>>) {
  const [batch] = await tx.query<{ id: string }>(`insert into import_batches (kind, source_file, file_sha256, status, summary, created_by, confirmed_at) values ('sku_master',$1,$2,'confirmed','{}'::jsonb,$3::uuid, now()) returning id`, [meta.fileName, meta.sha256, actor]);
  const wh = await factoryId(tx);
  const s = { created: 0, updated: 0, unchanged: 0, identifiers_added: 0, identifier_conflicts: 0, stock_set: 0, rows_with_conflicts: 0 };
  const outcome = new Map<number, string>();
  for (const a of planned.apply) {
    const p = planned.plan.find(x => x.sku === a.draft.sku)!;
    let id: string;
    if (!a.existing) {
      const keys = Object.keys(a.fields);
      const [r] = await tx.query<{ id: string }>(`insert into products (sku, display_sku${keys.map(k => ', ' + k).join('')}) values ($1,$2${keys.map((_, i) => `, $${i + 3}`).join('')}) returning id`, [a.draft.sku, a.draft.display, ...keys.map(k => a.fields[k])]);
      id = r.id; s.created++; outcome.set(a.draft.row, 'inserted');
    } else {
      id = a.existing.id;
      const keys = Object.keys(a.fields);
      if (keys.length) await tx.query(`update products set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1::uuid`, [id, ...keys.map(k => a.fields[k])]);
      if (p.action === 'unchanged') { s.unchanged++; outcome.set(a.draft.row, 'unchanged'); } else { s.updated++; outcome.set(a.draft.row, 'updated'); }
    }
    for (const i of a.ids) { await tx.query(`insert into sku_identifiers (product_id, kind, value, channel) values ($1::uuid,$2::identifier_kind,$3,'sku master import') on conflict (kind, value) do nothing`, [id, i.kind, i.value]); s.identifiers_added++; }
    if (p.conflicts.length) { s.identifier_conflicts += p.conflicts.length; s.rows_with_conflicts++; outcome.set(a.draft.row, 'conflict'); }
    if (p.fgSet != null) {
      const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int n from inventory_transactions where product_id = $1::uuid and warehouse_id = $2::uuid`, [id, wh]);
      const delta = p.fgSet - (p.fgCurrent ?? 0);
      if (delta !== 0) { await postTxn(tx, { productId: id, warehouseId: wh, type: n === 0 ? 'opening_balance' : 'adjustment', qty: delta, refType: 'sku_import', refId: batch.id, remarks: `Factory stock set to ${p.fgSet} via SKU Master import`, idem: `skuimport:${meta.sha256}:${a.draft.sku}`, actor, allowNegative: false }); s.stock_set++; }
    }
  }
  const rawRows = [...parsed.raw, ...planned.apply.map(a => ({ sheet: parsed.sheet, rowNo: a.draft.row, hash: a.draft.hash, raw: toRaw(a.draft.raw), outcome: outcome.get(a.draft.row) ?? 'unchanged', message: planned.plan.find(x => x.sku === a.draft.sku)?.conflicts.join('; ') || undefined }))];
  await bulk(tx, `insert into import_rows_raw (batch_id, sheet, row_no, row_hash, raw, outcome, message)
    select '${batch.id}'::uuid, x.sheet, x."rowNo", x.hash, x.raw, x.outcome, x.message from jsonb_to_recordset($1::jsonb) as x(sheet text, "rowNo" int, hash text, raw jsonb, outcome text, message text)`, rawRows, 500);
  await tx.query(`update import_batches set summary = $2::jsonb where id = $1::uuid`, [batch.id, JSON.stringify({ result: s })]);
  return { batchId: batch.id, summary: s };
}
