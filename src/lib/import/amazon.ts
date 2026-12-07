import type * as XLSX from 'xlsx';
import { amazonLineStatus, cleanText, normId, normSku, toDate, toInt, toNum, type LineStatus } from '../engine/normalize';
import { blank, findSheet, mapByHeader, rowHash, sheetRows, toRaw, type ColumnMapping, type Issue, type RawRecord, type Row } from './common';

export interface AmazonProductDraft { sku: string; displaySku: string; asin: string | null; hsn: string | null; gstPercent: number | null; boxQty: number | null; amazonPrice: number | null; declaredValue: number | null }
export interface AmazonShipmentItemDraft { sku: string; qty: number; boxQty: number | null; status: LineStatus; dispatchDate: string | null; deliveredDate: string | null; conflict?: string; hash: string; row: number }
export interface AmazonShipmentDraft { ref: string; appointmentDate: string | null; appointmentTime: string | null; items: AmazonShipmentItemDraft[] }
export interface ParsedAmazon {
  products: AmazonProductDraft[];
  restrictedSkus: string[];
  sales: { sku: string; s7: number; s15: number; s30: number }[];
  fba: { sku: string; fc: string; inTransit: number; ending: number }[];
  shipments: AmazonShipmentDraft[];
  issues: Issue[];
  raw: RawRecord[];
  stats: Record<string, number>;
}

/** Default mappings; the Import Center lets the user override any of these before confirming. */
export const AMAZON_DEFAULT_MAPPINGS = {
  'DED3 - Data': { ref: 0, apptDate: 1, apptTime: 2, sku: 3, qty: 4, boxQty: 5, dispatchedStatus: 6, dispatchDate: 7, deliveredStatus: 8 },
  'Inventory': { sku: 0, inTransit: 1, ending: 2, fc: 3 },
  'Daily Velocity': { sku: 0, s7: 1, s15: 2, s30: 3 },
  'BOX FEB UPDATED': { asin: 0, sku: 1, price: 2, declared: 3, hsn: 4, gst: 5, box: 6 },
  'MAIN.1': { asin: 0, sku: 1 },
  'Restricted  SKU': { sku: 0, flag: 1 },
} as const satisfies Record<string, ColumnMapping>;

