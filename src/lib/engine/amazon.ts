import type { Settings } from './settings';

export interface TraceStep { label: string; formula: string; value: number | string | boolean }

const EPS = 1e-9;

/** Blended daily demand = w7*s7/7 + w15*s15/15 + w30*s30/30. Verified exact against the 'Daily Velocity' sheet. */
export function blendedVelocity(s7: number, s15: number, s30: number, w: Settings['velocity']): number {
  return w.w7 * (s7 / 7) + w.w15 * (s15 / 15) + w.w30 * (s30 / 30);
}

/**
 * Excel "Adjust Qty":  IF(MOD(J,L)/L >= 0.3, CEILING(J,L), FLOOR(J,L))
 * and "Adjusted Box Qty": IF(MOD(M,1) < 0.2, ROUNDDOWN(M), ROUNDUP(M)).
 * Both thresholds are configurable. Non-positive requirements ship nothing.
 */
export function roundToBox(required: number, boxQty: number, s: Pick<Settings['amazon'], 'roundQtyThreshold' | 'roundBoxThreshold'>) {
  if (!(required > EPS) || !(boxQty > 0)) return { qty: 0, boxes: 0, rawBoxes: required > 0 && boxQty > 0 ? required / boxQty : 0 };
  const rawBoxes = required / boxQty;
  const whole = Math.floor(rawBoxes + EPS);
  const rem = (required - whole * boxQty) / boxQty; // MOD(J,L)/L
  const qty = rem >= s.roundQtyThreshold - EPS ? (whole + (rem > EPS ? 1 : 0)) * boxQty : whole * boxQty;
  const frac = rawBoxes - Math.floor(rawBoxes + EPS);
  const boxes = frac < s.roundBoxThreshold - EPS ? Math.floor(rawBoxes + EPS) : Math.ceil(rawBoxes - EPS);
  return { qty, boxes, rawBoxes };
}

export interface AmazonInput {
  sku: string;
  restricted: boolean;
  sales7: number; sales15: number; sales30: number;
  boxQty: number;
  fba: { fc: string; inTransitBetweenFc: number; endingBalance: number }[];
  plannedQty: number;     // lines created but not yet dispatched   (Excel "Recent Shipment")
  inTransitQty: number;   // dispatched, not delivered                (Excel "In Transit")
}

export interface AmazonResult {
  sku: string;
  dailyVelocity: number;
  coverForecast: number;      // Excel "30 Days Sale" (= velocity * cover days)
  fbaTotal: number;           // Excel "FBA STOCK"
  fbaSellable: number;        // Excel "RNFY Exclude"
  plannedQty: number;
  inTransitQty: number;
  required: number;           // Excel "Rq. Qty." (can be negative = surplus)
  recommendedQty: number;     // Excel "Adjust Qty" (0 when restricted)
  recommendedBoxes: number;   // Excel "Adjusted Box Qty"
  rawBoxes: number;           // Excel "BOX QTY"
  restricted: boolean;
  blockedReason?: string;
  trace: TraceStep[];
}

export function amazonReplenishment(i: AmazonInput, s: Settings): AmazonResult {
  const v = blendedVelocity(i.sales7, i.sales15, i.sales30, s.velocity);
  const forecast = v * s.amazon.coverDays;
  const excl = new Set(s.amazon.excludedFcCodes.map(x => x.toUpperCase()));
  let total = 0, sellable = 0;
  for (const r of i.fba) {
    const q = (r.inTransitBetweenFc || 0) + (r.endingBalance || 0);
    total += q;
    if (!excl.has(r.fc.toUpperCase())) sellable += q;
  }
  const required = forecast - sellable - i.inTransitQty - i.plannedQty;
  const r = roundToBox(required, i.boxQty, s.amazon);
  const restricted = i.restricted;
  const trace: TraceStep[] = [
    { label: 'Daily demand', formula: `${s.velocity.w7}×${i.sales7}/7 + ${s.velocity.w15}×${i.sales15}/15 + ${s.velocity.w30}×${i.sales30}/30`, value: v },
    { label: `Demand for ${s.amazon.coverDays} days`, formula: `daily demand × ${s.amazon.coverDays}`, value: forecast },
    { label: 'FBA sellable stock', formula: `Σ(in-transit-between-FCs + ending balance) excluding ${[...excl].join(', ') || 'none'}`, value: sellable },
    { label: 'Already dispatched, not delivered', formula: 'shipment lines: dispatched ∧ not delivered', value: i.inTransitQty },
    { label: 'Planned, not yet dispatched', formula: 'shipment lines: not dispatched ∧ not cancelled', value: i.plannedQty },
    { label: 'Required', formula: 'demand − FBA sellable − in transit − planned', value: required },
    { label: `Round to box of ${i.boxQty}`, formula: `remainder/box ≥ ${s.amazon.roundQtyThreshold} → round up, else down`, value: r.qty },
  ];
  if (restricted) trace.push({ label: 'Restricted SKU', formula: 'excluded from recommendations until an authorised user lifts the restriction', value: true });
  return {
    sku: i.sku, dailyVelocity: v, coverForecast: forecast, fbaTotal: total, fbaSellable: sellable,
    plannedQty: i.plannedQty, inTransitQty: i.inTransitQty, required,
    recommendedQty: restricted ? 0 : r.qty, recommendedBoxes: restricted ? 0 : r.boxes, rawBoxes: r.rawBoxes,
    restricted, blockedReason: restricted ? 'Restricted SKU' : undefined, trace,
  };
}
