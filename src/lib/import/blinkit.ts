import type * as XLSX from 'xlsx';
import { STATUS_RANK, blinkitLineStatus, cleanText, normId, normSku, toDate, toInt, toNum, type LineStatus } from '../engine/normalize';
import { blank, col, findSheet, rowHash, sheetRows, toRaw, type ColumnMapping, type Issue, type RawRecord, type Row } from './common';

export type StoSheetKind = 'sto' | 'dispatched' | 'delivered' | 'cancelled' | 'expired' | 'additional';

/**
 * Positional mappings. The history sheets' header labels are WRONG (e.g. "UPC" sits over the item-code column),
 * so columns are mapped by position and can be overridden in the Import Center.
 */
const FULL = { date: col('A'), expected: col('B'), created: col('C'), warehouse: col('D'), sku: col('E'), ro: col('F'), itemCode: col('G'), hsn: col('H'), upc: col('I'), desc: col('J'), grammage: col('K'), cgst: col('L'), sgst: col('M'), igst: col('N'), cess: col('O'), addCess: col('P'), tax: col('Q'), landing: col('R'), qty: col('S'), mrp: col('T'), total: col('U'), status: col('V'), shortQty: col('X'), apptExpiry: col('Y'), received: col('Z'), cancelReason: col('W') };
export const BLINKIT_DEFAULT_MAPPINGS: Record<StoSheetKind, ColumnMapping> = {
  sto: { expected: col('A'), created: col('B'), warehouse: col('C'), sku: col('D'), ro: col('E'), itemCode: col('F'), hsn: col('G'), upc: col('H'), desc: col('I'), grammage: col('J'), cgst: col('K'), sgst: col('L'), igst: col('M'), cess: col('N'), addCess: col('O'), tax: col('P'), landing: col('Q'), qty: col('R'), mrp: col('S'), total: col('T'), status: col('U'), priority: col('V'), shortQty: col('W'), apptExpiry: col('X') },
  dispatched: FULL, delivered: FULL, expired: FULL, cancelled: FULL,
  additional: { ro: col('A'), itemCode: col('B'), hsn: col('C'), upc: col('D'), desc: col('E'), grammage: col('F'), cgst: col('G'), sgst: col('H'), igst: col('I'), cess: col('J'), addCess: col('K'), tax: col('L'), landing: col('M'), qty: col('N'), mrp: col('O'), total: col('P'), status: col('Q') },
};
export const BLINKIT_SHEETS: { kind: StoSheetKind; sheet: string }[] = [
  { kind: 'sto', sheet: 'S.T.O' }, { kind: 'dispatched', sheet: 'Dispatched S.T.O' }, { kind: 'expired', sheet: 'Appointment Expired' },
  { kind: 'delivered', sheet: 'Delivered' }, { kind: 'cancelled', sheet: 'Cancelled' }, { kind: 'additional', sheet: 'Additional' },
];

export interface BlinkitLineDraft {
  ro: string; lineKey: string; sku: string | null; upc: string | null; itemCode: string | null; hsn: string | null;
  description: string | null; grammage: string | null; warehouse: string | null;
  cgst: number | null; sgst: number | null; igst: number | null; cess: number | null; tax: number | null;
  landing: number | null; mrp: number | null; total: number | null;
  qtyRequired: number; qtyDispatched: number; qtyReceived: number; shortDispatch: number; shortReceipt: number;
  status: LineStatus; statusBlank: boolean; conflict?: string;
  createdDate: string | null; expectedDate: string | null; apptExpiry: string | null;
  dispatchDate: string | null; deliveredDate: string | null; cancelledDate: string | null; cancelReason: string | null;
  priority: string | null; sourceSheets: string[]; hash: string;
}
export interface ProductDraftB { sku: string; displaySku: string; upcs: string[]; itemCodes: string[]; name: string | null; hsn: string | null; boxQty: number | null; landing: number | null; mrp: number | null;
  /** carton size (inches) and weight (kg) from ItemDataBase columns F–I */ boxL: number | null; boxB: number | null; boxH: number | null; boxW: number | null }
export interface InwardDraft { date: string; sku: string; name: string | null; qty: number; amount: number | null; key: string; row: number }
export interface ParsedBlinkit {
  products: ProductDraftB[];
  lines: BlinkitLineDraft[];
  warehouses: string[];
  fgStock: { sku: string; qty: number }[];
  inward: InwardDraft[];
  issues: Issue[];
  raw: RawRecord[];
  stats: Record<string, number>;
}

