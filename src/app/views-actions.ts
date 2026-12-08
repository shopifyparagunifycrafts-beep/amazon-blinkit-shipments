'use server';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import type { Module } from '@/lib/auth/permissions';
import { deleteView, listViews, saveView } from '@/lib/services/views';

/** Every table that offers saved views, and the module whose access rules apply to it. */
const SCOPES: Record<string, Module> = {
  'amazon-plan': 'amazon', 'amazon-shipments': 'amazon', 'amazon-fba': 'amazon', 'planner': 'amazon',
  'blinkit-alerts': 'blinkit', 'blinkit-flows': 'blinkit',
};
const moduleOf = (scope: string): Module => { const m = SCOPES[scope]; if (!m) throw new Error('Unknown table'); return m; };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listViewsAction(scope: string) {
  return guarded(async () => { await requireAccess(moduleOf(scope), 'read'); return getDb().tx(null, tx => listViews(tx, scope)); });
}
export async function saveViewAction(scope: string, name: string, config: Record<string, unknown>) {
  return guarded(async () => {
    const u = await requireAccess(moduleOf(scope), 'write');
    if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new Error('Invalid request');
    return getDb().tx(u.id, tx => saveView(tx, u.id, u.fullName ?? u.email, scope, String(name ?? ''), config));
  });
}
export async function deleteViewAction(scope: string, id: string) {
  return guarded(async () => {
    const u = await requireAccess(moduleOf(scope), 'write');
    if (!uuid.test(id)) throw new Error('Invalid request');
    return getDb().tx(u.id, tx => deleteView(tx, u.id, scope, id));
  });
}
