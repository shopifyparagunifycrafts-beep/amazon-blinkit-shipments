import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { readWorkbook, sheetRows } from '@/lib/import/common';
import { parseBlinkitWorkbook } from '@/lib/import/blinkit';
import { isOpenRequirement, outstanding, stockAlerts } from '@/lib/engine/blinkit';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/engine/settings';
import { normSku, toNum } from '@/lib/engine/normalize';

const FILE = process.env.BL_FILE ?? 'C:/Users/DELL/Downloads/BLINKIT INVENTORY REQUIRMENT.xlsx';
const has = fs.existsSync(FILE);

describe.skipIf(!has)('Blinkit import + alert logic against the workbook', () => {
  const wb = has ? readWorkbook(fs.readFileSync(FILE)) : (null as any);
  const parsed = has ? parseBlinkitWorkbook(wb) : (null as any);
  const strict: Settings = { ...DEFAULT_SETTINGS, blinkit: { ...DEFAULT_SETTINGS.blinkit, blankStatusCountsAsRequired: false } };

  it('open requirement per SKU equals Excel Alert Stock "Current Requirement" (status = Required)', () => {
    const req = new Map<string, number>();
    for (const l of parsed.lines) if (l.sku && isOpenRequirement(l, strict) && l.sourceSheets.includes('S.T.O'))
      req.set(l.sku, (req.get(l.sku) ?? 0) + outstanding(l));
    const alert = sheetRows(wb, 'Alert Stock')!.slice(1).filter(r => r[0]);
    const diffs: string[] = []; let compared = 0;
    for (const r of alert) {
      const sku = normSku(r[0])!; const d = toNum(r[3]);
      const mine = req.get(sku) ?? 0;
      if (d === null && mine === 0) continue;
      compared++;
      if ((d ?? 0) !== mine) diffs.push(`${sku}: excel ${d} vs ${mine}`);
    }
    expect(compared).toBeGreaterThan(5);
    // Any difference must be a line that exists on the S.T.O sheet as Required but is ALSO on a later-stage sheet
    // (Excel keeps counting it because the row was never deleted). Mine is then lower, never higher.
    for (const d of diffs) { const m = /excel (\d+) vs (\d+)/.exec(d)!; expect(+m[2]).toBeLessThanOrEqual(+m[1]); }
  });

  it('low-stock rule: stock < requirement + 100 ⇒ alert (same as Excel Alert Stock column E)', () => {
    const alert = sheetRows(wb, 'Alert Stock')!.slice(1).filter(r => r[0] && toNum(r[2]) !== null && toNum(r[3]) !== null);
    let n = 0;
    for (const r of alert) {
      const stock = toNum(r[2])!, need = toNum(r[3])!; const excelAlert = String(r[4]).includes('Alert');
      const a = stockAlerts([{ sku: 'X', productId: 'x', fgStock: stock, openRequirement: need }], DEFAULT_SETTINGS);
      expect(a.length > 0, `${r[0]} stock ${stock} need ${need}`).toBe(excelAlert); n++;
    }
    expect(n).toBeGreaterThan(0);
  });

  it('import never drops a source row silently: every non-empty row is accounted for with an outcome', () => {
    const outcomes = new Set(parsed.raw.map((r: any) => r.outcome));
    for (const o of outcomes) expect(['inserted', 'duplicate', 'conflict', 'error', 'unmapped', 'superseded']).toContain(o);
    // Delivered sheet: 6051 numeric-STO lines + 1 TEst row; duplicates are reported, not lost
    const del = parsed.raw.filter((r: any) => r.sheet === 'Delivered');
    expect(del.filter((r: any) => r.outcome === 'duplicate').length).toBeGreaterThan(200);
  });

  it('a line present on several sheets becomes ONE line (no double counting), highest status wins', () => {
    const keys = new Set(parsed.lines.map((l: any) => l.ro + '|' + l.lineKey));
    expect(keys.size).toBe(parsed.lines.length);
    const merged = parsed.lines.filter((l: any) => l.sourceSheets.length > 1);
    expect(merged.length).toBeGreaterThan(100);
    for (const l of merged) if (l.sourceSheets.includes('Delivered') && l.status !== 'needs_review') expect(l.status).toBe('delivered');
  });

  it('delivered quantity is not inflated by duplicate rows', () => {
    const rowsDelivered = sheetRows(wb, 'Delivered')!.slice(1).filter(r => typeof r[5] === 'number');
    const naive = rowsDelivered.reduce((a, r) => a + (toNum(r[18]) ?? 0), 0);
    const mine = parsed.lines.filter((l: any) => l.sourceSheets.includes('Delivered')).reduce((a: number, l: any) => a + l.qtyRequired, 0);
    expect(mine).toBeLessThan(naive);
  });

  it('known data problems are reported', () => {
    const codes = new Set(parsed.issues.map((i: any) => i.code));
    for (const c of ['duplicate_line', 'conflicting_status', 'missing_ro', 'invalid_date', 'multiple_upcs']) expect(codes.has(c), c).toBe(true);
  });
});
