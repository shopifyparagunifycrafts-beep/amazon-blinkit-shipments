'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { today } from '@/lib/cn';
import { computePlan, createOrdersFromDecisions, decide, recommendationTrace, savePlanningRun, type TraceView } from '@/lib/services/planning';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['approved', 'held', 'excluded', 'pending'] as const;
type Status = (typeof STATUSES)[number];

/** Freeze today's live recommendation into an immutable run, ready for decisions. */
export async function freezeRunAction() {
  return guarded(async () => {
    const u = await requireAccess('planning', 'write');
    const r = await getDb().tx(u.id, tx => savePlanningRun(tx, u.id, today()));
    revalidatePath('/planning');
    return r;
  });
}

export async function decideAction(input: { recommendationId: string; status: Status; approvedQty?: number | null; remarks?: string | null }) {
  return guarded(async () => {
    const u = await requireAccess('planning', 'approve');
    if (!uuid.test(input.recommendationId) || !STATUSES.includes(input.status)) throw new Error('Invalid request');
    const qty = input.approvedQty == null || (input.approvedQty as unknown) === '' ? null : Math.round(Number(input.approvedQty));
    if (qty != null && !Number.isFinite(qty)) throw new Error('Quantity must be a number');
    await getDb().tx(u.id, tx => decide(tx, u.id, { recommendationId: input.recommendationId, status: input.status, approvedQty: qty, remarks: input.remarks?.slice(0, 500) ?? null }));
    revalidatePath('/planning');
  });
}

/** Same decision for many rows. Approving uses each row's own recommended quantity. */
export async function bulkDecideAction(recommendationIds: string[], status: Status, remarks?: string) {
  return guarded(async () => {
    const u = await requireAccess('planning', 'approve');
    if (!Array.isArray(recommendationIds) || !recommendationIds.length || recommendationIds.length > 2000 || !recommendationIds.every(i => uuid.test(i)) || !STATUSES.includes(status)) throw new Error('Invalid request');
    let done = 0, skipped = 0;
    await getDb().tx(u.id, async tx => {
      for (const id of recommendationIds) {
        try { await decide(tx, u.id, { recommendationId: id, status, remarks: remarks?.slice(0, 500) ?? null }); done++; }
        catch (e: any) { if (/already produced an order/.test(e.message)) skipped++; else throw e; }
      }
    });
    revalidatePath('/planning');
    return { done, skipped };
  });
}

export async function createOrdersAction(decisionIds: string[], opts: { expectedDate?: string | null; notes?: string | null; supplier?: string | null }) {
  return guarded(async () => {
    const u = await requireAccess('planning', 'approve');
    await requireAccess('manufacturing', 'write');
    if (!Array.isArray(decisionIds) || !decisionIds.length || !decisionIds.every(i => uuid.test(i))) throw new Error('Select approved rows first');
    const date = opts.expectedDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.expectedDate) ? opts.expectedDate : null;
    const made = await getDb().tx(u.id, tx => createOrdersFromDecisions(tx, u.id, decisionIds, { expectedDate: date, notes: opts.notes?.slice(0, 500) ?? null, supplier: opts.supplier?.slice(0, 200) ?? null }));
    revalidatePath('/planning'); revalidatePath('/manufacturing');
    return made;
  });
}

/** Step-by-step calculation of one SKU: live (recomputed now) or frozen (as stored with the run). */
export async function traceAction(kind: 'live' | 'frozen', id: string) {
  return guarded<TraceView>(async () => {
    await requireAccess('planning', 'read');
    if (!uuid.test(id)) throw new Error('Invalid request');
    return getDb().tx(null, async tx => {
      if (kind === 'frozen') return recommendationTrace(tx, id);
      const { rows } = await computePlan(tx, today(), undefined, id);
      const r = rows[0]; if (!r) throw new Error('SKU not found');
      return { sku: r.sku, name: r.name, recommended: r.recommendedQty, trace: r.trace, note: r.valuationNote };
    });
  });
}
