import * as XLSX from 'xlsx';
import { readWorkbook, type Cell } from './common';
import { toNum } from '../engine/normalize';
import type { Mapping, PlannerKind } from './planner-kinds';
export type { Mapping, PlannerKind } from './planner-kinds';
export { KIND_FIELDS, KIND_LABEL, MAPPING_FIELDS } from './planner-kinds';

/**
 * Reads a simple "one row per SKU" Excel / CSV file (sales report or inventory report) for the Shipment Planner.
 * Headers are found by name, so the file may come straight from Amazon Seller Central or from a hand-made sheet.
 */
export interface Table { sheet: string; headerRow: number; headers: string[]; rows: Cell[][] }

const squash = (s: unknown) => String(s ?? '').replace(/[\s_]+/g, ' ').trim().toLowerCase();
const ID_SKU = ['sku', 'seller sku', 'seller-sku', 'merchant sku', 'msku', 'item sku', 'sku code', 'product sku', 'sku id', 'sellersku', 'sku name'];
const ID_ASIN = ['asin', 'child asin', '(child) asin', 'asin (child)', 'product asin'];
const ID_OTHER = ['upc', 'ean', 'barcode', 'item code', 'item id'];
const looksLikeHeader = (row: Cell[]) => row.some(c => { const t = squash(c); return ID_SKU.includes(t) || ID_ASIN.includes(t) || ID_OTHER.includes(t) || t === 'shipment id' || t === 'shipment'; });

/** Finds the sheet and header row. Throws a plain-language error when the file has no SKU/ASIN column. */
export function readTable(buf: Buffer): Table {
  let wb: XLSX.WorkBook;
  try { wb = readWorkbook(buf); } catch { throw new Error('That file could not be read. Use an Excel (.xlsx, .xls) or CSV file.'); }
  let best: Table | null = null;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const first = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r : 0;           // rows above the first used cell are not in the array
    const all = XLSX.utils.sheet_to_json<Cell[]>(ws, { header: 1, raw: true, defval: null, blankrows: true });
    const h = all.slice(0, 25).findIndex(looksLikeHeader);
    if (h < 0) continue;
    const t: Table = { sheet: name, headerRow: first + h + 1, headers: all[h].map(c => String(c ?? '').replace(/\s+/g, ' ').trim()), rows: all.slice(h + 1) };
    if (!best || t.rows.length > best.rows.length) best = t;
  }
  if (!best) throw new Error('No SKU or ASIN column was found. The first row of the table needs headings such as “SKU” and “Units”.');
  return best;
}

