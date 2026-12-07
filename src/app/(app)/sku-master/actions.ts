'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { readWorkbook, sha256 } from '@/lib/import/common';
import { addIdentifier, commitSkuImport, createProduct, parseSkuSheet, planSkuImport, removeIdentifier, updateProduct, type SkuPlanRow } from '@/lib/services/sku-master';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT = ['name', 'category', 'hsn_code'];
/** Form values arrive as strings; empty text means "no value". */
function clean(v: Record<string, unknown>) {
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v ?? {})) o[k] = typeof x === 'string' && x.trim() === '' && TEXT.includes(k) ? null : x;
  return o;
}
const refresh = () => { for (const p of ['/sku-master', '/planning', '/warehouse', '/amazon', '/blinkit', '/']) revalidatePath(p); };

export async function createSkuAction(values: Record<string, unknown>) {
  return guarded(async () => {
    const u = await requireAccess('sku_master', 'write');
    const id = await getDb().tx(u.id, tx => createProduct(tx, clean(values) as any));
    refresh(); return { id };
  });
}
export async function updateSkuAction(id: string, values: Record<string, unknown>) {
  return guarded(async () => {
    const u = await requireAccess('sku_master', 'write');
    if (!uuid.test(id)) throw new Error('Invalid request');
    await getDb().tx(u.id, tx => updateProduct(tx, id, clean(values)));
    refresh();
  });
}
export async function addIdentifierAction(productId: string, kind: 'upc' | 'asin' | 'item_code' | 'alias', value: string) {
  return guarded(async () => {
    const u = await requireAccess('sku_master', 'write');
    if (!uuid.test(productId) || !['upc', 'asin', 'item_code', 'alias'].includes(kind)) throw new Error('Invalid request');
    await getDb().tx(u.id, tx => addIdentifier(tx, productId, kind, value));
    refresh();
  });
}
export async function removeIdentifierAction(productId: string, identifierId: string) {
  return guarded(async () => {
    const u = await requireAccess('sku_master', 'write');
    if (!uuid.test(productId) || !uuid.test(identifierId)) throw new Error('Invalid request');
    await getDb().tx(u.id, tx => removeIdentifier(tx, productId, identifierId));
    refresh();
  });
}

async function readSheet(fd: FormData) {
  const f = fd.get('file');
  if (!(f instanceof File) || f.size === 0) throw new Error('Choose an Excel file first');
  if (f.size > 20 * 1024 * 1024) throw new Error('File is larger than 20 MB');
  if (!/\.(xlsx|xlsm|xls|csv)$/i.test(f.name)) throw new Error('Only Excel (.xlsx) or CSV files can be imported');
  const buf = Buffer.from(await f.arrayBuffer());
  let wb; try { wb = readWorkbook(buf); } catch { throw new Error('That file could not be read'); }
  const parsed = parseSkuSheet(wb);
  if (parsed.issues.some(i => i.code === 'missing_header')) throw new Error(parsed.issues[0].message + '. Download the template to see the expected columns.');
  return { parsed, meta: { fileName: f.name.slice(0, 200), sha256: sha256(buf) } };
}

export type SkuPreview = { fileName: string; sha256: string; rows: SkuPlanRow[]; issues: { severity: string; code: string; row?: number; message: string }[]; counts: { create: number; update: number; unchanged: number; conflicts: number; stock: number } };

export async function previewSkuImportAction(fd: FormData) {
  return guarded<SkuPreview>(async () => {
    await requireAccess('sku_master', 'write');
    const { parsed, meta } = await readSheet(fd);
    const planned = await getDb().tx(null, tx => planSkuImport(tx, parsed.drafts));
    const rows = planned.plan;
    return { ...meta, rows: rows.slice(0, 2000), issues: parsed.issues.slice(0, 300),
      counts: { create: rows.filter(r => r.action === 'create').length, update: rows.filter(r => r.action === 'update').length, unchanged: rows.filter(r => r.action === 'unchanged').length, conflicts: rows.filter(r => r.conflicts.length).length, stock: rows.filter(r => r.fgSet != null).length } };
  });
}

export async function commitSkuImportAction(fd: FormData) {
  return guarded(async () => {
    const u = await requireAccess('sku_master', 'write');
    if (fd.get('confirm') !== 'yes') throw new Error('Tick the confirmation box to import');
    const { parsed, meta } = await readSheet(fd);
    if (fd.get('expectedSha') !== meta.sha256) throw new Error('The file differs from the one you previewed. Preview it again.');
    const r = await getDb().tx(u.id, async tx => commitSkuImport(tx, u.id, meta, parsed, await planSkuImport(tx, parsed.drafts)));
    refresh(); revalidatePath('/import');
    return r;
  });
}
