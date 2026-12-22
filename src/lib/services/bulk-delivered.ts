import type { Tx } from '../db/types';

/**
 * "Everything sent before this date has arrived": moves DISPATCHED lines to DELIVERED in one go.
 * Stock does not move (it left the factory at dispatch). Lines still planned, cancelled or needing review are never touched.
 * The real delivery day is not known, so the dispatch date is recorded as the delivery date and the full dispatched quantity as received.
 */
export type DeliveredChannel = 'blinkit' | 'amazon';

export interface DeliveredPreview {
  lines: number; units: number; shipments: number; from: string | null; to: string | null;
  /** older than the date but never dispatched — left as they are */
  stillPlanned: number;
}

const SRC = {
  blinkit: { items: 'blinkit_sto_items', head: 'blinkit_stos', fk: 'sto_id', date: 'coalesce(i.dispatch_date, h.created_date)', qty: 'i.qty_dispatched', planned: 'h.created_date', entity: 'blinkit_item' },
  amazon: { items: 'amazon_shipment_items', head: 'amazon_shipments', fk: 'shipment_id', date: 'coalesce(i.dispatch_date, h.appointment_date)', qty: 'i.qty', planned: 'h.appointment_date', entity: 'amazon_item' },
} as const;

export async function previewDelivered(tx: Tx, channel: DeliveredChannel, before: string): Promise<DeliveredPreview> {
  const s = SRC[channel];
  const [r] = await tx.query<DeliveredPreview>(
    `select count(*) filter (where i.status = 'dispatched' and ${s.date} < $1::date)::int lines,
            coalesce(sum(${s.qty}) filter (where i.status = 'dispatched' and ${s.date} < $1::date), 0)::int units,
            count(distinct h.id) filter (where i.status = 'dispatched' and ${s.date} < $1::date)::int shipments,
            (min(${s.date}) filter (where i.status = 'dispatched' and ${s.date} < $1::date))::text "from",
            (max(${s.date}) filter (where i.status = 'dispatched' and ${s.date} < $1::date))::text "to",
            count(*) filter (where i.status = 'planned' and ${s.planned} < $1::date)::int "stillPlanned"
       from ${s.items} i join ${s.head} h on h.id = i.${s.fk}`, [before]);
  return r;
}

export async function markDelivered(tx: Tx, actor: string, channel: DeliveredChannel, before: string): Promise<{ lines: number }> {
  const s = SRC[channel];
  const extra = channel === 'blinkit' ? ', qty_received = i.qty_dispatched, short_receipt = 0' : '';
  const [r] = await tx.query<{ n: number }>(
    `with done as (
       update ${s.items} i set status = 'delivered', delivered_date = ${s.date}${extra}
         from ${s.head} h
        where h.id = i.${s.fk} and i.status = 'dispatched' and ${s.date} < $1::date
        returning i.id),
     logged as (
       insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source)
       select '${s.entity}', id, 'dispatched', 'delivered', $2::uuid, 'manual' from done returning 1)
     select count(*)::int n from logged`, [before, actor]);
  return { lines: r.n };
}
