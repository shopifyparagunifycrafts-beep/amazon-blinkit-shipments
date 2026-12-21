import * as XLSX from 'xlsx';

/**
 * Pasted Blinkit portal export (tab separated, copied from the portal / a sheet) → an in-memory workbook that has the
 * same shape as the "Dispatched S.T.O" history sheet, so the normal Blinkit parser reads it unchanged.
 * Columns: A dispatch date · B expected · C created · D warehouse · E SKU · F STO · G item code · H HSN · I UPC · J description · K grammage ·
 * L–Q tax · R landing · S qty · T MRP · U total · V status · W reason · X short qty · Y appointment expiry · Z received qty.
 */

/** Minimal TSV reader: quoted cells may contain tabs / line breaks (a header such as "Warehouse\n" arrives that way). */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"' && cell === '') { q = true; continue; }
    if (c === '\t') { row.push(cell); cell = ''; continue; }
    if (c === '\r') continue;
    if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

/** "12/17/2026 18:32:08" (month first, as the portal writes it) → "2026-12-17". Anything else is returned untouched. */
export function usDateToIso(v: string): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(v.trim());
  if (!m) return v.trim();
  const mo = +m[1], d = +m[2], y = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return v.trim();
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const DATE_COLS = [0, 1, 2, 24];
export const PASTE_SHEET = 'Dispatched S.T.O';

/** Header / title rows pasted along with the data are dropped: a data row has a numeric STO in column F. */
export function pasteRows(text: string): { rows: (string | null)[][]; skipped: number } {
  const all = parseTsv(text);
  const out: (string | null)[][] = [];
  let skipped = 0;
  for (const r of all) {
    const sto = (r[5] ?? '').trim();
    if (!/^\d{6,}(\s|$)/.test(sto)) { skipped++; continue; }
    const cells = Array.from({ length: Math.max(r.length, 26) }, (_, i) => {
      const t = (r[i] ?? '').trim();
      if (t === '') return null;
      return DATE_COLS.includes(i) ? usDateToIso(t) : t;
    });
    out.push(cells);
  }
  return { rows: out, skipped };
}

export interface IdRow { upc: string | null; sku: string; itemCode: string | null }

/** ItemDataBase stub (UPC, SKU, item code) built from the identifiers the app already knows, so rows without a SKU cell still resolve. */
export function buildPasteWorkbook(rows: (string | null)[][], ids: IdRow[]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const head = Array.from({ length: 26 }, (_, i) => `col ${i + 1}`);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...rows]), PASTE_SHEET);
  const idb = [['UPC', 'SKU', 'Item code'], ...ids.map(i => [i.upc, i.sku, i.itemCode])];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(idb), 'ItemDataBase');
  return wb;
}
