'use server';
import { revalidatePath } from 'next/cache';
import { getDb, readTx } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { readDate } from '@/lib/dates';
import { godownOf, type Godown } from '@/lib/godowns';
import { readWorkbook, sha256 } from '@/lib/import/common';
import { parseDimensionSheet } from '@/lib/import/dimensions';
import { commitDimensionImport, planDimensionImport, removeDimension, saveDimension, skuCodes, type ImportItem } from '@/lib/services/blinkit-dims';
import { addBlinkitWarehouses, addStoLine, cancelSto, createSto, deleteSto, deleteStoLine, moveStoLines, stoDetail, returnBlinkitLine, returnBlinkitSto, editBlinkitLine, setBlinkitLineStatus, type BlinkitLineEdit } from '@/lib/services/blinkit';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A whole-number field from a form: empty / missing → null (not sent), anything else must be a number. */
const whole = (v: unknown, label: string): number | null => {
  if (v == null || v === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) throw new Error(`${label} must be a number`);
  return n;
};

export async function blinkitLineAction(itemId: string, to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null; date?: string | null; from?: Godown } = {}) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    const qty = whole(o.qty, 'Quantity');
    const on = readDate(o.date, 'Date') ?? null;
    await getDb().tx(u.id, tx => setBlinkitLineStatus(tx, u.id, itemId, to, { qty, reason: o.reason?.slice(0, 300) ?? null, date: on, from: godownOf(o.from) }));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
  });
}

/** Every field is optional; only the ones sent are changed. '' / null clears a clearable date (expected date, appointment expiry). */
interface EditInput {
  qty?: number | null; qtyDispatched?: number | null; qtyReceived?: number | null;
  createdDate?: string | null; expectedDate?: string | null; apptExpiry?: string | null;
  dispatchDate?: string | null; deliveredDate?: string | null; cancelledDate?: string | null;
}

export async function editBlinkitLineAction(itemId: string, o: EditInput) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    const e: BlinkitLineEdit = {
      qty: whole(o.qty, 'Quantity'), qtyDispatched: whole(o.qtyDispatched, 'Dispatched quantity'), qtyReceived: whole(o.qtyReceived, 'Received quantity'),
      createdDate: readDate(o.createdDate, 'STO date'), expectedDate: readDate(o.expectedDate, 'Expected date'), apptExpiry: readDate(o.apptExpiry, 'Appointment expiry'),
      dispatchDate: readDate(o.dispatchDate, 'Dispatch date'), deliveredDate: readDate(o.deliveredDate, 'Delivery date'), cancelledDate: readDate(o.cancelledDate, 'Cancellation date'),
    };
    await getDb().tx(u.id, tx => editBlinkitLine(tx, u.id, itemId, e));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
  });
}

/** One Blinkit warehouse name per line. Names that already exist are left alone. */
export async function addWarehousesAction(names: string[]) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!Array.isArray(names) || names.length > 50) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => addBlinkitWarehouses(tx, u.id, names.map(n => String(n ?? '').slice(0, 120))));
    for (const p of ['/blinkit', '/warehouse']) revalidatePath(p);
    return r;
  });
}

/** Carton size / weight of a SKU: add, correct (the same call) or remove. Needs write access to Blinkit — not to the whole SKU Master. */
export async function saveDimensionAction(input: { sku: string; l: unknown; b: unknown; h: unknown; w: unknown; boxQty: unknown; create?: boolean; name?: string | null }) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    const r = await getDb().tx(u.id, tx => saveDimension(tx, u.id, { ...input, sku: String(input.sku ?? '').slice(0, 80), create: input.create === true, name: input.name?.slice(0, 300) ?? null }));
    for (const p of ['/blinkit', '/sku-master', '/planner']) revalidatePath(p);
    return r;
  });
}
export async function removeDimensionAction(productId: string) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(productId)) throw new Error('Invalid request');
    const sku = await getDb().tx(u.id, tx => removeDimension(tx, productId));
    for (const p of ['/blinkit', '/sku-master']) revalidatePath(p);
    return { sku };
  });
}
// ---- carton sizes from the workbook (ItemDataBase sheet): preview first, then apply the very same file
async function readDimensionFile(fd: FormData) {
  const f = fd.get('file');
  if (!(f instanceof File) || f.size === 0) throw new Error('Choose the Blinkit Excel file first');
  if (f.size > 30 * 1024 * 1024) throw new Error('File is larger than 30 MB');
  if (!/\.(xlsx|xlsm|xls)$/i.test(f.name)) throw new Error('Choose the Blinkit workbook (.xlsx)');
  const buf = Buffer.from(await f.arrayBuffer());
  let wb; try { wb = readWorkbook(buf); } catch { throw new Error('That file could not be read'); }
  const parsed = parseDimensionSheet(wb);
  if (parsed.issues.some(i => i.code === 'missing_sheet')) throw new Error(parsed.issues[0].message);
  const mode = fd.get('mode') === 'overwrite' ? 'overwrite' as const : 'fill' as const;
  const opts = { mode, boxQty: fd.get('boxQty') === '1', create: fd.get('create') === '1' };
  return { parsed, opts, meta: { fileName: f.name.slice(0, 200), sha256: sha256(buf) } };
}
export type DimensionPreview = { fileName: string; sha256: string; items: ImportItem[]; counts: Record<string, number>; issues: { severity: string; message: string; row?: number }[]; sheetSkus: number };

