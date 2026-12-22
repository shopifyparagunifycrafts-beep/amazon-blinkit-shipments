import type { Tx } from '../db/types';

/** The activity log is the audit trail the database already writes; this only reads it and words it. */
export const LOG_TYPES = {
  blinkit: { label: 'Blinkit STO', entities: ['blinkit_sto_items', 'blinkit_stos'] },
  amazon: { label: 'Amazon shipments', entities: ['amazon_shipment_items', 'amazon_shipments'] },
  restrictions: { label: 'Restricted SKUs', entities: ['amazon_restrictions'] },
  sku: { label: 'SKU master', entities: ['products', 'sku_identifiers'] },
  stock: { label: 'Inward / warehouse', entities: ['inward_records', 'warehouses'] },
  planning: { label: 'Planning & orders', entities: ['purchase_decisions', 'manufacturing_orders', 'manufacturing_order_items', 'purchase_orders', 'purchase_order_items', 'demand_overrides'] },
} as const;
export type LogType = keyof typeof LOG_TYPES;
/** User accounts and settings are for the Super Admin only. */
const PRIVATE = ['profiles', 'user_module_access', 'planning_settings'];
const QUIET = new Set(['updated_at', 'created_at', 'changed_at', 'changed_by', 'source_hash', 'id']);
const ENTITY_LABEL: Record<string, string> = {
  blinkit_sto_items: 'STO line', blinkit_stos: 'STO', amazon_shipment_items: 'Shipment line', amazon_shipments: 'Shipment', amazon_restrictions: 'Amazon restriction',
  products: 'SKU', sku_identifiers: 'SKU code', inward_records: 'Inward', warehouses: 'Warehouse', purchase_decisions: 'Decision', planning_settings: 'Setting', saved_view: 'Saved view',
};

export interface LogRow { id: number; at: string; who: string; action: string; what: string; record: string; change: string }

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 40));

export function describeChange(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string {
  if (before && after) {
    return Object.keys(after).filter(k => !QUIET.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .slice(0, 6).map(k => `${k.replace(/_/g, ' ')}: ${show(before[k])} → ${show(after[k])}`).join(' · ');
  }
  const row = after ?? before;
  if (!row) return '';
  return ['status', 'qty', 'qty_required', 'qty_dispatched', 'restricted', 'reason']
    .filter(k => row[k] !== undefined && row[k] !== null).map(k => `${k.replace(/_/g, ' ')}: ${show(row[k])}`).join(' · ');
}

const likeText = (q: string) => '%' + q.replace(/[\\%_]/g, c => '\\' + c) + '%';

export async function listLogs(tx: Tx, o: { type?: LogType; q?: string; page: number; superAdmin: boolean }, pageSize = 50) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (o.type) { params.push(LOG_TYPES[o.type].entities); where.push(`l.entity = any($${params.length}::text[])`); }
  if (!o.superAdmin) { params.push(PRIVATE); where.push(`l.entity <> all($${params.length}::text[])`); }
  // the SKU and STO number of a change, read from the changed row itself
  const from = `from audit_logs l
    left join profiles u on u.id = l.actor
    left join products p on p.id::text = coalesce(l.after->>'product_id', l.before->>'product_id', case when l.entity in ('products', 'amazon_restrictions') then l.entity_id end)
    left join blinkit_stos s on s.id::text = coalesce(l.after->>'sto_id', l.before->>'sto_id', case when l.entity = 'blinkit_stos' then l.entity_id end)`;
  if (o.q?.trim()) {
    params.push(likeText(o.q.trim()));
    const n = params.length;
    where.push(`(p.sku ilike $${n} or s.ro_number ilike $${n} or u.full_name ilike $${n} or l.actor_email ilike $${n} or coalesce(l.after->>'ro_number', l.before->>'ro_number') ilike $${n})`);
  }
  params.push(pageSize + 1, (o.page - 1) * pageSize);
  const rows = await tx.query<any>(`select l.id, l.at::text at, coalesce(u.full_name, l.actor_email, 'system') who, l.action, l.entity, l.before, l.after, coalesce(p.display_sku, l.after->>'line_key', l.before->>'line_key') sku, s.ro_number ro
    ${from} ${where.length ? 'where ' + where.join(' and ') : ''} order by l.id desc limit $${params.length - 1} offset $${params.length}`, params);
  return {
    more: rows.length > pageSize,
    rows: rows.slice(0, pageSize).map((r): LogRow => {
      const row = r.after ?? r.before;
      return {
        id: Number(r.id), at: r.at, who: r.who, action: r.action, what: ENTITY_LABEL[r.entity] ?? String(r.entity).replace(/_/g, ' '),
        record: [r.ro ? `STO ${r.ro}` : '', r.sku ?? ''].filter(Boolean).join(' · ') || String(row?.key ?? row?.shipment_ref ?? row?.name ?? ''),
        change: describeChange(r.before, r.after),
      };
    }),
  };
}
