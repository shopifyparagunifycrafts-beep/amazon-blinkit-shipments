import { describe, it, expect } from 'vitest';
import { planSku, type PlanningInput } from '@/lib/engine/planning';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';

const base = (): PlanningInput => ({
  product: { productId: 'p', sku: 'S', name: 'N', upc: null, boxQty: 10, moq: null, safetyStockQty: null, minStockLevel: null, mfgLeadTimeDays: 15, supplierLeadTimeDays: null, sourcing: 'manufacture', unitCost: null, landingRate: 100, mrp: 200 },
  amazon: { restricted: false, dailyVelocity: 0, immediateRequirement: 0, fbaSellable: 0, inTransit: 0, planned: 0, plannedQty: 0 },
  blinkit: { openOutstanding: 0, inTransit: 0, dailyVelocity: 0 },
  other: { fixedQty: 0, dailyRate: 0 },
  stock: { fg: 0, manualReserved: 0, amazonPlannedQty: 0, recorded: true },
  incoming: { openMo: 0, openPo: 0 },
});
const S = { ...DEFAULT_SETTINGS, planning: { ...DEFAULT_SETTINGS.planning, forecastDays: 30, safetyDays: 0, safetyMode: 'days' as const } };

describe('consolidated planning', () => {
  it('no demand, no stock → No Action', () => {
    const r = planSku(base(), S);
    expect(r.recommendedQty).toBe(0); expect(r.priority).toBe('No Action');
  });
  it('net available = FG − reserved + confirmed incoming; recommendation = projected + safety − net, rounded to box', () => {
    const i = base();
    i.blinkit.openOutstanding = 500; i.stock.fg = 300; i.stock.manualReserved = 50; i.incoming.openMo = 100;
    const r = planSku(i, S);
    expect(r.availableStock).toBe(250); expect(r.netAvailable).toBe(350);
    expect(r.netRequirement).toBe(150); expect(r.recommendedQty).toBe(150);
  });
  it('rounds up to box multiple and applies MOQ', () => {
    const i = base(); i.blinkit.openOutstanding = 23; i.product.moq = 0;
    expect(planSku(i, S).recommendedQty).toBe(30);
    i.product.moq = 200; expect(planSku(i, S).recommendedQty).toBe(200);
  });
  it('confirmed incoming orders prevent re-ordering the same demand', () => {
    const i = base(); i.blinkit.openOutstanding = 500;
    expect(planSku(i, S).recommendedQty).toBe(500);
    i.incoming.openMo = 500; expect(planSku(i, S).recommendedQty).toBe(0);
  });
  it('Amazon planned, not dispatched units show as requirement and are counted once', () => {
    const i = base();
    // velocity 10/day, 30-day horizon = 300; FBA has 100; 200 already planned (not dispatched) → no extra Amazon demand
    i.amazon = { restricted: false, dailyVelocity: 10, immediateRequirement: 0, fbaSellable: 100, inTransit: 0, planned: 200, plannedQty: 200 };
    i.stock.fg = 200; i.stock.amazonPlannedQty = 200;
    const r = planSku(i, S);
    expect(r.amazonRequirement).toBe(200); expect(r.projectedDemand).toBe(200);
    expect(r.reservedStock).toBe(0); expect(r.availableStock).toBe(200);
    expect(r.recommendedQty).toBe(0);                 // the 200 in the factory cover them
    i.stock.fg = 0;
    expect(planSku(i, S).recommendedQty).toBe(200);   // nothing in stock → all 200 still to be made
  });
  it('Amazon FBA stock and Blinkit in-transit are NOT counted as factory stock', () => {
    const i = base(); i.amazon.fbaSellable = 10_000; i.blinkit.inTransit = 5_000; i.blinkit.openOutstanding = 100;
    const r = planSku(i, S);
    expect(r.fgStock).toBe(0); expect(r.netAvailable).toBe(0); expect(r.recommendedQty).toBe(100);
  });
  it('restricted Amazon SKU contributes no Amazon requirement', () => {
    const i = base(); i.amazon = { restricted: true, dailyVelocity: 50, immediateRequirement: 900, fbaSellable: 0, inTransit: 0, planned: 0, plannedQty: 0 };
    const r = planSku(i, S); expect(r.amazonRequirement).toBe(0); expect(r.recommendedQty).toBe(0);
  });
  it('forecast demand beyond immediate is added once, not twice', () => {
    const i = base(); i.blinkit.dailyVelocity = 10; i.blinkit.openOutstanding = 100;   // 30-day = 300, includes the 100 open
    const r = planSku(i, S); expect(r.projectedDemand).toBe(300); expect(r.recommendedQty).toBe(300);
  });
  it('safety stock days & min level are configurable', () => {
    const i = base(); i.blinkit.dailyVelocity = 10; i.product.minStockLevel = 500;
    const r = planSku(i, { ...S, planning: { ...S.planning, safetyDays: 7, safetyMode: 'days' } });
    expect(r.safetyStock).toBe(500); // max(7×10=70, min level 500)
  });
  it('priority: Critical when open demand exceeds stock; Urgent inside lead time; Normal otherwise; overstock flagged', () => {
    const c = base(); c.blinkit.openOutstanding = 100; c.stock.fg = 10; expect(planSku(c, S).priority).toBe('Critical');
    const u = base(); u.blinkit.dailyVelocity = 10; u.stock.fg = 250; u.blinkit.openOutstanding = 0;   // cover 25d, lead 15+7=22 → ok…
    expect(['Normal', 'Urgent']).toContain(planSku(u, S).priority);
    const u2 = base(); u2.blinkit.dailyVelocity = 10; u2.stock.fg = 200;                               // cover 20d < 22d → Urgent
    expect(planSku(u2, S).priority).toBe('Urgent');
    const o = base(); o.blinkit.dailyVelocity = 1; o.stock.fg = 5000; const ro = planSku(o, S);
    expect(ro.overstock).toBe(true); expect(ro.priority).toBe('No Action');
  });
  it('every recommendation carries a calculation trace', () => {
    const i = base(); i.blinkit.openOutstanding = 40; const r = planSku(i, S);
    expect(r.trace.length).toBeGreaterThan(10);
    expect(r.trace.find(t => t.label === 'Recommended quantity')?.value).toBe(r.recommendedQty);
  });
  it('purchase-sourced SKUs use supplier lead time and put the quantity in the purchase column', () => {
    const i = base(); i.product.sourcing = 'purchase'; i.product.supplierLeadTimeDays = 40; i.blinkit.openOutstanding = 100;
    const r = planSku(i, S); expect(r.leadTimeDays).toBe(40); expect(r.recommendedPurchase).toBe(100); expect(r.recommendedManufacture).toBe(0);
  });
});
