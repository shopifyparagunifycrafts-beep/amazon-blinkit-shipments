import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import { readWorkbook, sha256 } from '@/lib/import/common';
import { parseAmazonWorkbook } from '@/lib/import/amazon';
import { commitAmazon } from '@/lib/services/import-commit';
import { buildPreview, detectKind, letter, parseLetter, convert } from '@/lib/services/import-preview';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';

const AZ = process.env.AZ_FILE ?? 'C:/Users/DELL/Downloads/AZ SHIPMENT DETAILS .xlsx';
const BL = process.env.BL_FILE ?? 'C:/Users/DELL/Downloads/BLINKIT INVENTORY REQUIRMENT.xlsx';
const has = fs.existsSync(AZ) && fs.existsSync(BL);

describe('column letters', () => {
  it('round-trips and rejects junk', () => {
    expect(letter(0)).toBe('A'); expect(letter(25)).toBe('Z'); expect(letter(26)).toBe('AA');
    expect(parseLetter('aa')).toBe(26); expect(parseLetter('1')).toBeNull(); expect(parseLetter('ABC')).toBeNull();
    expect(convert({ sku: 'D', qty: '??' })).toEqual({ sku: 3 });
  });
});

describe.skipIf(!has)('import preview', () => {
  let db: Db; const azBuf = has ? fs.readFileSync(AZ) : Buffer.alloc(0), blBuf = has ? fs.readFileSync(BL) : Buffer.alloc(0);
  beforeAll(async () => { db = (await makeTestDb()).db; }, 60000);

  it('detects each workbook and previews without writing anything', async () => {
    const az = readWorkbook(azBuf), bl = readWorkbook(blBuf);
    expect(detectKind(az)).toBe('amazon'); expect(detectKind(bl)).toBe('blinkit');
    const before = (await db.query<{ n: number }>('select count(*)::int n from products'))[0].n;
    const a = await db.tx(null, tx => buildPreview(tx, az, 'amazon', { fileName: 'a.xlsx', sha256: sha256(azBuf), size: azBuf.length }, {}));
    const b = await db.tx(null, tx => buildPreview(tx, bl, 'blinkit', { fileName: 'b.xlsx', sha256: sha256(blBuf), size: blBuf.length }, {}));
    expect((await db.query<{ n: number }>('select count(*)::int n from products'))[0].n).toBe(before);
    expect(a.out.stats.shipment_lines).toBeGreaterThan(700); expect(a.out.newSkus).toBeGreaterThan(400); expect(a.out.previous).toHaveLength(0);
    expect(b.out.stats.sto_lines).toBeGreaterThan(12000); expect(b.out.mapping.length).toBe(6); expect(b.out.mapping.every(m => m.found)).toBe(true);
    expect(a.out.mapping.find(m => m.key === 'DED3 - Data')!.fields.find(f => f.name === 'sku')!.col).toBe('D');
  }, 120000);

  it('a column override changes what is parsed, and an imported file is recognised on the next preview', async () => {
    const az = readWorkbook(azBuf);
    const good = await db.tx(null, tx => buildPreview(tx, az, 'amazon', { fileName: 'a.xlsx', sha256: sha256(azBuf), size: 1 }, {}));
    const bad = await db.tx(null, tx => buildPreview(tx, az, 'amazon', { fileName: 'a.xlsx', sha256: sha256(azBuf), size: 1 }, { 'DED3 - Data': { sku: 'C' } }));
    expect(bad.out.stats.shipment_lines).not.toBe(good.out.stats.shipment_lines);
    await db.tx(null, tx => commitAmazon(tx, parseAmazonWorkbook(az), { actor: null, fileName: 'a.xlsx', fileSha256: sha256(azBuf), snapshotDate: '2026-12-04', fgAsOpeningBalance: false }));
    const again = await db.tx(null, tx => buildPreview(tx, az, 'amazon', { fileName: 'a.xlsx', sha256: sha256(azBuf), size: 1 }, {}));
    expect(again.out.previous).toHaveLength(1); expect(again.out.newSkus).toBe(0);
  }, 240000);
});
