import { describe, it, expect } from 'vitest';
import { stoAlerts, stockAlerts, type StoLine } from '@/lib/engine/blinkit';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';

const line = (o: Partial<StoLine>): StoLine => ({ id: '1', ro: '100001', warehouse: 'W', sku: 'S', productId: 'p', status: 'planned', statusBlank: false, createdDate: '2026-12-01', dispatchDate: null, deliveredDate: null, appointmentExpiry: null, qtyRequired: 100, qtyDispatched: 0, qtyReceived: 0, shortDispatch: 0, shortReceipt: 0, priority: null, ...o });
const T = '2026-12-04';
const kinds = (l: StoLine[]) => stoAlerts(l, DEFAULT_SETTINGS, T).map(a => a.kind);

describe('Blinkit alert rules', () => {
  it('STO still Required after more than 7 days', () => {
    expect(kinds([line({ createdDate: '2026-11-26' })])).toContain('sto_pending_over_days');   // 8 days
    expect(kinds([line({ createdDate: '2026-11-27' })])).not.toContain('sto_pending_over_days'); // 7 days
  });
  it('dispatched but not delivered: 15–30 days = alert, beyond 30 = stale (not an alarm), under 15 = just pending', () => {
    const d = (date: string) => line({ status: 'dispatched', dispatchDate: date, qtyDispatched: 100 });
    expect(kinds([d('2026-11-30')])).toEqual(['pending_delivery']);
    expect(kinds([d('2026-11-15')])).toContain('not_delivered_over_days');                    // 19 days
    const old = kinds([d('2026-03-01')]);
    expect(old).toContain('stale_dispatch'); expect(old).not.toContain('not_delivered_over_days'); expect(old).not.toContain('pending_delivery');
  });
  it('appointment expired while still open', () => {
    expect(kinds([line({ appointmentExpiry: '2026-12-01' })])).toContain('appointment_expired');
    expect(kinds([line({ appointmentExpiry: '2026-12-20' })])).not.toContain('appointment_expired');
    expect(kinds([line({ status: 'expired' })])).toContain('appointment_expired');
    expect(kinds([line({ status: 'delivered', appointmentExpiry: '2026-12-01' })])).not.toContain('appointment_expired');
  });
  it('short dispatch and cancellation', () => {
    expect(kinds([line({ status: 'dispatched', dispatchDate: T, qtyDispatched: 60, shortDispatch: 40 })])).toContain('short_dispatch');
    expect(kinds([line({ status: 'cancelled' })])).toContain('cancelled_sto');
  });
  it('stock alerts: none / short / below buffer / fine', () => {
    const k = (fg: number, req: number) => stockAlerts([{ sku: 'S', productId: 'p', fgStock: fg, openRequirement: req }], DEFAULT_SETTINGS).map(a => a.kind);
    expect(k(0, 50)).toEqual(['no_stock']); expect(k(30, 50)).toEqual(['requirement_unfulfilled']);
    expect(k(120, 50)).toEqual(['low_stock']); expect(k(150, 50)).toEqual([]); expect(k(0, 0)).toEqual([]);
  });
});
