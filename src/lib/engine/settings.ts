/**
 * Planning settings. Every number that was hard-coded in the Excel files lives here and is editable
 * (Settings page → planning_settings table). Defaults reproduce the spreadsheets exactly.
 */
export interface Settings {
  velocity: { w7: number; w15: number; w30: number };
  amazon: {
    coverDays: number;
    excludedFcCodes: string[];
    roundQtyThreshold: number;   // Excel "Adjust Qty": 0.3
    roundBoxThreshold: number;   // Excel "Adjusted Box Qty": 0.2
  };
  blinkit: {
    lowStockBuffer: number;
    pendingAlertDays: number;
    undeliveredAlertDays: number;
    staleAfterDays: number;
    blankStatusCountsAsRequired: boolean;
    subtractInTransitFromForecast: boolean;
  };
  planning: {
    forecastDays: number;
    safetyDays: number;
    safetyMode: 'days' | 'fixed' | 'max';
    defaultMfgLeadTimeDays: number;
    defaultSupplierLeadTimeDays: number;
    defaultMoq: number;
    roundToBox: boolean;
    criticalCoverDays: number;
    urgentBufferDays: number;
    overstockDays: number;
    valuationBasis: 'unit_cost' | 'landing_rate' | 'mrp';
    countPendingAmazonAsReserved: boolean;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  velocity: { w7: 0.4, w15: 0.4, w30: 0.2 },
  amazon: { coverDays: 30, excludedFcCodes: ['RNFY'], roundQtyThreshold: 0.3, roundBoxThreshold: 0.2 },
  blinkit: {
    lowStockBuffer: 100, pendingAlertDays: 7, undeliveredAlertDays: 15, staleAfterDays: 30,
    blankStatusCountsAsRequired: true, subtractInTransitFromForecast: true,
  },
  planning: {
    forecastDays: 60, safetyDays: 7, safetyMode: 'max',
    defaultMfgLeadTimeDays: 15, defaultSupplierLeadTimeDays: 15, defaultMoq: 0,
    roundToBox: true, criticalCoverDays: 7, urgentBufferDays: 7, overstockDays: 120,
    valuationBasis: 'landing_rate', countPendingAmazonAsReserved: true,
  },
};

/** Map of planning_settings rows (key → JSON value) onto the typed object. Unknown keys are ignored. */
export function settingsFromRows(rows: { key: string; value: unknown }[]): Settings {
  const s: Settings = structuredClone(DEFAULT_SETTINGS);
  const m = new Map(rows.map(r => [r.key, r.value]));
  const num = (k: string, d: number) => { const v = m.get(k); const n = typeof v === 'string' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : d; };
  const bool = (k: string, d: boolean) => { const v = m.get(k); return typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : d; };
  const str = <T extends string>(k: string, d: T, allowed: readonly T[]) => { const v = m.get(k); return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : d; };

  s.velocity.w7 = num('velocity.weight_7d', s.velocity.w7);
  s.velocity.w15 = num('velocity.weight_15d', s.velocity.w15);
  s.velocity.w30 = num('velocity.weight_30d', s.velocity.w30);
  s.amazon.coverDays = num('amazon.cover_days', s.amazon.coverDays);
  const fc = m.get('amazon.excluded_fc_codes');
  if (Array.isArray(fc)) s.amazon.excludedFcCodes = fc.map(x => String(x).toUpperCase());
  s.amazon.roundQtyThreshold = num('amazon.round_qty_threshold', s.amazon.roundQtyThreshold);
  s.amazon.roundBoxThreshold = num('amazon.round_box_threshold', s.amazon.roundBoxThreshold);
  s.blinkit.lowStockBuffer = num('blinkit.low_stock_buffer', s.blinkit.lowStockBuffer);
  s.blinkit.pendingAlertDays = num('blinkit.pending_alert_days', s.blinkit.pendingAlertDays);
  s.blinkit.undeliveredAlertDays = num('blinkit.undelivered_alert_days', s.blinkit.undeliveredAlertDays);
  s.blinkit.staleAfterDays = num('blinkit.stale_after_days', s.blinkit.staleAfterDays);
  s.blinkit.blankStatusCountsAsRequired = bool('blinkit.blank_status_counts_as_required', s.blinkit.blankStatusCountsAsRequired);
  s.blinkit.subtractInTransitFromForecast = bool('blinkit.subtract_in_transit_from_forecast', s.blinkit.subtractInTransitFromForecast);
  s.planning.forecastDays = num('planning.forecast_days', s.planning.forecastDays);
  s.planning.safetyDays = num('planning.safety_days', s.planning.safetyDays);
  s.planning.safetyMode = str('planning.safety_mode', s.planning.safetyMode, ['days', 'fixed', 'max'] as const);
  s.planning.defaultMfgLeadTimeDays = num('planning.default_mfg_lead_time_days', s.planning.defaultMfgLeadTimeDays);
  s.planning.defaultSupplierLeadTimeDays = num('planning.default_supplier_lead_time_days', s.planning.defaultSupplierLeadTimeDays);
  s.planning.defaultMoq = num('planning.default_moq', s.planning.defaultMoq);
  s.planning.roundToBox = bool('planning.round_to_box', s.planning.roundToBox);
  s.planning.criticalCoverDays = num('planning.critical_cover_days', s.planning.criticalCoverDays);
  s.planning.urgentBufferDays = num('planning.urgent_buffer_days', s.planning.urgentBufferDays);
  s.planning.overstockDays = num('planning.overstock_days', s.planning.overstockDays);
  s.planning.valuationBasis = str('planning.valuation_basis', s.planning.valuationBasis, ['unit_cost', 'landing_rate', 'mrp'] as const);
  s.planning.countPendingAmazonAsReserved = bool('planning.count_pending_amazon_as_reserved', s.planning.countPendingAmazonAsReserved);
  return s;
}

/** Validate before saving. Returns a list of problems (empty = ok). */
export function validateSettings(s: Settings): string[] {
  const errs: string[] = [];
  const { w7, w15, w30 } = s.velocity;
  if ([w7, w15, w30].some(w => w < 0)) errs.push('Demand weights cannot be negative.');
  if (Math.abs(w7 + w15 + w30 - 1) > 1e-6) errs.push(`Demand weights must add up to 1 (currently ${(w7 + w15 + w30).toFixed(3)}).`);
  if (s.amazon.coverDays <= 0) errs.push('Amazon cover days must be positive.');
  if (s.planning.forecastDays <= 0) errs.push('Forecast period must be positive.');
  for (const t of [s.amazon.roundQtyThreshold, s.amazon.roundBoxThreshold]) if (t < 0 || t > 1) errs.push('Rounding thresholds must be between 0 and 1.');
  return errs;
}
