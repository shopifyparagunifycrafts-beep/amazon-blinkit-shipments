import type { Tx } from '../db/types';

/**
 * A restriction belongs to a channel. Amazon restrictions live in `amazon_restrictions` (they block Amazon recommendations and shipments).
 * Blinkit restrictions are a list of product ids kept in `planning_settings` (no schema change needed); they never affect Amazon.
 */
export const BLINKIT_RESTRICTED_KEY = 'restrictions.blinkit';

export async function blinkitRestricted(tx: Tx): Promise<Set<string>> {
  const [r] = await tx.query<{ value: unknown }>(`select value from planning_settings where key = $1`, [BLINKIT_RESTRICTED_KEY]);
  return new Set(Array.isArray(r?.value) ? r.value.map(String) : []);
}

export interface ChannelRestrictionRow { product_id: string; sku: string; name: string | null; amazon: boolean; blinkit: boolean; reason: string | null; changed_at: string | null; by: string | null }

export async function channelRestrictions(tx: Tx): Promise<ChannelRestrictionRow[]> {
  const bl = [...await blinkitRestricted(tx)];
  const rows = await tx.query<any>(
    `select p.id product_id, p.display_sku sku, p.name, coalesce(r.restricted, false) amazon, p.id = any($1::uuid[]) blinkit, r.reason, r.changed_at::text, u.full_name by
       from products p left join amazon_restrictions r on r.product_id = p.id left join profiles u on u.id = r.changed_by
      where r.restricted or p.id = any($1::uuid[]) order by p.sku`, [bl]);
  return rows as ChannelRestrictionRow[];
}

/** Sets where each product is restricted. The caller checks permissions (lifting an Amazon restriction needs approve right). */
export async function setRestrictionChannels(tx: Tx, actor: string, productIds: string[], to: { amazon: boolean; blinkit: boolean }, reason: string | null) {
  if (!productIds.length) throw new Error('Select at least one SKU');
  if (to.amazon)
    await tx.query(`insert into amazon_restrictions (product_id, restricted, reason, changed_by, changed_at)
      select id, true, $2, $3::uuid, now() from products where id = any($1::uuid[])
      on conflict (product_id) do update set restricted = true, reason = coalesce(excluded.reason, amazon_restrictions.reason), changed_by = excluded.changed_by, changed_at = now()
      where not amazon_restrictions.restricted`, [productIds, reason, actor]);
  else
    await tx.query(`update amazon_restrictions set restricted = false, reason = coalesce($2, reason), changed_by = $3::uuid, changed_at = now()
      where product_id = any($1::uuid[]) and restricted`, [productIds, reason, actor]);

  const list = await blinkitRestricted(tx);
  const before = list.size;
  let changed = false;
  for (const id of productIds) {
    if (to.blinkit) list.add(id); else changed = list.delete(id) || changed;
  }
  if (changed || list.size !== before)
    await tx.query(`insert into planning_settings (key, value, description, updated_by, updated_at) values ($1, $2::jsonb, 'SKUs restricted on Blinkit', $3::uuid, now())
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`, [BLINKIT_RESTRICTED_KEY, JSON.stringify([...list]), actor]);
}
