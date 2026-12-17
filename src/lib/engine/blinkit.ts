import type { Settings } from './settings';
import { daysBetween, type LineStatus } from './normalize';

export type AlertKind =
  | 'low_stock' | 'no_stock' | 'requirement_unfulfilled' | 'sto_pending_over_days'
  | 'not_delivered_over_days' | 'stale_dispatch' | 'appointment_expired' | 'short_dispatch' | 'short_receipt' | 'pending_delivery' | 'cancelled_sto';

export interface StoLine {
  id: string; ro: string; warehouse: string | null; sku: string | null; productId: string | null;
  status: LineStatus; statusBlank: boolean;
  createdDate: string | null; dispatchDate: string | null; deliveredDate: string | null; appointmentExpiry: string | null;
  qtyRequired: number; qtyDispatched: number; qtyReceived: number; shortDispatch: number; shortReceipt: number;
  priority: string | null;
}

export interface Alert { kind: AlertKind; severity: 'high' | 'medium' | 'low'; ro?: string; sku?: string | null; warehouse?: string | null; message: string; value?: number }

/** Is the line open Blinkit demand that factory stock still has to fulfil? */
export function isOpenRequirement(l: Pick<StoLine, 'status' | 'statusBlank'>, s: Settings): boolean {
  if (l.status !== 'planned') return false;
  return l.statusBlank ? s.blinkit.blankStatusCountsAsRequired : true;
}

/** Outstanding (undispatched) quantity of an open line. */
export function outstanding(l: Pick<StoLine, 'qtyRequired' | 'qtyDispatched'>): number {
  return Math.max(0, l.qtyRequired - l.qtyDispatched);
}

/** STO line alerts. `today` is injected so results are reproducible. */
export function stoAlerts(lines: StoLine[], s: Settings, today: string): Alert[] {
  const out: Alert[] = [];
  for (const l of lines) {
    const base = { ro: l.ro, sku: l.sku, warehouse: l.warehouse };
    if (isOpenRequirement(l, s) && l.createdDate) {
      const age = daysBetween(l.createdDate, today);
      if (age > s.blinkit.pendingAlertDays)
        out.push({ ...base, kind: 'sto_pending_over_days', severity: age > 2 * s.blinkit.pendingAlertDays ? 'high' : 'medium', message: `Still not dispatched ${age} days after creation`, value: age });
    }
    if (l.status === 'dispatched') {
      const since = l.dispatchDate ?? l.createdDate;
      if (!since || daysBetween(since, today) <= s.blinkit.staleAfterDays) out.push({ ...base, kind: 'pending_delivery', severity: 'low', message: 'Dispatched, awaiting delivery' });
      if (since) {
        const age = daysBetween(since, today);
        if (age > s.blinkit.staleAfterDays)
          out.push({ ...base, kind: 'stale_dispatch', severity: 'low', message: `Dispatched ${age} days ago with no delivery record — confirm delivery or cancel`, value: age });
        else if (age > s.blinkit.undeliveredAlertDays)
          out.push({ ...base, kind: 'not_delivered_over_days', severity: 'high', message: `Dispatched ${age} days ago, not delivered`, value: age });
      }
    }
    if ((l.status === 'expired') || ((l.status === 'planned' || l.status === 'dispatched') && l.appointmentExpiry && l.appointmentExpiry < today))
      out.push({ ...base, kind: 'appointment_expired', severity: 'high', message: `Appointment expired${l.appointmentExpiry ? ' on ' + l.appointmentExpiry : ''}` });
    if ((l.status === 'dispatched' || l.status === 'delivered') && l.shortDispatch > 0)
      out.push({ ...base, kind: 'short_dispatch', severity: 'medium', message: `Dispatched ${l.shortDispatch} fewer than required`, value: l.shortDispatch });
    if (l.status === 'delivered' && l.shortReceipt > 0)
      out.push({ ...base, kind: 'short_receipt', severity: 'medium', message: `Blinkit received ${l.shortReceipt} fewer than dispatched`, value: l.shortReceipt });
    if (l.status === 'cancelled') out.push({ ...base, kind: 'cancelled_sto', severity: 'low', message: 'STO line cancelled' });
  }
  return out;
}

export interface StockRow { sku: string; productId: string; fgStock: number; openRequirement: number }

/**
 * Excel "Alert Stock": IF(stock < requirement + 100, "Alert", "Good") — only when both figures exist.
 * Extended with explicit no-stock / unfulfilled classes.
 */
export function stockAlerts(rows: StockRow[], s: Settings): Alert[] {
  const out: Alert[] = [];
  for (const r of rows) {
    if (r.openRequirement <= 0) continue;
    if (r.fgStock <= 0) out.push({ kind: 'no_stock', severity: 'high', sku: r.sku, message: `No available stock; ${r.openRequirement} required`, value: r.openRequirement });
    else if (r.fgStock < r.openRequirement) out.push({ kind: 'requirement_unfulfilled', severity: 'high', sku: r.sku, message: `Stock ${r.fgStock} < requirement ${r.openRequirement} (short ${r.openRequirement - r.fgStock})`, value: r.openRequirement - r.fgStock });
    else if (r.fgStock < r.openRequirement + s.blinkit.lowStockBuffer) out.push({ kind: 'low_stock', severity: 'medium', sku: r.sku, message: `Stock ${r.fgStock} is below requirement ${r.openRequirement} + buffer ${s.blinkit.lowStockBuffer}`, value: r.fgStock - r.openRequirement });
  }
  return out;
}
