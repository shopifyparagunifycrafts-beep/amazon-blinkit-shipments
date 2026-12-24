'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { adjustStock, reserveStock } from '@/lib/services/warehouse';
import { saveA88Links } from '@/lib/services/a88-links';

const idemOk = (s: string) => typeof s === 'string' && /^[\w-]{8,64}$/.test(s);
const done = () => { for (const p of ['/warehouse', '/planning', '/', '/sku-master']) revalidatePath(p); };

export async function adjustStockAction(o: { sku: string; mode: 'delta' | 'count'; qty: number; reason: string; idem: string }) {
  return guarded(async () => {
    const u = await requireAccess('warehouse', 'write');
    if (!idemOk(o.idem) || !['delta', 'count'].includes(o.mode)) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => adjustStock(tx, u.id, { sku: String(o.sku).slice(0, 80), mode: o.mode, qty: Number(o.qty), reason: String(o.reason).slice(0, 300), idem: o.idem }));
    done(); return r;
  });
}
export async function reserveStockAction(o: { sku: string; qty: number; reason: string; idem: string }) {
  return guarded(async () => {
    const u = await requireAccess('warehouse', 'write');
    if (!idemOk(o.idem)) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => reserveStock(tx, u.id, { sku: String(o.sku).slice(0, 80), qty: Number(o.qty), reason: String(o.reason).slice(0, 300), idem: o.idem }));
    done(); return r;
  });
}
export async function saveA88LinksAction(pairs: { a88: string; sku: string }[]) {
  return guarded(async () => {
    const u = await requireAccess('warehouse', 'write');
    if (!Array.isArray(pairs)) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => saveA88Links(tx, u.id, u.fullName ?? u.email, pairs));
    done(); return r;
  });
}
