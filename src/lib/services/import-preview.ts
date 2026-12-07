import type * as XLSX from 'xlsx';
import type { Tx } from '../db/types';
import { AMAZON_DEFAULT_MAPPINGS, parseAmazonWorkbook, type ParsedAmazon } from '../import/amazon';
import { BLINKIT_DEFAULT_MAPPINGS, BLINKIT_SHEETS, parseBlinkitWorkbook, type ParsedBlinkit, type StoSheetKind } from '../import/blinkit';
import { col, findSheet, sheetInfo, sheetRows, type ColumnMapping, type Issue } from '../import/common';

export type WorkbookKind = 'amazon' | 'blinkit';

export function detectKind(wb: XLSX.WorkBook): WorkbookKind | null {
  const has = (n: string) => !!findSheet(wb, n);
  const az = ['DED3 - Data', 'MAIN.1', 'Daily Velocity', 'Inventory', 'BOX FEB UPDATED'].filter(has).length;
  const bl = ['S.T.O', 'ItemDataBase', 'Dispatched S.T.O', 'Delivered', 'Appointment Expired'].filter(has).length;
  if (az === 0 && bl === 0) return null;
  return az >= bl ? 'amazon' : 'blinkit';
}

export const letter = (n: number): string => { let s = ''; for (let x = n + 1; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s; return s; };
export const parseLetter = (s: string): number | null => (/^[A-Za-z]{1,2}$/.test(s.trim()) ? col(s.trim()) : null);

export type MappingGroup = { key: string; sheet: string; found: boolean; fields: { name: string; col: string }[]; header: string[]; sample: string[][] };
export type MappingOverrides = Record<string, Record<string, string>>;   // key → field → column letter

const cellText = (c: unknown) => (c == null ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c).slice(0, 40));

/** Which sheets/columns the parser will read, with the real header and first rows so a person can check them. */
export function mappingGroups(wb: XLSX.WorkBook, kind: WorkbookKind, over: MappingOverrides): MappingGroup[] {
  const defs: { key: string; sheet: string; map: ColumnMapping }[] = kind === 'amazon'
    ? Object.entries(AMAZON_DEFAULT_MAPPINGS).map(([k, m]) => ({ key: k, sheet: k, map: m as ColumnMapping }))
    : BLINKIT_SHEETS.map(s => ({ key: s.kind, sheet: s.sheet, map: BLINKIT_DEFAULT_MAPPINGS[s.kind] }));
  return defs.map(d => {
    const rows = sheetRows(wb, d.sheet);
    const eff = { ...d.map, ...convert(over[d.key]) };
    const width = Math.min(30, Math.max(...Object.values(eff)) + 2);
    const head = rows?.[0] ?? [];
    return {
      key: d.key, sheet: d.sheet, found: !!rows,
      fields: Object.entries(eff).map(([name, c]) => ({ name, col: letter(c) })),
      header: Array.from({ length: width }, (_, i) => cellText(head[i])),
      sample: (rows ?? []).slice(1, 4).map(r => Array.from({ length: width }, (_, i) => cellText(r[i]))),
    };
  });
}

export function convert(o: Record<string, string> | undefined): ColumnMapping {
  const out: ColumnMapping = {};
  for (const [f, l] of Object.entries(o ?? {})) { const n = parseLetter(l); if (n != null) out[f] = n; }
  return out;
}
export const toMappings = (over: MappingOverrides) => Object.fromEntries(Object.entries(over).map(([k, v]) => [k, convert(v)]));

export const ISSUE_LABEL: Record<string, string> = {
  conflicting_status: 'Conflicting statuses for the same line (flagged “needs review”)', duplicate_line: 'Exact duplicate rows (collapsed)', duplicate_sku: 'SKU appears more than once in a master sheet',
  identifier_conflict: 'One identifier linked to two SKUs', invalid_date: 'Unreadable date (left blank)', invalid_quantity: 'Quantity missing or not a number', missing_sheet: 'Expected sheet not found',
  missing_sku: 'Row has no SKU', sheet_skipped: 'Sheet skipped', unmapped_sku: 'Identifier has no SKU mapping', multiple_upcs: 'SKU has several UPCs', quantity_mismatch: 'Dispatched/received quantity differs from required',
  sku_not_in_itemdb: 'SKU not in ItemDataBase', sto_annotation: 'STO cell carried a text note (parsed)', test_row: 'Test row ignored', stray_row: 'Row outside any STO', missing_ro: 'Line has no STO number',
};

export interface PreviewResult {
  kind: WorkbookKind; fileName: string; sha256: string; size: number;
  sheets: { name: string; rows: number; hidden: boolean }[];
  stats: Record<string, number>;
  newSkus: number; existingSkus: number; unmappedLines: number;
  previous: { at: string; file: string }[];
  issues: { severity: string; code: string; label: string; count: number }[];
  issueSamples: Issue[];
  mapping: MappingGroup[];
  blocking: string[];
}

export async function buildPreview(tx: Tx, wb: XLSX.WorkBook, kind: WorkbookKind, meta: { fileName: string; sha256: string; size: number }, over: MappingOverrides) {
  const parsed: ParsedAmazon | ParsedBlinkit = kind === 'amazon' ? parseAmazonWorkbook(wb, toMappings(over) as any) : parseBlinkitWorkbook(wb, toMappings(over) as any);
  const known = new Set((await tx.query<{ sku: string }>('select sku from products')).map(r => r.sku));
  const skus = new Set<string>(parsed.products.map(p => p.sku));
  if (kind === 'amazon') { const a = parsed as ParsedAmazon; a.sales.forEach(s => skus.add(s.sku)); a.fba.forEach(s => skus.add(s.sku)); a.restrictedSkus.forEach(s => skus.add(s)); a.shipments.forEach(sh => sh.items.forEach(i => skus.add(i.sku))); }
  else (parsed as ParsedBlinkit).lines.forEach(l => l.sku && skus.add(l.sku));
  const unmappedLines = kind === 'blinkit' ? (parsed as ParsedBlinkit).lines.filter(l => !l.sku).length : 0;
  const prev = await tx.query<{ created_at: string; source_file: string }>(`select created_at, source_file from import_batches where file_sha256 = $1 and status = 'confirmed' order by created_at desc limit 3`, [meta.sha256]);
  const by = new Map<string, { severity: string; code: string; count: number }>();
  for (const i of parsed.issues) { const k = i.severity + ':' + i.code; const e = by.get(k) ?? { severity: i.severity, code: i.code, count: 0 }; e.count++; by.set(k, e); }
  const order = { error: 0, warning: 1, info: 2 } as Record<string, number>;
  const issues = [...by.values()].map(x => ({ ...x, label: ISSUE_LABEL[x.code] ?? x.code })).sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count);
  const blocking = parsed.issues.filter(i => i.severity === 'error' && i.code === 'missing_sheet').map(i => i.message);
  const out: PreviewResult = {
    kind, ...meta, sheets: sheetInfo(wb), stats: parsed.stats,
    newSkus: [...skus].filter(s => !known.has(s)).length, existingSkus: [...skus].filter(s => known.has(s)).length, unmappedLines,
    previous: prev.map(p => ({ at: String(p.created_at), file: p.source_file })),
    issues, issueSamples: [...parsed.issues].sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 150),
    mapping: mappingGroups(wb, kind, over), blocking,
  };
  return { out, parsed };
}
export type { StoSheetKind };
