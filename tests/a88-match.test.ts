import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { listA88Links, saveA88Links } from '@/lib/services/a88-links';
import { combineA88, parsePairs, resolver, suggester } from '@/lib/a88-match';

const ACTOR = '77777777-7777-7777-7777-777777777777';
const ours = [{ id: 'p1', sku: 'CUP-1', onHand: 100 }, { id: 'p2', sku: 'PLATE-2', onHand: 5 }, { id: 'p3', sku: 'BOWL(RED)', onHand: 0 }, { id: 'p4', sku: 'BOWL(BLUE)', onHand: 0 }];
const line = (sku: string, amazon: number, blinkit: number) => ({ sku, name: sku + ' name', amazon, blinkit, loose: 0, total: amazon + blinkit });

describe('A-88 SKU matching', () => {
  it('uses the saved match first, then the same spelling, and adds several A-88 codes under one SKU', () => {
    const links = [{ a88: 'KAP-BADA', productId: 'p1', sku: 'CUP-1' }, { a88: 'KAP-CHOTA', productId: 'p1', sku: 'CUP-1' }];
    const rows = combineA88([line('kap-bada', 3, 0), line('KAP-CHOTA', 0, 4), line('plate-2', 2, 0), line('UNKNOWN', 9, 0)], links, ours);
    expect(rows).toMatchObject([
      { sku: 'CUP-1', a88: 'kap-bada, KAP-CHOTA', amazon: 3, blinkit: 4, total: 7, a16: 100, both: 107 },
      { sku: 'PLATE-2', total: 2, a16: 5, both: 7 },
      { sku: null, a88: 'UNKNOWN', total: 9, a16: 0, both: 9 },
    ]);
    expect(resolver(links, ours)('Plate-2').how).toBe('same');
  });
  it('suggests only when one SKU fits', () => {
    const suggest = suggester(ours);
    expect(suggest('CUP-1 (OLD)-FG')).toBe('CUP-1');
    expect(suggest('BOWL(GREEN)')).toBeNull();   // two of ours look like it
    expect(suggest('NOTHING')).toBeNull();
  });
  it('reads two pasted columns, skipping the heading', () => {
    expect(parsePairs('A-88 SKU\tOur SKU\r\nKAP\tCUP-1\nX,PLATE-2\nY = CUP-1\nLONELY')).toEqual({ pairs: [{ a88: 'KAP', sku: 'CUP-1' }, { a88: 'X', sku: 'PLATE-2' }, { a88: 'Y', sku: 'CUP-1' }], bad: ['LONELY'] });
  });
});

describe('A-88 SKU matching, saved', () => {
  let db: Db;
  beforeAll(async () => {
    db = (await makeTestDb()).db;
    await db.query(`insert into profiles (id, email, role) values ($1::uuid, 'm@y.z', 'super_admin')`, [ACTOR]);
    for (const s of ['CUP-1', 'PLATE-2']) await db.query(`insert into products (sku, display_sku, name) values ($1,$1,$1)`, [s]);
  }, 60000);
  it('saves, changes and removes; an unknown SKU is reported and not stored', async () => {
    const save = (pairs: { a88: string; sku: string }[]) => db.tx(ACTOR, tx => saveA88Links(tx, ACTOR, 'M', pairs));
    expect(await save([{ a88: 'kap', sku: 'cup-1' }, { a88: 'zzz', sku: 'NOPE' }])).toEqual({ saved: 1, removed: 0, unknown: ['ZZZ → NOPE'] });
    await save([{ a88: 'KAP', sku: 'PLATE-2' }]);
    expect(await db.tx(null, listA88Links)).toMatchObject([{ a88: 'KAP', sku: 'PLATE-2' }]);
    expect((await save([{ a88: 'Kap', sku: '' }])).removed).toBe(1);
    expect(await db.tx(null, listA88Links)).toEqual([]);
    expect((await db.query<any>(`select count(*)::int n from audit_logs where entity = 'a88_sku_match'`))[0].n).toBe(3);
  });
});