const first = (headers: string[], names: (string | RegExp)[]): number | null => {
  const h = headers.map(squash);
  for (const n of names) { const i = h.findIndex(x => (typeof n === 'string' ? x === n : n.test(x))); if (i >= 0) return i; }
  return null;
};
/** An appointment time from Excel (a time cell, a fraction of a day, or text like “2:30 PM”) as HH:MM, or null. */
export function toHHMM(c: Cell): string | null {
  const pad = (n: number) => String(n).padStart(2, '0');
  if (c instanceof Date) return Number.isNaN(c.getTime()) ? null : `${pad(c.getUTCHours())}:${pad(c.getUTCMinutes())}`;
  if (typeof c === 'number') { if (c < 0) return null; const mins = Math.round((c % 1) * 1440) % 1440; return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`; }
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(String(c ?? '').trim()); if (!m) return null;
  let h = Number(m[1]); const mi = Number(m[2]); const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
  return h < 24 && mi < 60 ? `${pad(h)}:${pad(mi)}` : null;
}
const win = (n: number) => new RegExp(`(^|[^0-9])${n}([^0-9]|$)`);

export function detectMapping(kind: PlannerKind, headers: string[], rows: Cell[][]): Mapping {
  const m: Mapping = { sku: null, asin: null, upc: null, value: null, v7: null, v15: null, v30: null, transit: null, fc: null, ref: null, date: null, time: null, box: null };
  m.sku = first(headers, ID_SKU); m.asin = first(headers, ID_ASIN); m.upc = first(headers, ID_OTHER);
  const used = new Set([m.sku, m.asin, m.upc]);
  const numericShare = (i: number) => { const s = rows.slice(0, 200).map(r => r[i]).filter(c => c !== null && c !== ''); return s.length ? s.filter(c => toNum(c) !== null).length / s.length : 0; };
  const firstNumeric = () => headers.findIndex((_, i) => !used.has(i) && numericShare(i) >= 0.8);
  if (kind === 'sales_all') {
    const w = (n: number) => first(headers, [new RegExp(`^(sales?|units?|qty|quantity)? ?(last )?${n} ?(d|day|days)( sales?| units?| qty)?$`), new RegExp(`^(last )?${n}( ?d| ?days?)`), new RegExp(`${n} ?(d|days?).*(sale|unit|qty)`), new RegExp(`(sale|unit|qty).*${n} ?(d|days?)`), win(n)]);
    m.v7 = w(7); m.v15 = w(15); m.v30 = w(30);
  } else if (kind === 'sales7' || kind === 'sales15' || kind === 'sales30') {
    const n = kind === 'sales7' ? 7 : kind === 'sales15' ? 15 : 30;
    m.value = first(headers, ['units', 'units sold', 'units ordered', 'ordered units', 'total units', 'net units', 'units shipped', 'shipped units', 'sales qty', 'sale qty', 'sales quantity', 'sold', 'quantity', 'qty', 'sales', 'orders', win(n)]);
    if (m.value === null || used.has(m.value)) m.value = firstNumeric();
  } else if (kind === 'inventory') {
    m.value = first(headers, ['sellable', 'ending warehouse balance', 'ending balance', 'fulfillable quantity', 'afn-fulfillable-quantity', 'available', 'on hand', 'on-hand', 'current stock', 'closing stock', 'fba stock', 'total stock', 'stock', 'inventory', 'balance', 'quantity', 'qty', 'units']);
    if (m.value === null || used.has(m.value)) m.value = firstNumeric();
    m.transit = first(headers, ['in transit between fcs', 'in transit between fc', 'in-transit', 'in transit', 'inbound', 'afn-inbound-shipped-quantity', 'inbound shipped']);
    m.fc = first(headers, ['fc', 'fc code', 'fulfillment center', 'fulfilment center', 'fulfillment center id', 'warehouse code', 'warehouse', 'location']);
  } else if (kind === 'shipments') {
    m.ref = first(headers, ['shipment id', 'shipment', 'shipment no', 'shipment number', 'fba shipment id', 'shipment ref', 'id']);
    m.value = first(headers, ['qty', 'quantity', 'units', 'shipment qty', 'qty to ship', 'shipped qty', 'adjusted qty']);
    m.date = first(headers, ['appointment date', 'appointment', 'date', 'delivery date', 'appt date']);
    m.time = first(headers, ['appointment time', 'appt time', 'time', 'slot', 'appointment slot']);
    m.box = first(headers, ['boxes', 'box', 'box qty', 'cartons', 'adjusted box qty']);
    if (m.value === null) m.value = firstNumeric();
  }
  return m;
}

export interface Rec { rowNo: number; sku: string | null; asin: string | null; upc: string | null; value: number | null; v7: number | null; v15: number | null; v30: number | null; transit: number | null; fc: string | null;
  ref: string | null; date: Cell; time: Cell; box: number | null }
export interface Bad { rowNo: number; reason: string }

/** Raw records from the chosen columns. Blank rows are skipped; text where a number is expected is reported, never turned into 0. */
export function extract(kind: PlannerKind, t: Table, m: Mapping): { recs: Rec[]; bad: Bad[] } {
  const recs: Rec[] = []; const bad: Bad[] = [];
  const txt = (r: Cell[], i: number | null) => { if (i === null) return null; const c = r[i]; if (c === null || c === undefined) return null; const s = String(typeof c === 'number' && Number.isInteger(c) ? c.toFixed(0) : c).replace(/\s+/g, ' ').trim(); return s === '' ? null : s; };
  const num = (r: Cell[], i: number | null, label: string, rowNo: number): number | null | 'bad' => {
    if (i === null) return null; const c = r[i]; if (c === null || c === undefined || c === '') return null;
    const n = toNum(c); if (n === null) { bad.push({ rowNo, reason: `${label} “${String(c).slice(0, 20)}” is not a number` }); return 'bad'; }
    if (n < 0) { bad.push({ rowNo, reason: `${label} is negative (${n})` }); return 'bad'; }
    return n;
  };
  t.rows.forEach((r, k) => {
    const rowNo = t.headerRow + 1 + k;
    if (r.every(c => c === null || c === '' || (typeof c === 'string' && !c.trim()))) return;
    const sku = txt(r, m.sku), asin = txt(r, m.asin), upc = txt(r, m.upc);
    if (!sku && !asin && !upc) { bad.push({ rowNo, reason: 'no SKU / ASIN on this row' }); return; }
    const v = num(r, m.value, 'Quantity', rowNo), v7 = num(r, m.v7, '7-day sales', rowNo), v15 = num(r, m.v15, '15-day sales', rowNo), v30 = num(r, m.v30, '30-day sales', rowNo), tr = num(r, m.transit, 'In transit', rowNo), bx = num(r, m.box, 'Boxes', rowNo);
    if ([v, v7, v15, v30, tr, bx].includes('bad')) return;
    recs.push({ rowNo, sku, asin, upc, value: v as number | null, v7: v7 as number | null, v15: v15 as number | null, v30: v30 as number | null, transit: tr as number | null, fc: txt(r, m.fc), ref: txt(r, m.ref), date: m.date === null ? null : r[m.date], time: m.time === null ? null : r[m.time], box: bx as number | null });
  });
  return { recs, bad };
}
