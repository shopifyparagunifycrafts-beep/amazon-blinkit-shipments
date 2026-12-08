'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { createSto, editBlinkitLine, setBlinkitLineStatus } from '@/lib/services/blinkit';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const date = (v?: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export async function blinkitLineAction(itemId: string, to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null; date?: string | null } = {}) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    const qty = o.qty == null ? null : Math.round(Number(o.qty));
    if (qty != null && !Number.isFinite(qty)) throw new Error('Quantity must be a number');
    await getDb().tx(u.id, tx => setBlinkitLineStatus(tx, u.id, itemId, to, { qty, reason: o.reason?.slice(0, 300) ?? null, date: date(o.date) }));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
  });
}

export async function editBlinkitLineAction(itemId: string, o: { qty?: number | null; expectedDate?: string | null }) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    const qty = o.qty == null || (o.qty as unknown) === '' ? null : Math.round(Number(o.qty));
    if (qty != null && !Number.isFinite(qty)) throw new Error('Quantity must be a number');
    const exp = o.expectedDate === undefined ? undefined : o.expectedDate === null || o.expectedDate === '' ? null : date(o.expectedDate);
    if (o.expectedDate && !exp) throw new Error('Enter a valid date');
    await getDb().tx(u.id, tx => editBlinkitLine(tx, u.id, itemId, { qty, expectedDate: exp }));
    for (const p of ['/blinkit', '/', '/planning']) revalidatePath(p);
  });
}

export async function createStoAction(input: { ro: string; warehouseId: string; createdDate: string; expectedDate?: string | null; priority?: string | null; items: { sku: string; qty: number }[] }) {
  return guarded(async () => {
    const u = await requireAccess('blinkit', 'write');
    if (!Array.isArray(input.items) || input.items.length > 500 || !uuid.test(String(input.warehouseId))) throw new Error('Invalid request');
    const created = date(input.createdDate); if (!created) throw new Error('Enter the STO date');
    const expected = input.expectedDate ? date(input.expectedDate) : null; if (input.expectedDate && !expected) throw new Error('Enter a valid expected date');
    const r = await getDb().tx(u.id, tx => createSto(tx, u.id, { ro: String(input.ro ?? '').slice(0, 60), warehouseId: input.warehouseId, createdDate: created, expectedDate: expected, priority: input.priority?.slice(0, 40) ?? null,
      items: input.items.map(i => ({ sku: String(i.sku ?? '').slice(0, 80), qty: Number(i.qty) })) }));
    for (const p of ['/blinkit', '/', '/planning', '/warehouse']) revalidatePath(p);
    return r;
  });
}
