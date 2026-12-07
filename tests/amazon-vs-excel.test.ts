import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { readWorkbook, sheetRows } from '@/lib/import/common';
import { parseAmazonWorkbook } from '@/lib/import/amazon';
import { amazonReplenishment, blendedVelocity } from '@/lib/engine/amazon';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';
import { normSku, toNum } from '@/lib/engine/normalize';

const FILE = process.env.AZ_FILE ?? 'C:/Users/DELL/Downloads/AZ SHIPMENT DETAILS .xlsx';
const has = fs.existsSync(FILE);

describe.skipIf(!has)('Amazon engine reproduces the spreadsheet (MAIN.1 cached values)', () => {
  const wb = has ? readWorkbook(fs.readFileSync(FILE)) : (null as any);
  const parsed = has ? parseAmazonWorkbook(wb) : (null as any);

  it('daily velocity = 0.4·7d/7 + 0.4·15d/15 + 0.2·30d/30 for every SKU in Daily Velocity', () => {
    const rows = sheetRows(wb, 'Daily Velocity')!.slice(1).filter(r => r[0]);
    expect(rows.length).toBe(532);
    for (const r of rows) {
      const v = blendedVelocity(toNum(r[1])!, toNum(r[2])!, toNum(r[3])!, DEFAULT_SETTINGS.velocity);
      expect(Math.abs(v - toNum(r[4])!)).toBeLessThan(1e-6);
    }
  });

  it('matches MAIN.1 stock, in-transit, planned, required, rounded qty and cartons for each SKU', () => {
    const main = sheetRows(wb, 'MAIN.1')!.slice(1).filter(r => r[1]);
    const sales = new Map(parsed.sales.map((s: any) => [s.sku, s]));
    const box = new Map(parsed.products.map((p: any) => [p.sku, p.boxQty]));
    const fba = new Map<string, any[]>(); parsed.fba.forEach((f: any) => { (fba.get(f.sku) ?? fba.set(f.sku, []).get(f.sku)!).push({ fc: f.fc, inTransitBetweenFc: f.inTransit, endingBalance: f.ending }); });
    const planned = new Map<string, number>(), transit = new Map<string, number>(), reviewSkus = new Set<string>();
    for (const sh of parsed.shipments) for (const it of sh.items) {
      if (it.status === 'planned') planned.set(it.sku, (planned.get(it.sku) ?? 0) + it.qty);
      if (it.status === 'dispatched') transit.set(it.sku, (transit.get(it.sku) ?? 0) + it.qty);
      if (it.status === 'needs_review') reviewSkus.add(it.sku);
    }
    const restricted = new Set(parsed.restrictedSkus);
    const mismatch: string[] = []; let compared = 0, roundCompared = 0;
    for (const r of main) {
      const sku = normSku(r[1])!;
      const L = toNum(r[11]);                      // IN BOX
      if (!L || L <= 0) continue;                    // SKU has no box master → Excel yields "0"; flagged separately
      const s: any = sales.get(sku) ?? { s7: 0, s15: 0, s30: 0 };
      const res = amazonReplenishment({
        sku, restricted: restricted.has(sku), sales7: s.s7, sales15: s.s15, sales30: s.s30, boxQty: L,
        fba: fba.get(sku) ?? [], plannedQty: planned.get(sku) ?? 0, inTransitQty: transit.get(sku) ?? 0,
      }, DEFAULT_SETTINGS);
      compared++;
      const cached = { D: toNum(r[3]), E: toNum(r[4]), F: toNum(r[5]), G: toNum(r[6]), H: toNum(r[7]), J: toNum(r[9]), K: toNum(r[10]), N: toNum(r[13]) };
      const bad: string[] = [];
      const near = (a: number | null, b: number, tol = 1e-6) => a === null ? b === 0 : Math.abs(a - b) <= tol;
      if (!near(cached.D, res.fbaSellable)) bad.push(`D sellable ${cached.D} vs ${res.fbaSellable}`);
      if (!near(cached.E, res.fbaTotal)) bad.push(`E fba ${cached.E} vs ${res.fbaTotal}`);
      if (cached.F !== null && s.s30 !== undefined && !near(cached.F, res.coverForecast, 1e-4)) bad.push(`F cover ${cached.F} vs ${res.coverForecast}`);
      if (!near(cached.G, res.plannedQty)) bad.push(`G planned ${cached.G} vs ${res.plannedQty}`);
      if (!near(cached.H, res.inTransitQty)) bad.push(`H transit ${cached.H} vs ${res.inTransitQty}`);
      if (cached.J !== null && cached.J !== 0 && !near(cached.J, res.required, 1e-4)) bad.push(`J required ${cached.J} vs ${res.required}`);
      if (cached.J !== null && cached.J > 0 && !restricted.has(sku)) {
        roundCompared++;
        if (!near(cached.K, res.recommendedQty)) bad.push(`K qty ${cached.K} vs ${res.recommendedQty}`);
        if (!near(cached.N, res.recommendedBoxes)) bad.push(`N boxes ${cached.N} vs ${res.recommendedBoxes}`);
      }
      if (bad.length) mismatch.push(`${sku}${reviewSkus.has(sku) ? ' [conflicting line]' : ''}: ${bad.join('; ')}`);
    }
    if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify({ compared, roundCompared, mismatch }, null, 1));
    expect(compared).toBeGreaterThan(400);
    // Every mismatch must be explained by the one known conflicting source row
    const unexplained = mismatch.filter(m => !m.includes('[conflicting line]'));
    expect(unexplained).toEqual([]);
  });

  it('rounding rules: 0.3 qty threshold and 0.2 carton threshold', () => {
    const r = (req: number, box: number) => amazonReplenishment({ sku: 'X', restricted: false, sales7: 0, sales15: 0, sales30: 0, boxQty: box, fba: [], plannedQty: -req, inTransitQty: 0 }, DEFAULT_SETTINGS);
    // required = -planned → pass negative planned to force a required value
    expect(r(129, 50).recommendedQty).toBe(150);   // remainder 29/50 = .58 ≥ .3 → up
    expect(r(114, 50).recommendedQty).toBe(100);   // remainder 14/50 = .28 < .3 → down
    expect(r(115, 50).recommendedQty).toBe(150);   // remainder 15/50 = .30 ≥ .3 → up (boundary)
    expect(r(110, 50).recommendedBoxes).toBe(3);   // 2.2 cartons: Excel tests MOD<0.2 → 0.2 is NOT < 0.2 → rounds up
    expect(r(109, 50).recommendedBoxes).toBe(2);   // 2.18 → down
    expect(r(0, 50).recommendedQty).toBe(0);
  });

  it('restricted SKUs never produce a recommendation', () => {
    const res = amazonReplenishment({ sku: 'R', restricted: true, sales7: 700, sales15: 1500, sales30: 3000, boxQty: 10, fba: [], plannedQty: 0, inTransitQty: 0 }, DEFAULT_SETTINGS);
    expect(res.required).toBeGreaterThan(0);
    expect(res.recommendedQty).toBe(0);
    expect(res.blockedReason).toBe('Restricted SKU');
  });
});