export function parseAmazonWorkbook(wb: XLSX.WorkBook, override: Partial<Record<keyof typeof AMAZON_DEFAULT_MAPPINGS, ColumnMapping>> = {}): ParsedAmazon {
  const issues: Issue[] = [];
  const raw: RawRecord[] = [];
  const stats: Record<string, number> = {};
  const M = (k: keyof typeof AMAZON_DEFAULT_MAPPINGS): ColumnMapping => ({ ...AMAZON_DEFAULT_MAPPINGS[k], ...(override[k] ?? {}) });
  const need = (name: string) => { const r = sheetRows(wb, name); if (!r) issues.push({ severity: 'error', code: 'missing_sheet', sheet: name, message: `Sheet "${name}" not found in workbook` }); return r; };
  const keep = (sheet: string, rowNo: number, r: Row, outcome: string, message?: string) =>
    raw.push({ sheet, rowNo, hash: rowHash(sheet, r), raw: toRaw(r), outcome, message });

  // --- products: BOX FEB UPDATED (cost/packing master) + MAIN.1 (ASIN↔SKU) -----
  const products = new Map<string, AmazonProductDraft>();
  const upsert = (sku: string, display: string, patch: Partial<AmazonProductDraft>) => {
    const cur = products.get(sku) ?? { sku, displaySku: display, asin: null, hsn: null, gstPercent: null, boxQty: null, amazonPrice: null, declaredValue: null };
    for (const [k, v] of Object.entries(patch)) if (v !== null && v !== undefined && (cur as any)[k] == null) (cur as any)[k] = v;
    products.set(sku, cur);
  };
  const asinOwner = new Map<string, string>();
  const noteAsin = (asin: string | null, sku: string, sheet: string, row: number) => {
    if (!asin) return;
    const prev = asinOwner.get(asin);
    if (prev && prev !== sku) issues.push({ severity: 'warning', code: 'identifier_conflict', sheet, row, message: `ASIN ${asin} is linked to both ${prev} and ${sku}` });
    else asinOwner.set(asin, sku);
  };

  const box = need('BOX FEB UPDATED');
  if (box) {
    const m = M('BOX FEB UPDATED'); const seen = new Set<string>();
    box.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const sku = normSku(r[m.sku]); if (!sku) { issues.push({ severity: 'warning', code: 'missing_sku', sheet: 'BOX FEB UPDATED', row: i + 1, message: 'Row has no SKU' }); keep('BOX FEB UPDATED', i + 1, r, 'error', 'missing SKU'); return; }
      const dup = seen.has(sku); seen.add(sku);
      const asin = cleanText(r[m.asin]);
      if (dup) issues.push({ severity: 'warning', code: 'duplicate_sku', sheet: 'BOX FEB UPDATED', row: i + 1, message: `SKU ${sku} appears more than once; first occurrence kept` });
      const bq = toInt(r[m.box]);
      if (bq !== null && bq <= 0) issues.push({ severity: 'warning', code: 'invalid_quantity', sheet: 'BOX FEB UPDATED', row: i + 1, message: `Box quantity ${bq} for ${sku} is not positive` });
      upsert(sku, String(r[m.sku]).trim(), { asin, hsn: normId(r[m.hsn]), gstPercent: toNum(r[m.gst]), boxQty: bq && bq > 0 ? bq : null, amazonPrice: toNum(r[m.price]), declaredValue: toNum(r[m.declared]) });
      noteAsin(asin, sku, 'BOX FEB UPDATED', i + 1);
      keep('BOX FEB UPDATED', i + 1, r, dup ? 'duplicate' : 'inserted');
    });
  }
  const main = need('MAIN.1');
  if (main) {
    const m = M('MAIN.1');
    main.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const sku = normSku(r[m.sku]); if (!sku) return;
      const asin = cleanText(r[m.asin]);
      upsert(sku, String(r[m.sku]).trim(), { asin });
      noteAsin(asin, sku, 'MAIN.1', i + 1);
    });
    stats.main_skus = [...products.keys()].length;
  }

  // --- restricted SKUs ---------------------------------------------------
  const restrictedSkus: string[] = [];
  const rs = need('Restricted  SKU');
  if (rs) {
    const m = M('Restricted  SKU');
    rs.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const sku = normSku(r[m.sku]); if (!sku) return;
      if (restrictedSkus.includes(sku)) { issues.push({ severity: 'info', code: 'duplicate_sku', sheet: 'Restricted  SKU', row: i + 1, message: `${sku} is listed more than once in the restricted list` }); keep('Restricted  SKU', i + 1, r, 'duplicate'); return; }
      restrictedSkus.push(sku);
      if (!products.has(sku)) issues.push({ severity: 'warning', code: 'unmapped_sku', sheet: 'Restricted  SKU', row: i + 1, message: `Restricted SKU ${sku} is not in the Amazon product list; a product record will be created` });
      keep('Restricted  SKU', i + 1, r, 'inserted');
    });
  }

  // --- sales (Daily Velocity cols A–D only; E–H are formulas we recompute) ----
  const sales: ParsedAmazon['sales'] = [];
  const dv = need('Daily Velocity');
  if (dv) {
    const m = M('Daily Velocity'); const seen = new Set<string>();
    dv.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const sku = normSku(r[m.sku]); if (!sku) return;
      const s7 = toNum(r[m.s7]), s15 = toNum(r[m.s15]), s30 = toNum(r[m.s30]);
      if (s7 === null || s15 === null || s30 === null || s7 < 0 || s15 < 0 || s30 < 0) {
        issues.push({ severity: 'error', code: 'invalid_quantity', sheet: 'Daily Velocity', row: i + 1, message: `Sales for ${sku} are missing/negative (${r[m.s7]}, ${r[m.s15]}, ${r[m.s30]})` });
        keep('Daily Velocity', i + 1, r, 'error', 'invalid sales'); return;
      }
      if (seen.has(sku)) { issues.push({ severity: 'warning', code: 'duplicate_sku', sheet: 'Daily Velocity', row: i + 1, message: `Duplicate velocity row for ${sku}` }); keep('Daily Velocity', i + 1, r, 'duplicate'); return; }
      seen.add(sku);
      sales.push({ sku, s7, s15, s30 });
      if (!products.has(sku)) issues.push({ severity: 'warning', code: 'unmapped_sku', sheet: 'Daily Velocity', row: i + 1, message: `Sales row for ${sku} has no product; one will be created` });
      keep('Daily Velocity', i + 1, r, 'inserted');
    });
  }

  // --- FBA inventory snapshot ---------------------------------------------
  const fba: ParsedAmazon['fba'] = [];
  const inv = need('Inventory');
  if (inv) {
    const m = M('Inventory'); const seen = new Set<string>();
    inv.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const sku = normSku(r[m.sku]); const fc = cleanText(r[m.fc])?.toUpperCase();
      if (!sku || !fc) { issues.push({ severity: 'error', code: 'missing_sku', sheet: 'Inventory', row: i + 1, message: 'Inventory row missing SKU or location' }); keep('Inventory', i + 1, r, 'error'); return; }
      const t = toInt(r[m.inTransit]) ?? 0, e = toInt(r[m.ending]) ?? 0;
      if (t < 0 || e < 0) issues.push({ severity: 'warning', code: 'invalid_quantity', sheet: 'Inventory', row: i + 1, message: `Negative stock for ${sku} at ${fc}` });
      const k = sku + '|' + fc;
      if (seen.has(k)) { issues.push({ severity: 'warning', code: 'duplicate_line', sheet: 'Inventory', row: i + 1, message: `Duplicate stock row ${sku} @ ${fc}; quantities summed` }); const ex = fba.find(x => x.sku === sku && x.fc === fc)!; ex.inTransit += t; ex.ending += e; keep('Inventory', i + 1, r, 'duplicate'); return; }
      seen.add(k); fba.push({ sku, fc, inTransit: t, ending: e });
      if (!products.has(sku)) issues.push({ severity: 'warning', code: 'unmapped_sku', sheet: 'Inventory', row: i + 1, message: `Stock row for ${sku} has no product; one will be created` });
      keep('Inventory', i + 1, r, 'inserted');
    });
  }

  // --- shipment lines: DED3 - Data -----------------------------------------
  const shipMap = new Map<string, AmazonShipmentDraft>();
  const ded = need('DED3 - Data');
  if (ded) {
    const m = M('DED3 - Data'); const seen = new Map<string, AmazonShipmentItemDraft>();
    ded.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const ref = cleanText(r[m.ref]); const sku = normSku(r[m.sku]);
      if (!ref || !sku) { issues.push({ severity: 'error', code: 'missing_sku', sheet: 'DED3 - Data', row: i + 1, message: 'Shipment line missing shipment ID or SKU' }); keep('DED3 - Data', i + 1, r, 'error'); return; }
      const qty = toInt(r[m.qty]);
      if (qty === null || qty < 0) { issues.push({ severity: 'error', code: 'invalid_quantity', sheet: 'DED3 - Data', row: i + 1, message: `Invalid quantity "${r[m.qty]}" for ${sku} in ${ref}` }); keep('DED3 - Data', i + 1, r, 'error'); return; }
      const appt = toDate(r[m.apptDate]);
      if (r[m.apptDate] != null && r[m.apptDate] !== '' && !appt) issues.push({ severity: 'warning', code: 'invalid_date', sheet: 'DED3 - Data', row: i + 1, message: `Unreadable appointment date "${r[m.apptDate]}"` });
      const st = amazonLineStatus(r[m.dispatchedStatus], r[m.deliveredStatus]);
      if (st.conflict) issues.push({ severity: 'warning', code: 'conflicting_status', sheet: 'DED3 - Data', row: i + 1, message: `${ref} / ${sku}: ${st.conflict}` });
      const item: AmazonShipmentItemDraft = { sku, qty, boxQty: toInt(r[m.boxQty]), status: st.status, dispatchDate: toDate(r[m.dispatchDate]), deliveredDate: null, conflict: st.conflict, hash: rowHash('DED3 - Data', r), row: i + 1 };
      const k = ref + '|' + sku;
      if (seen.has(k)) {
        const prev = seen.get(k)!;
        issues.push({ severity: 'warning', code: 'duplicate_line', sheet: 'DED3 - Data', row: i + 1, message: `${ref} / ${sku} repeated (first at row ${prev.row}); ${prev.qty === qty ? 'same quantity — ignored' : `different quantity (${prev.qty} vs ${qty}) — first kept, needs review`}` });
        keep('DED3 - Data', i + 1, r, 'duplicate'); return;
      }
      seen.set(k, item);
      let sh = shipMap.get(ref);
      if (!sh) { sh = { ref, appointmentDate: appt, appointmentTime: cleanText(r[m.apptTime]), items: [] }; shipMap.set(ref, sh); }
      sh.items.push(item);
      if (!products.has(sku)) issues.push({ severity: 'warning', code: 'unmapped_sku', sheet: 'DED3 - Data', row: i + 1, message: `Shipment SKU ${sku} is not in the product list; a product record will be created` });
      keep('DED3 - Data', i + 1, r, 'inserted');
    });
  }
  // The wide "DED3 Shipments 26-07" sheet is a working copy; it is preserved but NOT imported as live data.
  if (findSheet(wb, 'DED3 Shipments 26-07')) issues.push({ severity: 'info', code: 'sheet_skipped', sheet: 'DED3 Shipments 26-07', message: 'Draft/working layout (only part of it exists in DED3 - Data). Not imported as live data.' });

  const shipments = [...shipMap.values()];
  stats.products = products.size; stats.restricted = restrictedSkus.length; stats.sales = sales.length; stats.fba_rows = fba.length;
  stats.shipments = shipments.length; stats.shipment_lines = shipments.reduce((a, s) => a + s.items.length, 0);
  return { products: [...products.values()], restrictedSkus, sales, fba, shipments, issues, raw, stats };
}
