'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { readDate } from '@/lib/dates';
import { addBlinkitWarehouses, createSto, editBlinkitLine, setBlinkitLineStatus, type BlinkitLineEdit } from '@/lib/services/blinkit';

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
