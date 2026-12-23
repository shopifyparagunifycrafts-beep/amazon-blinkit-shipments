import type { Tx } from '../db/types';

/**
 * "Everything sent before this date has arrived": moves DISPATCHED lines to DELIVERED in one go — and, only when asked, older lines
 * that were sent but are still shown as PLANNED. Cancelled lines and lines needing review are never touched.
 * Factory stock does not move: dispatched units left it at dispatch, and for old planned lines no stock entry is made.
 * The real delivery day is not known, so the dispatch date (else the STO / appointment date) is recorded, with the full quantity received.
 */
export type DeliveredChannel = 'blinkit' | 'amazon';

export interface DeliveredPreview {
  /** dispatched lines older than the date */
  lines: number; units: number; shipments: number; from: string | null; to: string | null;
  /** older than the date but still planned — moved only when asked */
  stillPlanned: number; plannedUnits: number;
  /** open lines that carry no date at all, so they cannot be judged "older" */
  noDate: number;
}

const SRC = {
  blinkit: { items: 'blinkit_sto_items', head: 'blinkit_stos', fk: 'sto_id', date: 'coalesce(i.dispatch_date, h.created_date)', qty: 'i.qty_dispatched', plannedQty: 'i.qty_required', entity: 'blinkit_item' },
  amazon: { items: 'amazon_shipment_items', head: 'amazon_shipments', fk: 'shipment_id', date: 'coalesce(i.dispatch_date, h.appointment_date)', qty: 'i.qty', plannedQty: 'i.qty', entity: 'amazon_item' },
} as const;

export async function previewDelivered(tx: Tx, channel: DeliveredChannel, before: string): Promise<DeliveredPreview> {
  const s = SRC[channel];
  const sent = `i.status = 'dispatched' and ${s.date} < $1::date`, waiting = `i.status = 'planned' and ${s.date} < $1::date`;
  const [r] = await tx.query<DeliveredPreview>(
    `select count(*) filter (where ${sent})::int lines,
            coalesce(sum(${s.qty}) filter (where ${sent}), 0)::int units,
            count(distinct h.id) filter (where ${sent})::int shipments,
            (min(${s.date}) filter (where ${sent}))::text "from",
            (max(${s.date}) filter (where ${sent}))::text "to",
            count(*) filter (where ${waiting})::int "stillPlanned",
            coalesce(sum(${s.plannedQty}) filter (where ${waiting}), 0)::int "plannedUnits",
            count(*) filter (where i.status in ('planned', 'dispatched') and ${s.date} is null)::int "noDate"
       from ${s.items} i join ${s.head} h on h.id = i.${s.fk}`, [before]);
  return r;
}

export async function markDelivered(tx: Tx, actor: string, channel: DeliveredChannel, before: string, includePlanned = false): Promise<{ lines: number }> {
  const s = SRC[channel];
  // a planned line that did go out has to carry dispatched quantities as well
  const extra = channel === 'blinkit'
    ? `, qty_dispatched = case when old.status = 'planned' then i.qty_required else i.qty_dispatched end,
         short_dispatch = case when old.status = 'planned' then 0 else i.short_dispatch end,
         qty_received = case when old.status = 'planned' then i.qty_required else i.qty_dispatched end, short_receipt = 0, status_blank = false`
    : '';
  const [r] = await tx.query<{ n: number }>(
    `with old as (
       select i.id, i.status, ${s.date} d from ${s.items} i join ${s.head} h on h.id = i.${s.fk}
        where (i.status = 'dispatched' or (i.status = 'planned' and $3::boolean)) and ${s.date} < $1::date
        for update of i),
     done as (
       update ${s.items} i set status = 'delivered', dispatch_date = coalesce(i.dispatch_date, old.d), delivered_date = old.d${extra}
         from old where i.id = old.id
        returning i.id, old.status from_status),
     logged as (
       insert into shipment_status_history (entity_type, entity_id, from_status, to_status, changed_by, source)
       select '${s.entity}', id, from_status, 'delivered', $2::uuid, 'manual' from done returning 1)
     select count(*)::int n from logged`, [before, actor, includePlanned]);
  return { lines: r.n };
}