type Cand = { kind: StoSheetKind; sheet: string; row: number; r: Row; hash: string };

export function parseBlinkitWorkbook(wb: XLSX.WorkBook, override: Partial<Record<StoSheetKind, ColumnMapping>> = {}): ParsedBlinkit {
  const issues: Issue[] = []; const raw: RawRecord[] = []; const stats: Record<string, number> = {};
  const keep = (sheet: string, rowNo: number, r: Row, outcome: string, message?: string) => raw.push({ sheet, rowNo, hash: rowHash(sheet, r), raw: toRaw(r), outcome, message });

  // ---- ItemDataBase: UPC ↔ SKU ↔ item code, carton qty, FG stock ----------
  const products = new Map<string, ProductDraftB>();
  const upcToSku = new Map<string, string>();
  const itemCodeToSku = new Map<string, string>();
  const fgStock: ParsedBlinkit['fgStock'] = [];
  const idb = sheetRows(wb, 'ItemDataBase');
  if (!idb) issues.push({ severity: 'error', code: 'missing_sheet', sheet: 'ItemDataBase', message: 'ItemDataBase not found — SKUs cannot be derived from UPCs' });
  else idb.forEach((r, i) => {
    if (i === 0) return;
    const upc = normId(r[col('A')]); const sku = normSku(r[col('B')]); const ic = normId(r[col('C')]);
    if (sku) {
      let p = products.get(sku);
      if (!p) { p = { sku, displaySku: String(r[col('B')]).trim(), upcs: [], itemCodes: [], name: null, hsn: null, boxQty: toInt(r[col('L')]), landing: null, mrp: null, boxL: toNum(r[col('F')]), boxB: toNum(r[col('G')]), boxH: toNum(r[col('H')]), boxW: toNum(r[col('I')]) }; products.set(sku, p); }
      if (upc && !p.upcs.includes(upc)) p.upcs.push(upc);
      if (ic && !p.itemCodes.includes(ic)) p.itemCodes.push(ic);
      if (p.boxQty == null) p.boxQty = toInt(r[col('L')]);
      p.boxL ??= toNum(r[col('F')]); p.boxB ??= toNum(r[col('G')]); p.boxH ??= toNum(r[col('H')]); p.boxW ??= toNum(r[col('I')]);
      keep('ItemDataBase', i + 1, r, 'inserted');
    }
    if (upc && sku) {
      const prev = upcToSku.get(upc);
      if (prev && prev !== sku) issues.push({ severity: 'warning', code: 'identifier_conflict', sheet: 'ItemDataBase', row: i + 1, message: `UPC ${upc} is mapped to both ${prev} and ${sku}` });
      else upcToSku.set(upc, sku);
    }
    if (ic && sku) { const prev = itemCodeToSku.get(ic); if (prev && prev !== sku) issues.push({ severity: 'warning', code: 'identifier_conflict', sheet: 'ItemDataBase', row: i + 1, message: `Item code ${ic} is mapped to both ${prev} and ${sku}` }); else itemCodeToSku.set(ic, sku); }
    const fsku = normSku(r[col('S')]); const fq = toInt(r[col('T')]);
    if (fsku && fq !== null) { if (fq < 0) issues.push({ severity: 'warning', code: 'invalid_quantity', sheet: 'ItemDataBase', row: i + 1, message: `Negative FG stock for ${fsku}` }); else fgStock.push({ sku: fsku, qty: fq }); }
  });
  // SKUs with several UPCs (known data issue) — informational
  for (const p of products.values()) if (p.upcs.length > 1) issues.push({ severity: 'info', code: 'multiple_upcs', sheet: 'ItemDataBase', message: `${p.sku} has ${p.upcs.length} UPCs (${p.upcs.join(', ')})` });

  const resolveSku = (skuCell: unknown, upc: string | null, itemCode: string | null): string | null =>
    normSku(skuCell) ?? (upc ? upcToSku.get(upc) ?? null : null) ?? (itemCode ? itemCodeToSku.get(itemCode) ?? null : null);

  // ---- STO lines from every sheet -------------------------------------------
  const merged = new Map<string, BlinkitLineDraft>();
  const winner = new Map<string, Cand>();
  const seenInSheet = new Map<string, Map<string, { hash: string; qty: number; row: number }>>();

  for (const { kind, sheet } of BLINKIT_SHEETS) {
    const rows = sheetRows(wb, sheet);
    if (!rows) { issues.push({ severity: kind === 'additional' ? 'info' : 'warning', code: 'missing_sheet', sheet, message: `Sheet "${sheet}" not found` }); continue; }
    const m = { ...BLINKIT_DEFAULT_MAPPINGS[kind], ...(override[kind] ?? {}) };
    const seen = new Map<string, { hash: string; qty: number; row: number }>(); seenInSheet.set(sheet, seen);
    rows.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const rowNo = i + 1;
      const roCell = r[m.ro];
      let ro = normId(roCell); let roNote: string | null = null;
      if (typeof roCell === 'string') { const mm = /^(\d{6,})\s+(\S.*)$/.exec(roCell.trim()); if (mm) { ro = mm[1]; roNote = mm[2]; } }
      if (!ro || !/^\d{6,}$/.test(ro)) {
        const first = String(r[0] ?? '').trim();
        const hasData = r.some((c, ci) => c !== null && c !== '' && c !== 0 && ci !== m.ro);
        if (/^test$/i.test(first)) { issues.push({ severity: 'warning', code: 'test_row', sheet, row: rowNo, message: 'Row marked "TEst" ignored' }); keep(sheet, rowNo, r, 'error', 'test row'); }
        else if (hasData) {
          const why = roCell instanceof Date ? 'STO cell holds a corrupted date value' : roCell == null || roCell === '' ? 'STO number is blank' : `STO cell "${roCell}" is not a valid number`;
          const hasQty = (toInt(r[m.qty]) ?? 0) > 0;
          issues.push({ severity: hasQty ? 'error' : 'warning', code: hasQty ? 'missing_ro' : 'stray_row', sheet, row: rowNo, message: `${why}${hasQty ? ' — a quantity exists, so this line cannot be imported until an STO number is supplied' : ' — no quantity, treated as a stray row'}` });
          keep(sheet, rowNo, r, 'error', hasQty ? 'missing RO' : 'stray row');
        }
        return;
      }
      const upc = normId(r[m.upc]); const itemCode = normId(r[m.itemCode]);
      const sku = resolveSku(m.sku !== undefined ? r[m.sku] : null, upc, itemCode);
      const lineKey = sku ?? (upc ? 'UPC:' + upc : itemCode ? 'IC:' + itemCode : null);
      if (!lineKey) { issues.push({ severity: 'error', code: 'unmapped_sku', sheet, row: rowNo, message: `STO ${ro}: no SKU, UPC or item code` }); keep(sheet, rowNo, r, 'unmapped'); return; }
      if (!sku) issues.push({ severity: 'warning', code: 'unmapped_sku', sheet, row: rowNo, message: `STO ${ro}: UPC ${upc ?? '—'} / item code ${itemCode ?? '—'} has no SKU mapping` });
      const qty = toInt(r[m.qty]);
      if (qty === null || qty < 0) { issues.push({ severity: 'error', code: 'invalid_quantity', sheet, row: rowNo, message: `STO ${ro} / ${lineKey}: invalid quantity "${r[m.qty] ?? ''}"` }); keep(sheet, rowNo, r, 'error', 'invalid qty'); return; }
      const h = rowHash(sheet, r);
      const k = ro + '|' + lineKey;
      const prev = seen.get(k);
      if (prev) {
        const same = prev.hash === h || prev.qty === qty;
        issues.push({ severity: 'warning', code: 'duplicate_line', sheet, row: rowNo, message: `STO ${ro} / ${lineKey} repeated (first at row ${prev.row}); ${prev.hash === h ? 'identical row' : same ? 'same quantity, different timestamp' : `DIFFERENT quantity (${prev.qty} vs ${qty}) — first kept, needs review`}` });
        keep(sheet, rowNo, r, same ? 'duplicate' : 'conflict'); return;
      }
      seen.set(k, { hash: h, qty, row: rowNo });

      const st: { status: LineStatus; blank: boolean; conflict?: string } = blinkitLineStatus(r[m.status], kind);
      if (roNote && /cancel|cancle/i.test(roNote) && st.status !== 'cancelled' && st.status !== 'needs_review') { st.status = 'needs_review'; st.conflict = `STO cell is annotated "${roNote}" but the row status says ${r[m.status] ?? 'blank'}`; }
      else if (roNote) issues.push({ severity: 'info', code: 'sto_annotation', sheet, row: rowNo, message: `STO cell has a note "${roNote}"; number ${ro} used` });
      if (st.conflict) issues.push({ severity: 'warning', code: 'conflicting_status', sheet, row: rowNo, message: `STO ${ro} / ${lineKey}: ${st.conflict}` });
      const short = Math.max(0, toInt(m.shortQty !== undefined ? r[m.shortQty] : null) ?? 0);
      const isTerminalGood = st.status === 'dispatched' || st.status === 'delivered' || st.status === 'expired';
      const dispatched = isTerminalGood ? Math.max(0, qty - short) : 0;
      const received = st.status === 'delivered' ? Math.max(0, toInt(m.received !== undefined ? r[m.received] : null) ?? dispatched) : 0;
      const dateA = toDate(m.date !== undefined ? r[m.date] : null);
      const d: BlinkitLineDraft = {
        ro, lineKey, sku, upc, itemCode, hsn: normId(r[m.hsn]), description: cleanText(r[m.desc]), grammage: cleanText(r[m.grammage]),
        warehouse: cleanText(m.warehouse !== undefined ? r[m.warehouse] : null),
        cgst: toNum(r[m.cgst]), sgst: toNum(r[m.sgst]), igst: toNum(r[m.igst]), cess: toNum(r[m.cess]), tax: toNum(r[m.tax]),
        landing: toNum(r[m.landing]), mrp: toNum(r[m.mrp]), total: toNum(r[m.total]),
        qtyRequired: qty, qtyDispatched: dispatched, qtyReceived: received, shortDispatch: isTerminalGood ? short : 0, shortReceipt: 0,
        status: st.status, statusBlank: st.blank && kind === 'sto', conflict: st.conflict,
        createdDate: toDate(m.created !== undefined ? r[m.created] : null), expectedDate: toDate(m.expected !== undefined ? r[m.expected] : null),
        apptExpiry: toDate(m.apptExpiry !== undefined ? r[m.apptExpiry] : null),
        dispatchDate: kind === 'dispatched' || kind === 'expired' ? dateA : kind === 'delivered' ? null : null,
        deliveredDate: kind === 'delivered' ? dateA : null, cancelledDate: kind === 'cancelled' ? dateA : null,
        cancelReason: kind === 'cancelled' ? cleanText(r[m.cancelReason]) : null,
        priority: kind === 'sto' ? cleanText(r[m.priority]) : null, sourceSheets: [sheet], hash: h,
      };
      if (r[m.created] != null && r[m.created] !== '' && !d.createdDate && m.created !== undefined) issues.push({ severity: 'warning', code: 'invalid_date', sheet, row: rowNo, message: `Unreadable created date "${r[m.created]}"` });
      const cand: Cand = { kind, sheet, row: rowNo, r, hash: h };
      const cur = merged.get(k);
      if (!cur) { merged.set(k, d); winner.set(k, cand); return; }
      // same line on another sheet → keep ONE line; highest status wins, gaps are filled from the other copy
      const curWin = winner.get(k)!;
      const incomingWins = STATUS_RANK[d.status] > STATUS_RANK[cur.status];
      const [hi, lo] = incomingWins ? [d, cur] : [cur, d];
      const loCand = incomingWins ? curWin : cand;
      if (kind === 'sto' || curWin.kind === 'sto') {
        const sto = kind === 'sto' ? d : cur; const other = kind === 'sto' ? cur : d;
        if (sto.qtyRequired !== other.qtyRequired) issues.push({ severity: 'warning', code: 'quantity_mismatch', sheet, row: rowNo, message: `STO ${ro} / ${lineKey}: S.T.O says ${sto.qtyRequired}, ${kind === 'sto' ? curWin.sheet : sheet} says ${other.qtyRequired}` });
        hi.qtyRequired = sto.qtyRequired;
      }
      for (const f of Object.keys(lo) as (keyof BlinkitLineDraft)[]) {
        if ((hi as any)[f] === null || (hi as any)[f] === undefined || (hi as any)[f] === '') (hi as any)[f] = (lo as any)[f];
      }
      if (hi.status !== 'planned') hi.statusBlank = false;
      hi.sourceSheets = [...new Set([...cur.sourceSheets, ...d.sourceSheets])];
      merged.set(k, hi);
      if (incomingWins) winner.set(k, cand);
      raw.push({ sheet: loCand.sheet, rowNo: loCand.row, hash: loCand.hash, raw: toRaw(loCand.r), outcome: 'superseded', message: `Same STO line also on ${incomingWins ? sheet : curWin.sheet}; higher status kept` });
      // rows of the superseded sheet were already recorded as 'inserted' below; mark by pushing an extra record (kept for audit)
    });
  }
  // record winners as inserted
  for (const [k, c] of winner) keep(c.sheet, c.row, c.r, 'inserted', merged.get(k)!.sourceSheets.length > 1 ? 'merged across sheets' : undefined);

  // ---- derive per-line short dispatch for open lines -------------------------
  const lines = [...merged.values()];
  // products seen on STO lines but missing from ItemDataBase
  for (const l of lines) {
    if (l.sku) {
      let p = products.get(l.sku);
      if (!p) { p = { sku: l.sku, displaySku: l.sku, upcs: [], itemCodes: [], name: null, hsn: null, boxQty: null, landing: null, mrp: null, boxL: null, boxB: null, boxH: null, boxW: null }; products.set(l.sku, p); issues.push({ severity: 'info', code: 'sku_not_in_itemdb', sheet: 'STO', message: `SKU ${l.sku} is used on STO ${l.ro} but is not in ItemDataBase; product will be created` }); }
      if (l.upc && !p.upcs.includes(l.upc)) p.upcs.push(l.upc);
      if (l.itemCode && !p.itemCodes.includes(l.itemCode)) p.itemCodes.push(l.itemCode);
      p.name ??= l.description; p.hsn ??= l.hsn; p.landing ??= l.landing; p.mrp ??= l.mrp;
    }
  }

  // ---- Inward -------------------------------------------------------------
  const inward: InwardDraft[] = [];
  const iw = sheetRows(wb, 'Inward');
  if (iw) {
    const occ = new Map<string, number>();
    iw.forEach((r, i) => {
      if (i === 0 || blank(r)) return;
      const date = toDate(r[0]); const sku = normSku(r[2]); const qty = toInt(r[3]);
      if (!sku) { issues.push({ severity: 'error', code: 'missing_sku', sheet: 'Inward', row: i + 1, message: 'Inward row without SKU' }); keep('Inward', i + 1, r, 'error'); return; }
      if (!date) { issues.push({ severity: 'error', code: 'invalid_date', sheet: 'Inward', row: i + 1, message: `Inward ${sku}: invalid date "${r[0] ?? ''}"` }); keep('Inward', i + 1, r, 'error'); return; }
      if (qty === null || qty <= 0) { issues.push({ severity: 'error', code: 'invalid_quantity', sheet: 'Inward', row: i + 1, message: `Inward ${sku}: invalid quantity "${r[3] ?? ''}"` }); keep('Inward', i + 1, r, 'error'); return; }
      const base = `${date}|${sku}|${qty}`; const n = (occ.get(base) ?? 0) + 1; occ.set(base, n);
      if (!products.has(sku)) issues.push({ severity: 'warning', code: 'unmapped_sku', sheet: 'Inward', row: i + 1, message: `Inward SKU ${sku} is not in ItemDataBase; a product will be created (check spelling)` });
      inward.push({ date, sku, name: cleanText(r[1]), qty, amount: toNum(r[4]), key: `${base}|${n}`, row: i + 1 });
      keep('Inward', i + 1, r, 'inserted');
    });
  } else issues.push({ severity: 'info', code: 'missing_sheet', sheet: 'Inward', message: 'Inward sheet not found' });

  const wh = new Set<string>(); for (const l of lines) if (l.warehouse) wh.add(l.warehouse);
  stats.products = products.size; stats.sto_lines = lines.length; stats.sto_count = new Set(lines.map(l => l.ro)).size; stats.warehouses = wh.size;
  stats.inward_rows = inward.length; stats.inward_units = inward.reduce((a, b) => a + b.qty, 0); stats.fg_rows = fgStock.length;
  for (const s of ['planned', 'dispatched', 'delivered', 'cancelled', 'expired', 'needs_review']) stats['lines_' + s] = lines.filter(l => l.status === s).length;
  stats.merged_across_sheets = lines.filter(l => l.sourceSheets.length > 1).length;
  return { products: [...products.values()], lines, warehouses: [...wh], fgStock, inward, issues, raw, stats };
}
