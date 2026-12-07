import * as XLSX from 'xlsx';
import { createHash } from 'node:crypto';

export type Cell = string | number | boolean | Date | null;
export type Row = Cell[];

export interface Issue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  sheet: string;
  row?: number;           // 1-based Excel row
  message: string;
}

export interface RawRecord { sheet: string; rowNo: number; hash: string; raw: unknown[]; outcome: string; message?: string }

export function readWorkbook(buf: Buffer | ArrayBuffer | Uint8Array): XLSX.WorkBook {
  // cellFormula:false → we only ever import cached VALUES, never formulas or formula errors.
  return XLSX.read(buf, { type: 'buffer', cellDates: true, cellFormula: false, cellNF: false, cellStyles: false });
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export function findSheet(wb: XLSX.WorkBook, name: string): string | null {
  const t = squash(name);
  return wb.SheetNames.find(n => squash(n) === t) ?? null;
}

export function sheetRows(wb: XLSX.WorkBook, name: string): Row[] | null {
  const real = findSheet(wb, name);
  if (!real) return null;
  const rows = XLSX.utils.sheet_to_json<Row>(wb.Sheets[real], { header: 1, raw: true, defval: null, blankrows: true });
  return rows;
}

export function sheetInfo(wb: XLSX.WorkBook) {
  return wb.SheetNames.map(n => {
    const ws = wb.Sheets[n];
    const ref = ws['!ref'];
    const rows = ref ? XLSX.utils.decode_range(ref).e.r + 1 : 0;
    const hidden = (wb.Workbook?.Sheets?.find(s => s.name === n)?.Hidden ?? 0) > 0;
    return { name: n, rows, hidden };
  });
}

export function sha256(buf: Uint8Array | Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function jsonCell(c: Cell) {
  if (c instanceof Date) return isNaN(c.getTime()) ? null : c.toISOString();
  return c;
}
export function rowHash(sheet: string, row: Row): string {
  return createHash('sha1').update(sheet + '\u0001' + JSON.stringify(row.map(jsonCell))).digest('hex');
}
export function toRaw(row: Row): unknown[] {
  let end = row.length;
  while (end > 0 && (row[end - 1] === null || row[end - 1] === '')) end--;
  return row.slice(0, end).map(jsonCell);
}

export const blank = (r: Row) => r.every(c => c === null || c === '' || (typeof c === 'string' && c.trim() === ''));

/** Column mapping: field name → 0-based column index. Editable in the Import Center. */
export type ColumnMapping = Record<string, number>;
export const col = (letter: string): number => {
  let n = 0; for (const ch of letter.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1;
};

/** Try header-name matching first (case/space-insensitive); fall back to the given default index. */
export function mapByHeader(header: Row | undefined, wanted: Record<string, { names: string[]; fallback: number }>): ColumnMapping {
  const m: ColumnMapping = {};
  const norm = (header ?? []).map(h => (h == null ? '' : squash(String(h))));
  for (const [field, w] of Object.entries(wanted)) {
    const i = norm.findIndex(h => w.names.some(n => squash(n) === h));
    m[field] = i >= 0 ? i : w.fallback;
  }
  return m;
}
