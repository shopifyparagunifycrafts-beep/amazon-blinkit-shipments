'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { receiveOrderLine } from '@/lib/services/planning';
import { cancelOrder } from '@/lib/services/warehouse';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const done = () => { for (const p of ['/manufacturing', '/warehouse', '/planning', '/']) revalidatePath(p); };

export async function receiveAction(kind: 'mo' | 'po', itemId: string, qty: number, idem: string) {
  return guarded(async () => {
    const u = await requireAccess('manufacturing', 'write');
    if (!['mo', 'po'].includes(kind) || !uuid.test(itemId) || !/^[\w-]{8,64}$/.test(idem)) throw new Error('Invalid request');
    if (!Number.isInteger(qty) || qty <= 0) throw new Error('Enter a positive whole number');
    const r = await getDb().tx(u.id, tx => receiveOrderLine(tx, u.id, { kind, itemId, qty, idem }));
    done(); return r;
  });
}
export async function cancelOrderAction(kind: 'mo' | 'po', id: string) {
  return guarded(async () => {
    const u = await requireAccess('manufacturing', 'approve');
    if (!['mo', 'po'].includes(kind) || !uuid.test(id)) throw new Error('Invalid request');
    await getDb().tx(u.id, tx => cancelOrder(tx, kind, id));
    done();
  });
}
