import type { Settings } from './settings';
import type { TraceStep } from './amazon';

export type Priority = 'Critical' | 'Urgent' | 'Normal' | 'No Action';

export interface PlanningProduct {
  productId: string; sku: string; name: string | null; upc: string | null;
  boxQty: number; moq: number | null; safetyStockQty: number | null; minStockLevel: number | null;
  mfgLeadTimeDays: number | null; supplierLeadTimeDays: number | null;
  sourcing: 'manufacture' | 'purchase' | 'both';
  unitCost: number | null; landingRate: number | null; mrp: number | null;
}

export interface PlanningInput {
  product: PlanningProduct;
  amazon: {
    restricted: boolean;
    dailyVelocity: number;
    immediateRequirement: number;   // from amazonReplenishment at cover_days (>=0, 0 if restricted)
    fbaSellable: number; inTransit: number; planned: number;
    plannedQty: number;
  };
  blinkit: {
    openOutstanding: number;        // undispatched qty on open STO lines
    inTransit: number;              // dispatched, not delivered
    dailyVelocity: number;          // blended dispatch rate
  };
  other: { fixedQty: number; dailyRate: number };
  /** latest Amazon sales snapshot, for display */
  sales?: { s7: number; s15: number; s30: number };
  stock: { fg: number; manualReserved: number; amazonPlannedQty: number; recorded: boolean };
  incoming: { openMo: number; openPo: number };
}

export interface PlanningResult {
  productId: string; sku: string;
  amazonRequirement: number; blinkitRequirement: number; otherRequirement: number;
  grossRequirement: number;
  fgStock: number; reservedStock: number; availableStock: number;
  confirmedIncoming: number; netAvailable: number;
  amazonInTransit: number; blinkitInTransit: number;
  dailyDemand: number; projectedDemand: number; safetyStock: number;
  leadTimeDays: number; horizonDays: number; coverDays: number | null;
  netRequirement: number;
  recommendedQty: number; recommendedPurchase: number; recommendedManufacture: number;
  estValue: number | null; valuationNote: string;
  priority: Priority; overstock: boolean; stockRecorded: boolean;
  trace: TraceStep[];
}

const EPS = 1e-9;
const ceilTo = (q: number, m: number) => (m > 1 ? Math.ceil(q / m - EPS) * m : Math.ceil(q - EPS));

/**
 * Consolidated factory requirement for one SKU.
 *
 *  Immediate  = what must leave the factory now (Amazon replenishment at cover days + open Blinkit STOs)
 *  Projected  = immediate + forecast demand over the horizon that is NOT already covered by channel stock
 *  NetAvail   = FG stock − reserved + confirmed incoming        (Amazon FBA / Blinkit stock are NOT factory stock)
 *  NetReq     = Projected + Safety − NetAvail
 *  Recommended= max(0, NetReq), lifted to MOQ, rounded up to box multiple
 *
 * No double counting:
 *  • Amazon planned (undispatched) lines are netted out of NEW Amazon replenishment and counted once as requirement
 *    (the units are still in the factory and have to be dispatched), so they are not also held as reserved FG.
 *  • Dispatched / delivered lines have already left FG (ledger outward) so they appear in neither demand nor stock.
 *  • Cancelled lines appear nowhere.
 */
