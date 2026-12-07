'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { today } from '@/lib/cn';
import { addInward } from '@/lib/services/warehouse';

export async function recordInwardAction(o: { date: string; sku: string; qty: number; amount?: number | null; source?: string; remarks?: string; idem: string }) {
  return guarded(async () => {
    const u = await requireAccess('inward', 'write');
    if (!/^[\w-]{8,64}$/.test(o.idem)) throw new Error('Invalid request');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date)) throw new Error('Enter a valid date');
    if (o.date > today()) throw new Error('Inward date cannot be in the future');
    const qty = Number(o.qty); if (!Number.isInteger(qty) || qty <= 0 || qty > 10_000_000) throw new Error('Quantity must be a positive whole number');
    const amount = o.amount == null || (o.amount as unknown) === '' ? null : Number(o.amount); if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new Error('Amount must be zero or more');
    const r = await getDb().tx(u.id, tx => addInward(tx, u.id, { date: o.date, sku: String(o.sku).slice(0, 80), qty, amount, source: o.source?.slice(0, 120), remarks: o.remarks?.slice(0, 300), idem: o.idem }));
    for (const p of ['/inward', '/warehouse', '/planning', '/', '/sku-master']) revalidatePath(p);
    return r;
  });
}
