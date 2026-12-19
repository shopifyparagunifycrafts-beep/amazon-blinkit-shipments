import { describe, it, expect, beforeAll } from 'vitest';
import * as XLSX from 'xlsx';
import { existsSync, readFileSync } from 'node:fs';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { readWorkbook } from '@/lib/import/common';
import { parseDimensionSheet } from '@/lib/import/dimensions';
import { commitDimensionImport, listDimensions, planDimensionImport } from '@/lib/services/blinkit-dims';

const ACTOR = '77777777-7777-7777-7777-777777777777';
const FILE = 'C:/Users/DELL/Downloads/BLINKIT INVENTORY REQUIRMENT.xlsx';

const book = (rows: unknown[][]) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'ItemDataBase'); return wb; };
const HEAD = ['UPC', 'SKU', 'ITEM CODE', null, 'SKU', 'BOX L', 'BOX B', 'BOX H', 'BOX W', 'VW', 'DW', 'PKG'];

describe('carton sizes from the ItemDataBase sheet', () => {
  it('reads sizes, joins repeated SKUs, skips bad rows', () => {
    const r = parseDimensionSheet(book([HEAD,
      [1, 'a-1', 11, null, 'a-1', 14, 14, 8, 23.3, 0, 0, 50],
      [2, 'a-1', 12, null, 'a-1', 14, 14, 8, 23.3, 0, 0, 50],      // same SKU, another UPC
      [3, 'a-2', 13, null, 'a-2', 14, null, 8, 5, 0, 0, 10],        // partial size
      [4, 'a-3', 14, null, 'a-3', -1, 5, 5, 5, 0, 0, 10],           // not valid
      [5, 'a-4', 15, null, 'a-4', 10, 10, 10, null, 0, 0, null],    // no weight, no pkg
    ]));
    expect(r.rows.map(x => x.sku)).toEqual(['A-1', 'A-2', 'A-4']);
    expect(r.rows[0]).toMatchObject({ l: 14, b: 14, h: 8, w: 23.3, boxQty: 50 });
    expect(r.rows[1]).toMatchObject({ l: null, b: null, h: null, w: 5 });
    expect(r.rows[2]).toMatchObject({ l: 10, w: null, boxQty: null });
    expect(r.issues.map(i => i.code).sort()).toEqual(['invalid_value', 'partial_size']);
    expect(parseDimensionSheet(XLSX.utils.book_new() as any).issues[0].code).toBe('missing_sheet');
  });

  describe('plan and apply', () => {
    let db: Db;
    const sheet = [
      { sku: 'D-EMPTY', display: 'D-EMPTY', l: 14, b: 14, h: 8, w: 23.3, boxQty: 50 },
      { sku: 'D-HAS', display: 'D-HAS', l: 20, b: 20, h: 20, w: 9, boxQty: 6 },
      { sku: 'D-NEW', display: 'D-NEW', l: 10, b: 11, h: 12, w: 3, boxQty: 4 },
      { sku: 'D-SAME', display: 'D-SAME', l: 5, b: 5, h: 5, w: 1, boxQty: 2 },
    ];
    beforeAll(async () => {
      db = (await makeTestDb()).db;
      await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'd@y.z', 'super_admin')`, [ACTOR]);
      await db.query(`insert into products (sku, display_sku, box_qty, sold_on_blinkit) values ('D-EMPTY','D-EMPTY',1,true)`);
      await db.query(`insert into products (sku, display_sku, box_qty, box_l, box_b, box_h, box_weight, sold_on_blinkit) values ('D-HAS','D-HAS',12,15,15,15,7,true)`);
      await db.query(`insert into products (sku, display_sku, box_qty, box_l, box_b, box_h, box_weight, sold_on_blinkit) values ('D-SAME','D-SAME',2,5,5,5,1,true)`);
    }, 60000);

    it('"fill empty" only fills blanks and never changes what is there; nothing is written by the plan', async () => {
      const p = await db.tx(null, tx => planDimensionImport(tx, sheet, { mode: 'fill', boxQty: false, create: true }));
      const by = Object.fromEntries(p.items.map(i => [i.sku, i]));
      expect(by['D-EMPTY']).toMatchObject({ action: 'fill', apply: true, next: { l: 14, b: 14, h: 8, w: 23.3, boxQty: 50 } });   // pcs/carton was the default 1 → filled
      expect(by['D-HAS']).toMatchObject({ action: 'differs', apply: false, next: { l: 15, w: 7, boxQty: 12 } });
      expect(by['D-NEW']).toMatchObject({ action: 'create', apply: true });
      expect(by['D-SAME']).toMatchObject({ action: 'same', apply: false });
      expect(p.counts).toMatchObject({ fill: 1, differs: 1, create: 1, same: 1 });
      expect((await db.query<any>(`select box_l from products where sku = 'D-EMPTY'`))[0].box_l).toBeNull();
      const off = await db.tx(null, tx => planDimensionImport(tx, sheet, { mode: 'fill', boxQty: false, create: false }));
      expect(off.items.find(i => i.sku === 'D-NEW')).toMatchObject({ action: 'skip', apply: false });
    });

    it('applies, leaves "differs" rows alone, and a second run changes nothing', async () => {
      const opts = { mode: 'fill' as const, boxQty: false, create: true };
      const p = await db.tx(null, tx => planDimensionImport(tx, sheet, opts));
      expect(await db.tx(ACTOR, tx => commitDimensionImport(tx, ACTOR, p.items, { fileName: 't.xlsx', sha256: 'x', opts }))).toEqual({ updated: 1, created: 1 });
      const rows = await db.tx(null, tx => listDimensions(tx));
      const get = (s: string) => rows.find((r: any) => r.sku === s) as any;
      expect(get('D-EMPTY')).toMatchObject({ l: 14, b: 14, h: 8, w: 23.3, boxQty: 50 });
      expect(get('D-HAS')).toMatchObject({ l: 15, w: 7, boxQty: 12 });                     // untouched
      expect(get('D-NEW')).toMatchObject({ l: 10, b: 11, h: 12, w: 3, boxQty: 4 });
      const again = await db.tx(null, tx => planDimensionImport(tx, sheet, opts));
      expect(again.items.filter(i => i.apply)).toHaveLength(0);
    });

    it('"overwrite" makes the app match the sheet; pcs/carton only when asked', async () => {
      const a = await db.tx(null, tx => planDimensionImport(tx, sheet, { mode: 'overwrite', boxQty: false, create: false }));
      expect(a.items.find(i => i.sku === 'D-HAS')).toMatchObject({ action: 'update', apply: true, next: { l: 20, b: 20, h: 20, w: 9, boxQty: 12 } });
      const b = await db.tx(null, tx => planDimensionImport(tx, sheet, { mode: 'overwrite', boxQty: true, create: false }));
      expect(b.items.find(i => i.sku === 'D-HAS')!.next.boxQty).toBe(6);
      await db.tx(ACTOR, tx => commitDimensionImport(tx, ACTOR, b.items, { fileName: 't.xlsx', sha256: 'x', opts: { mode: 'overwrite', boxQty: true, create: false } }));
      expect((await db.query<any>(`select box_l::float l, box_qty from products where sku = 'D-HAS'`))[0]).toMatchObject({ l: 20, box_qty: 6 });
    });
  });

  it.skipIf(!existsSync(FILE))('reads every SKU of the real workbook', () => {
    const r = parseDimensionSheet(readWorkbook(readFileSync(FILE)));
    expect(r.rows.length).toBeGreaterThan(100);
    expect(r.rows.every(x => x.l && x.b && x.h && x.w && x.boxQty)).toBe(true);
    const baby = r.rows.find(x => x.sku === 'PARAGIMPBABY')!;
    expect(baby).toMatchObject({ l: 14, b: 14, h: 8, w: 23.3, boxQty: 50 });
  });
});
