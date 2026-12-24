import * as XLSX from 'xlsx';
import type { Godown } from '../godowns';
import type { Tx } from '../db/types';
import type { LineStatus } from '../engine/normalize';
import { parseBlinkitWorkbook, type ParsedBlinkit } from '../import/blinkit';
import { buildPasteWorkbook, pasteRows, type IdRow } from '../import/paste';
import { advances, commitBlinkit, summarizeIssues } from './import-commit';
import { ISSUE_LABEL } from './import-preview';

export interface PastePreview {
  rows: number; skippedRows: number;
  stats: Record<string, number>;
  /** what applying the paste would do to the lines that already exist */
  diff: { newLines: number; advance: Record<string, number>; unchanged: number; alreadyFurther: number; needsReview: number; dateDiffers: number; skippedReturned: number; excluded: number; unmapped: number; duplicates: number };
  skippedReturnedStos: string[];
  /** STOs that hold the same SKU on two lines */
  duplicateStos: string[];
  issues: { severity: string; code: string; label: string; count: number }[];
  issueSamples: { severity: string; code: string; row?: number; message: string }[];
  blocking: string[];
}

async function knownIds(tx: Tx): Promise<IdRow[]> {
  const r = await tx.query<{ sku: string; kind: string | null; value: string | null }>(
    `select p.display_sku sku, i.kind::text kind, i.value from products p
     left join sku_identifiers i on i.product_id = p.id and i.kind in ('upc', 'item_code')
     where p.sold_on_blinkit`);
  return r.map(x => ({ sku: x.sku, upc: x.kind === 'upc' ? x.value : null, itemCode: x.kind === 'item_code' ? x.value : null }));
}

/** Lines a person has already sent back (dispatched / cancelled → planned) are never moved forward again by a paste. */
async function classify(tx: Tx, parsed: ParsedBlinkit, exclude: Set<string>, redispatch: boolean) {
  const ros = [...new Set(parsed.lines.map(l => l.ro))];
  const ex = ros.length ? await tx.query<{ ro: string; line_key: string; sku: string | null; status: LineStatus; returned: boolean; id: string; dispatch_date: string | null }>(
    `select s.ro_number ro, i.line_key, p.sku, i.status, i.id, i.dispatch_date::text dispatch_date, exists (select 1 from shipment_status_history h where h.entity_type = 'blinkit_item' and h.entity_id = i.id
        and h.from_status in ('dispatched', 'delivered', 'cancelled') and h.to_status = 'planned') returned
     from blinkit_sto_items i join blinkit_stos s on s.id = i.sto_id left join products p on p.id = i.product_id where s.ro_number = any($1::text[])`, [ros]) : [];
  // lines made by hand are keyed by the SKU as typed, imported ones by the upper-case SKU — match on the product too so neither is missed
  // if the same SKU is on an STO twice, the line still waiting (planned) is the one to move
  const ordered = [...ex].sort((a, b) => Number(a.status === 'planned') - Number(b.status === 'planned'));
  const bySku = new Map(ordered.filter(e => e.sku).map(e => [e.ro + '|' + e.sku, e]));
  const byKey = new Map(ordered.map(e => [e.ro + '|' + e.line_key, e]));
  const seen = new Set<string>(); const dupStos = new Set<string>(); let duplicates = 0;
  for (const e of ex) { if (!e.sku) continue; const k = e.ro + '|' + e.sku; if (seen.has(k)) { duplicates++; dupStos.add(e.ro); } seen.add(k); }
  const keep: ParsedBlinkit['lines'] = [];
  const dateFix: { id: string; date: string }[] = [];
  const diff: PastePreview['diff'] = { newLines: 0, advance: {}, unchanged: 0, alreadyFurther: 0, needsReview: 0, dateDiffers: 0, skippedReturned: 0, excluded: 0, unmapped: 0, duplicates };
  const returnedStos = new Set<string>();
  for (const l of parsed.lines) {
    if (exclude.has(l.ro)) { diff.excluded++; continue; }
    const e = (l.sku ? bySku.get(l.ro + '|' + l.sku) : undefined) ?? byKey.get(l.ro + '|' + l.lineKey) ?? (l.upc ? byKey.get(l.ro + '|UPC:' + l.upc) : undefined);
    if (!l.sku) diff.unmapped++;
    if (!e) { diff.newLines++; keep.push(l); continue; }
    l.lineKey = e.line_key;                                   // update the line that is already there
    if (!redispatch && e.returned && advances(e.status, l.status)) { diff.skippedReturned++; returnedStos.add(l.ro); continue; }
    if (advances(e.status, l.status)) { const k = `${e.status} → ${l.status}`; diff.advance[k] = (diff.advance[k] ?? 0) + 1; keep.push(l); continue; }
    diff.unchanged++;
    if (e.status === 'needs_review') diff.needsReview++; else if (e.status !== l.status) diff.alreadyFurther++;
    if (e.status === l.status && l.status === 'dispatched' && l.dispatchDate && e.dispatch_date !== l.dispatchDate) { diff.dateDiffers++; dateFix.push({ id: e.id, date: l.dispatchDate }); }
  }
  return { keep, diff, returnedStos: [...returnedStos], duplicateStos: [...dupStos], dateFix };
}

