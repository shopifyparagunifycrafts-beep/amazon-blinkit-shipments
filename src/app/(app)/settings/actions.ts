'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { listSettingRows, saveSettings } from '@/lib/services/settings';

const ENUMS: Record<string, string[]> = { 'planning.safety_mode': ['days', 'fixed', 'max'], 'planning.valuation_basis': ['unit_cost', 'landing_rate', 'mrp'] };

/** Super Admin only. Each value must keep the type of the stored setting; the whole result is validated before saving. */
export async function saveSettingsAction(changes: Record<string, string | boolean>) {
  return guarded(async () => {
    const u = await requireAccess('settings', 'write');
    const out = await getDb().tx(u.id, async tx => {
      const rows = new Map((await listSettingRows(tx)).map(r => [r.key, r.value]));
      const typed: Record<string, unknown> = {};
      for (const [k, raw] of Object.entries(changes ?? {})) {
        if (!rows.has(k)) throw new Error(`Unknown setting "${k}"`);
        const cur = rows.get(k);
        if (Array.isArray(cur)) typed[k] = String(raw).split(',').map(s => s.trim().toUpperCase()).filter(Boolean).slice(0, 50);
        else if (typeof cur === 'number') { const n = Number(raw); if (String(raw).trim() === '' || !Number.isFinite(n) || n < 0 || n > 100000) throw new Error(`${k} must be a number between 0 and 100000`); typed[k] = n; }
        else if (typeof cur === 'boolean') typed[k] = raw === true || raw === 'true';
        else { const v = String(raw); if (ENUMS[k] && !ENUMS[k].includes(v)) throw new Error(`${k} must be one of ${ENUMS[k].join(', ')}`); typed[k] = v; }
      }
      if (!Object.keys(typed).length) throw new Error('Nothing changed');
      await saveSettings(tx, u.id, typed);
      return Object.keys(typed).length;
    });
    for (const p of ['/settings', '/planning', '/amazon', '/blinkit', '/']) revalidatePath(p);
    return { changed: out };
  });
}
