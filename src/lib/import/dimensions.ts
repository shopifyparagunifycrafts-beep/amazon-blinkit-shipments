import type * as XLSX from 'xlsx';
import { normSku, toInt, toNum } from '../engine/normalize';
import { sheetRows, type Issue, type Row } from './common';

/** One SKU's carton size as written on the Blinkit workbook's ItemDataBase sheet. */
export interface SheetDim { row: number; sku: string; display: string; l: number | null; b: number | null; h: number | null; w: number | null; boxQty: number | null }

const at = (header: Row, names: string[], fallback: number, from = 0) => {
  const i = header.findIndex((c, k) => k >= from && typeof c === 'string' && names.includes(c.trim().toLowerCase()));
  return i >= 0 ? i : fallback;
};

/**
 * Reads the carton size block of the ItemDataBase sheet: SKU, BOX L / B / H (inches), BOX W (kg) and PKG (pieces per carton).
 * Several rows can carry the same SKU (one per UPC): the first row with a value wins, and a later row that disagrees is reported.
 * Only cached values are read — never formulas.
 */
export function parseDimensionSheet(wb: XLSX.WorkBook) {
  const issues: Issue[] = [];
  const rows = sheetRows(wb, 'ItemDataBase');
  if (!rows?.length) { issues.push({ severity: 'error', code: 'missing_sheet', sheet: 'ItemDataBase', message: 'The sheet “ItemDataBase” was not found in this file' }); return { rows: [] as SheetDim[], issues }; }
  const h = rows[0];
  // the sheet has two "SKU" columns (B and E); the second one sits right before the box sizes
  const cL = at(h, ['box l'], 5), cB = at(h, ['box b'], 6), cH = at(h, ['box h'], 7), cW = at(h, ['box w'], 8);
  let cSku = 4; h.forEach((c, k) => { if (k < cL && typeof c === 'string' && c.trim().toLowerCase() === 'sku') cSku = k; });   // the last "SKU" heading before BOX L
  const cPkg = at(h, ['pkg'], 11);
  const out = new Map<string, SheetDim>();
  rows.forEach((r, i) => {
    if (i === 0) return;
    const sku = normSku(r[cSku]); if (!sku) return;
    const d: SheetDim = { row: i + 1, sku, display: String(r[cSku]).trim(), l: toNum(r[cL]), b: toNum(r[cB]), h: toNum(r[cH]), w: toNum(r[cW]), boxQty: toInt(r[cPkg]) };
    const prev = out.get(sku);
    if (!prev) { out.set(sku, d); return; }
    if ((d.l !== null && prev.l !== null && d.l !== prev.l) || (d.b !== null && prev.b !== null && d.b !== prev.b) || (d.h !== null && prev.h !== null && d.h !== prev.h) || (d.w !== null && prev.w !== null && d.w !== prev.w))
      issues.push({ severity: 'warning', code: 'conflicting_rows', sheet: 'ItemDataBase', row: i + 1, message: `${sku} appears again with a different size — the first row (${prev.row}) is used` });
    prev.l ??= d.l; prev.b ??= d.b; prev.h ??= d.h; prev.w ??= d.w; prev.boxQty ??= d.boxQty;
  });
  for (const d of out.values()) {
    const bad = [d.l, d.b, d.h, d.w].some(v => v !== null && (v <= 0 || v > 10000)) || (d.boxQty !== null && (d.boxQty < 1 || d.boxQty > 100000));
    if (bad) { issues.push({ severity: 'warning', code: 'invalid_value', sheet: 'ItemDataBase', row: d.row, message: `${d.sku}: a size, weight or pieces-per-carton value is not valid — the SKU is skipped` }); out.delete(d.sku); }
    else if ([d.l, d.b, d.h].some(v => v === null) && [d.l, d.b, d.h].some(v => v !== null)) { issues.push({ severity: 'warning', code: 'partial_size', sheet: 'ItemDataBase', row: d.row, message: `${d.sku}: length, breadth and height are not all filled — the size is skipped` }); d.l = d.b = d.h = null; }
  }
  return { rows: [...out.values()], issues };
}