async function prepare(tx: Tx, text: string, excludeRos: string[], redispatch = false) {
  const { rows, skipped } = pasteRows(text);
  if (!rows.length) throw new Error('No STO rows found in the pasted text. Copy the table rows (with the STO number column) and paste them again.');
  const wb: XLSX.WorkBook = buildPasteWorkbook(rows, await knownIds(tx));
  const parsed = parseBlinkitWorkbook(wb);
  const c = await classify(tx, parsed, new Set(excludeRos.map(s => s.trim()).filter(Boolean)), redispatch);
  return { parsed, rows: rows.length, skipped, ...c };
}

export async function previewPaste(tx: Tx, text: string, excludeRos: string[]): Promise<PastePreview> {
  const p = await prepare(tx, text, excludeRos);
  const by = new Map<string, { severity: string; code: string; count: number }>();
  for (const i of p.parsed.issues) { if (i.code === 'missing_sheet') continue; const k = i.severity + ':' + i.code; const e = by.get(k) ?? { severity: i.severity, code: i.code, count: 0 }; e.count++; by.set(k, e); }
  const order: Record<string, number> = { error: 0, warning: 1, info: 2 };
  return {
    rows: p.rows, skippedRows: p.skipped, stats: p.parsed.stats, diff: p.diff, skippedReturnedStos: p.returnedStos, duplicateStos: p.duplicateStos,
    issues: [...by.values()].map(x => ({ ...x, label: ISSUE_LABEL[x.code] ?? x.code })).sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count),
    issueSamples: p.parsed.issues.filter(i => i.code !== 'missing_sheet' && i.severity !== 'info').sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 60).map(i => ({ severity: i.severity, code: i.code, row: i.row, message: i.message })),
    blocking: [],
  };
}

export async function commitPaste(tx: Tx, text: string, excludeRos: string[], o: { actor: string | null; sha256: string; snapshotDate: string; fixDates?: boolean; redispatch?: boolean; from?: Godown }) {
  const p = await prepare(tx, text, excludeRos, o.redispatch);
  p.parsed.lines = p.keep;                      // only lines that are new or move forward; returned / excluded ones stay exactly as they are
  const r = await commitBlinkit(tx, p.parsed, { actor: o.actor, fileName: 'Pasted Blinkit status sheet', fileSha256: o.sha256, snapshotDate: o.snapshotDate, fgAsOpeningBalance: false, dispatchFrom: o.from });
  let datesFixed = 0;
  if (o.fixDates && p.dateFix.length) {            // opt-in: lines already dispatched get the dispatch date from the sheet (nothing else on them changes)
    const done = await tx.query(`update blinkit_sto_items i set dispatch_date = x.d::date from jsonb_to_recordset($1::jsonb) as x(id text, d text) where i.id = x.id::uuid and i.status = 'dispatched' returning 1`, [JSON.stringify(p.dateFix.map(f => ({ id: f.id, d: f.date })))]);
    datesFixed = done.length;
  }
  return { ...r, datesFixed, skippedReturned: p.diff.skippedReturned, excluded: p.diff.excluded, issues: summarizeIssues(p.parsed.issues) };
}
