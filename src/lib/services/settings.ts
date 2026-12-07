import type { Tx } from '../db/types';
import { settingsFromRows, validateSettings, type Settings } from '../engine/settings';

export async function loadSettings(tx: Tx): Promise<Settings> {
  return settingsFromRows(await tx.query<{ key: string; value: unknown }>('select key, value from planning_settings'));
}
export async function listSettingRows(tx: Tx) {
  return tx.query<{ key: string; value: unknown; description: string | null; updated_at: string }>('select key, value, description, updated_at from planning_settings order by key');
}
/** Writes a set of key → JSON value, after validating the RESULTING configuration as a whole. */
export async function saveSettings(tx: Tx, actor: string, changes: Record<string, unknown>) {
  const rows = await tx.query<{ key: string; value: unknown }>('select key, value from planning_settings');
  const merged = rows.map(r => (r.key in changes ? { key: r.key, value: changes[r.key] } : r));
  for (const k of Object.keys(changes)) if (!rows.some(r => r.key === k)) throw new Error(`Unknown setting "${k}"`);
  const errs = validateSettings(settingsFromRows(merged));
  if (errs.length) throw new Error(errs.join(' '));
  for (const [k, v] of Object.entries(changes))
    await tx.query(`update planning_settings set value = $2::jsonb, updated_by = $3::uuid, updated_at = now() where key = $1`, [k, JSON.stringify(v), actor]);
}
