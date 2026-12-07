import * as XLSX from 'xlsx';

export interface SheetSpec { name: string; columns: { header: string; key: string; width?: number }[]; rows: Record<string, unknown>[] }

/** Builds an .xlsx file in memory. Values are written as plain values (never formulas) so nothing in an export can execute. */
export function toXlsx(sheets: SheetSpec[]): Buffer {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const data = [s.columns.map(c => c.header), ...s.rows.map(r => s.columns.map(c => safeCell(r[c.key])))];
    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = s.columns.map(c => ({ wch: c.width ?? Math.max(10, c.header.length + 2) }));
    ws['!freeze'] = { xSplit: 0, ySplit: 1 } as any;
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** Spreadsheet-injection guard: text starting with = + - @ is prefixed so Excel treats it as text. */
function safeCell(v: unknown) {
  if (typeof v === 'string' && /^[=+\-@]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v)) return "'" + v;
  return v ?? '';
}
