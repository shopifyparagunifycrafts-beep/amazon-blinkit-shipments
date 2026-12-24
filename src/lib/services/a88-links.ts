import type { Tx } from '../db/types';
import { a88Key, type A88Link } from '../a88-match';
import { audit } from './audit';

/** The matches are kept in `saved_views` (one row per A-88 code, unique without regard to case), so no migration is needed. */
const SCOPE = 'a88-sku';

export async function listA88Links(tx: Tx): Promise<A88Link[]> {
  return tx.query<A88Link>(`select v.name a88, p.id::text "productId", p.display_sku sku from saved_views v join products p on p.id::text = v.config->>'productId'
    where v.scope = $1 order by v.name`, [SCOPE]);
}

/** Saves matches; an empty `sku` removes the match. Lines whose SKU we do not have are reported and nothing is stored for them. */
export async function saveA88Links(tx: Tx, actor: string, actorName: string | null, pairs: { a88: string; sku: string }[]) {
  if (pairs.length > 2000) throw new Error('Paste at most 2,000 lines at a time');
  let saved = 0, removed = 0; const unknown: string[] = [];
  for (const pair of pairs) {
    const a88 = a88Key(String(pair.a88 ?? '')).slice(0, 80); const sku = a88Key(String(pair.sku ?? ''));
    if (!a88) continue;
    const [old] = await tx.query<{ id: string; config: unknown }>(`select id, config from saved_views where scope = $1 and lower(name) = lower($2)`, [SCOPE, a88]);
    if (!sku) {
      if (!old) continue;
      await tx.query(`delete from saved_views where id = $1::uuid`, [old.id]);
      await audit(tx, actor, 'delete', 'a88_sku_match', old.id, { a88, config: old.config }, null); removed++;
      continue;
    }
    const [p] = await tx.query<{ id: string; sku: string }>(`select id::text id, sku from products where sku = $1 or upper(display_sku) = $1 order by (sku = $1) desc limit 1`, [sku]);
    if (!p) { unknown.push(`${a88} → ${pair.sku}`); continue; }
    const config = { productId: p.id, sku: p.sku };
    const [row] = await tx.query<{ id: string }>(`insert into saved_views (scope, name, config, created_by, created_by_name) values ($1,$2,$3::jsonb,$4::uuid,$5)
      on conflict (scope, lower(name)) do update set config = excluded.config, created_by = excluded.created_by, created_by_name = excluded.created_by_name, created_at = now() returning id`,
      [SCOPE, a88, JSON.stringify(config), actor, actorName]);
    await audit(tx, actor, old ? 'update' : 'create', 'a88_sku_match', row.id, old ? { a88, config: old.config } : null, { a88, config }); saved++;
  }
  return { saved, removed, unknown };
}
