'use server';
import { revalidatePath } from 'next/cache';
import { getDb, readTx } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { readDate } from '@/lib/dates';
import { removeDimension, saveDimension, skuCodes } from '@/lib/services/blinkit-dims';
import { addBlinkitWarehouses, addStoLine, createSto, deleteStoLine, returnBlinkitLine, returnBlinkitSto, editBlinkitLine, setBlinkitLineStatus, type BlinkitLineEdit } from '@/lib/services/blinkit';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A whole-number field from a form: empty / missing → null (not sent), anything else must be a number. */
const whole = (v: unknown, label: string): number | null => {
  if (v == null || v === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) throw new Error(`${label} must be a number`);
  return n;
};

export async function blinkitLineAction(itemId: string, to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null; date?: string | null } = {}) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    const qty = whole(o.qty, 'Quantity');
    const on = readDate(o.date, 'Date') ?? null;
    await getDb().tx(u.id, tx => setBlinkitLineStatus(tx, u.id, itemId, to, { qty, reason: o.reason?.slice(0, 300) ?? null, date: on }));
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