export async function previewDimensionImportAction(fd: FormData) {
  return guarded<DimensionPreview>(async () => {
    await requireAccess('blinkit', 'write');
    const { parsed, opts, meta } = await readDimensionFile(fd);
    const plan = await getDb().tx(null, tx => planDimensionImport(tx, parsed.rows, opts));
    return { ...meta, items: plan.items.slice(0, 2000), counts: plan.counts, issues: parsed.issues.slice(0, 200).map(i => ({ severity: i.severity, message: i.message, row: i.row })), sheetSkus: parsed.rows.length };
  });
}
export async function commitDimensionImportAction(fd: FormData) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (fd.get('confirm') !== 'yes') throw new Error('Tick the confirmation box to apply the import');
    const { parsed, opts, meta } = await readDimensionFile(fd);
    if (fd.get('expectedSha') !== meta.sha256) throw new Error('The file differs from the one you previewed. Preview it again.');
    const r = await getDb().tx(u.id, async tx => commitDimensionImport(tx, u.id, (await planDimensionImport(tx, parsed.rows, opts)).items, { ...meta, opts }));
    for (const p of ['/blinkit', '/sku-master']) revalidatePath(p);
    return r;
  });
}

/** Send one line one step back: dispatched → planned ("Return to STO"), delivered / expired → dispatched ("Return to dispatch"). */
export async function returnLineAction(itemId: string, to: 'planned' | 'dispatched') {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(itemId) || (to !== 'planned' && to !== 'dispatched')) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => returnBlinkitLine(tx, u.id, itemId, to));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
    return r;
  });
}
/** The same for every line of one STO number. */
export async function returnStoAction(ro: string, to: 'planned' | 'dispatched') {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (to !== 'planned' && to !== 'dispatched') throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => returnBlinkitSto(tx, u.id, String(ro ?? '').slice(0, 60), to));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
    return r;
  });
}
/** Add one SKU (as a planned line) to an STO that already exists. */
export async function addStoLineAction(ro: string, sku: string, qty: number) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    const r = await getDb().tx(u.id, tx => addStoLine(tx, u.id, String(ro ?? '').slice(0, 60), String(sku ?? '').slice(0, 80), Number(qty)));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
    return r;
  });
}
/** Delete a line that has not been dispatched (a dispatched one is cancelled instead). */
export async function deleteStoLineAction(itemId: string) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => deleteStoLine(tx, u.id, itemId));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
    return r;
  });
}
/** SKU codes for the "New STO" box, fetched only when that box is opened (they used to be sent with every page view). */
export async function listSkusAction() {
  return guarded(async () => { await requireAccess('blinkit', 'write'); return skuCodes(readTx()); });
}

export async function createStoAction(input: { ro: string; warehouseId: string; createdDate: string; expectedDate?: string | null; apptExpiry?: string | null; priority?: string | null; items: { sku: string; qty: number }[] }) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!Array.isArray(input.items) || input.items.length > 500 || !uuid.test(String(input.warehouseId))) throw new Error('Invalid request');
    const created = readDate(input.createdDate, 'STO date'); if (!created) throw new Error('Enter the STO date');
    const expected = readDate(input.expectedDate, 'Expected date') ?? null;
    const expiry = readDate(input.apptExpiry, 'Appointment expiry') ?? null;
    const r = await getDb().tx(u.id, tx => createSto(tx, u.id, { ro: String(input.ro ?? '').slice(0, 60), warehouseId: input.warehouseId, createdDate: created, expectedDate: expected, apptExpiry: expiry, priority: input.priority?.slice(0, 40) ?? null,
      items: input.items.map(i => ({ sku: String(i.sku ?? '').slice(0, 80), qty: Number(i.qty) })) }));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
    return r;
  });
}

// ---- a whole STO: open it, dispatch / deliver its lines together, cancel or delete it
const roOf = (v: unknown) => { const s = String(v ?? '').trim(); if (!s || s.length > 80) throw new Error('Invalid STO number'); return s; };
const bump = () => { for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p); };

export async function stoDetailAction(ro: string) {
  return guarded(async () => { await requireAccess('blinkit', 'read'); return stoDetail(readTx(), roOf(ro)); });
}
export async function moveStoLinesAction(ro: string, to: 'dispatched' | 'delivered', items: { id: string; qty: number }[], date: string | null, from?: Godown) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (to !== 'dispatched' && to !== 'delivered') throw new Error('Invalid request');
    if (!Array.isArray(items)) throw new Error('Invalid request');
    const list = items.map(i => { if (!uuid.test(String(i?.id))) throw new Error('Invalid request'); const q = whole(i.qty, 'Quantity'); if (q === null || q < 0) throw new Error('Enter a quantity for every line'); return { id: String(i.id), qty: q }; });
    const r = await getDb().tx(u.id, tx => moveStoLines(tx, u.id, roOf(ro), to, list, readDate(date, 'Date') ?? null, undefined, godownOf(from)));
    bump(); return r;
  });
}
export async function cancelStoAction(ro: string, reason: string | null, date: string | null) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    const r = await getDb().tx(u.id, tx => cancelSto(tx, u.id, roOf(ro), reason?.slice(0, 300) || null, readDate(date, 'Date') ?? null));
    bump(); return r;
  });
}
export async function deleteStoAction(ro: string) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    const r = await getDb().tx(u.id, tx => deleteSto(tx, u.id, roOf(ro)));
    bump(); return r;
  });
}