export function planSku(inp: PlanningInput, s: Settings): PlanningResult {
  const p = inp.product;
  const trace: TraceStep[] = [];
  const t = (label: string, formula: string, value: number | string | boolean) => { trace.push({ label, formula, value }); return value; };

  // lead time & horizon
  const lead = (p.sourcing === 'purchase'
    ? (p.supplierLeadTimeDays ?? s.planning.defaultSupplierLeadTimeDays)
    : (p.mfgLeadTimeDays ?? s.planning.defaultMfgLeadTimeDays));
  const horizon = Math.max(s.planning.forecastDays, lead);
  t('Lead time (days)', `${p.sourcing === 'purchase' ? 'supplier' : 'manufacturing'} lead time (SKU value or default)`, lead);
  t('Planning horizon (days)', 'max(forecast period, lead time)', horizon);

  // --- demand --------------------------------------------------------
  // shipments planned but not dispatched still have to leave the factory, exactly like open Blinkit STO lines
  const aPending = s.planning.countPendingAmazonAsReserved ? Math.max(0, inp.stock.amazonPlannedQty) : 0;
  const aNew = inp.amazon.restricted ? 0 : Math.max(0, inp.amazon.immediateRequirement);
  const aImm = aPending + aNew;
  const bImm = Math.max(0, inp.blinkit.openOutstanding);
  const oImm = Math.max(0, inp.other.fixedQty);
  const gross = aImm + bImm + oImm;
  t('Amazon planned, not dispatched', 'units on planned shipments that have not left yet', aPending);
  t('Amazon new replenishment', `Amazon replenishment at ${s.amazon.coverDays}-day cover, after FBA, in transit and planned${inp.amazon.restricted ? ' (restricted → 0)' : ''}`, aNew);
  t('Amazon immediate requirement', 'planned not dispatched + new replenishment', aImm);
  t('Blinkit immediate requirement', 'open STO lines: required − dispatched', bImm);
  t('Other channel requirement', 'manual override (fixed qty)', oImm);
  t('Total gross requirement', 'Amazon + Blinkit + other (immediate)', gross);

  const aHorizon = aPending + (inp.amazon.restricted ? 0
    : Math.max(aNew, inp.amazon.dailyVelocity * horizon - inp.amazon.fbaSellable - inp.amazon.inTransit - inp.amazon.planned));
  const bHorizon = Math.max(bImm, inp.blinkit.dailyVelocity * horizon - (s.blinkit.subtractInTransitFromForecast ? inp.blinkit.inTransit : 0));
  const oHorizon = oImm + inp.other.dailyRate * horizon;
  const projected = aHorizon + bHorizon + oHorizon;
  t('Amazon demand over horizon', `planned not dispatched + max(new replenishment, velocity×${horizon} − FBA − in transit − planned)`, aHorizon);
  t('Blinkit demand over horizon', `max(immediate, velocity×${horizon}${s.blinkit.subtractInTransitFromForecast ? ' − in transit' : ''})`, bHorizon);
  t('Other channel demand over horizon', 'fixed + daily rate × horizon', oHorizon);
  t('Projected demand', 'sum of the three channel demands over the horizon', projected);

  const dailyDemand = (inp.amazon.restricted ? 0 : inp.amazon.dailyVelocity) + inp.blinkit.dailyVelocity + inp.other.dailyRate;

  // --- stock ---------------------------------------------------------
  const reserved = inp.stock.manualReserved;   // Amazon planned units are counted in the requirement above, not reserved as well
  const available = inp.stock.fg - reserved;
  const incoming = Math.max(0, inp.incoming.openMo) + Math.max(0, inp.incoming.openPo);
  const netAvail = available + incoming;
  t('Finished goods stock', inp.stock.recorded ? 'factory warehouse on-hand (ledger)' : 'NO STOCK RECORD for this SKU — assumed 0, enter opening stock', inp.stock.fg);
  t('Reserved stock', 'manual reservations', reserved);
  t('Available stock', 'FG − reserved', available);
  t('Confirmed incoming', 'open manufacturing + purchase orders (ordered − received)', incoming);
  t('Net available stock', 'available + confirmed incoming', netAvail);

  // --- safety --------------------------------------------------------
  const sDays = s.planning.safetyDays * dailyDemand;
  const sFixed = p.safetyStockQty ?? 0;
  const safetyBase = s.planning.safetyMode === 'days' ? sDays : s.planning.safetyMode === 'fixed' ? sFixed : Math.max(sDays, sFixed);
  const safety = Math.max(safetyBase, p.minStockLevel ?? 0);
  t('Safety stock', `${s.planning.safetyMode}: ${s.planning.safetyDays}d×demand=${sDays.toFixed(1)}, SKU fixed=${sFixed}, min level=${p.minStockLevel ?? 0}`, safety);

  // --- requirement ---------------------------------------------------
  const net = projected + safety - netAvail;
  t('Net requirement', 'projected demand + safety − net available', net);
  let rec = Math.max(0, net);
  const moq = p.moq ?? s.planning.defaultMoq;
  if (rec > EPS && moq > 0 && rec < moq) { rec = moq; t('MOQ applied', `raised to minimum order quantity ${moq}`, rec); }
  if (rec > EPS && s.planning.roundToBox) { rec = ceilTo(rec, p.boxQty); t('Rounded up to box multiple', `box = ${p.boxQty}`, rec); }
  else rec = rec > EPS ? Math.ceil(rec - EPS) : 0;
  t('Recommended quantity', 'max(0, net requirement) → MOQ → box multiple', rec);

  const purchase = p.sourcing === 'purchase' ? rec : 0;
  const manufacture = rec - purchase;

  // --- value ---------------------------------------------------------
  const basis = s.planning.valuationBasis;
  const unit = basis === 'unit_cost' ? p.unitCost : basis === 'mrp' ? p.mrp : p.landingRate;
  const fallback = unit ?? p.unitCost ?? p.landingRate;
  const estValue = fallback == null ? null : rec * fallback;
  const valuationNote = fallback == null ? 'no price data' : unit == null ? `fallback price used (no ${basis})` : basis === 'unit_cost' ? 'at unit cost' : `at ${basis.replace('_', ' ')} (not cost)`;

  // --- priority ------------------------------------------------------
  const free = netAvail - aPending;             // stock not already promised to a planned shipment
  const coverDays = dailyDemand > EPS ? free / dailyDemand : null;
  let priority: Priority;
  if (rec <= 0) priority = 'No Action';
  else if (gross > netAvail + EPS || (coverDays !== null && coverDays < s.planning.criticalCoverDays)) priority = 'Critical';
  else if (coverDays !== null && coverDays < lead + s.planning.urgentBufferDays) priority = 'Urgent';
  else priority = 'Normal';
  const overstock = free > 0 && (dailyDemand <= EPS ? true : (coverDays as number) > s.planning.overstockDays);
  t('Priority', `Critical: immediate demand > net stock or cover < ${s.planning.criticalCoverDays}d; Urgent: cover < lead ${lead}d + ${s.planning.urgentBufferDays}d`, priority);

  return {
    productId: p.productId, sku: p.sku,
    amazonRequirement: aImm, blinkitRequirement: bImm, otherRequirement: oImm, grossRequirement: gross,
    fgStock: inp.stock.fg, reservedStock: reserved, availableStock: available,
    confirmedIncoming: incoming, netAvailable: netAvail,
    amazonInTransit: inp.amazon.inTransit, blinkitInTransit: inp.blinkit.inTransit,
    dailyDemand, projectedDemand: projected, safetyStock: safety,
    leadTimeDays: lead, horizonDays: horizon, coverDays,
    netRequirement: net, recommendedQty: rec, recommendedPurchase: purchase, recommendedManufacture: manufacture,
    estValue, valuationNote, priority, overstock, stockRecorded: inp.stock.recorded, trace,
  };
}
