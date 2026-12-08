import type { Tx } from '../db/types';
import type { ViewRow } from '../views-types';
import { audit } from './audit';

export async function listViews(tx: Tx, scope: string): Promise<ViewRow[]> {
  return tx.query<ViewRow>(`select id, name, config, created_by_name "by", created_at::text "at" from saved_views where scope = $1 order by lower(name)`, [scope]);
}

/** Saving under an existing name replaces that view (everyone sees the newest). Both old and new are kept in the audit log. */
export async function saveView(tx: Tx, actor: string, actorName: string | null, scope: string, name: string, config: Record<string, unknown>) {
  const n = name.trim().slice(0, 80); if (!n) throw new Error('Give the view a name');
  const json = JSON.stringify(config); if (json.length > 20_000) throw new Error('This view is too large to save');
  const [old] = await tx.query<{ id: string; config: unknown }>(`select id, config from saved_views where scope = $1 and lower(name) = lower($2)`, [scope, n]);
  const [row] = await tx.query<{ id: string }>(`insert into saved_views (scope, name, config, created_by, created_by_name) values ($1,$2,$3::jsonb,$4::uuid,$5)
    on conflict (scope, lower(name)) do update set config = excluded.config, name = excluded.name, created_by = excluded.created_by, created_by_name = excluded.created_by_name, created_at = now() returning id`, [scope, n, json, actor, actorName]);
  await audit(tx, actor, old ? 'update' : 'create', 'saved_view', row.id, old ? { scope, name: n, config: old.config } : null, { scope, name: n, config });
  return listViews(tx, scope);
}

export async function deleteView(tx: Tx, actor: string, scope: string, id: string) {
  const [v] = await tx.query<{ name: string; config: unknown }>(`delete from saved_views where id = $1::uuid and scope = $2 returning name, config`, [id, scope]);
  if (!v) throw new Error('This view no longer exists');
  await audit(tx, actor, 'delete', 'saved_view', id, { scope, name: v.name, config: v.config }, null);
  return listViews(tx, scope);
}
