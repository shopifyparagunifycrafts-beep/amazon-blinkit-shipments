import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { addBlinkitWarehouses, blinkitWarehouseCode, blinkitWarehouses } from '@/lib/services/blinkit';

const ACTOR = '55555555-5555-5555-5555-555555555555';
const NAMES = ['Ahmedabad A3 - Feeder Warehouse', 'Lucknow L6 - Feeder Warehouse', 'Farukhnagar F3 - Feeder Warehouse'];

describe('adding Blinkit warehouses', () => {
  let db: Db;
  beforeAll(async () => { db = (await makeTestDb()).db; }, 60000);

  it('uses the same code the Excel import gives a warehouse of that name', () => {
    expect(blinkitWarehouseCode('Ahmedabad A3 - Feeder Warehouse')).toBe('BL-AHMEDABAD-A3-FEEDER-WAREHOUSE');
    expect(blinkitWarehouseCode('Farukhnagar F3 - Feeder Warehouse')).toBe('BL-FARUKHNAGAR-F3-FEEDER-WAREHOUSE');
  });

  it('adds new warehouses, leaves existing ones (any capitalisation) alone, and audits the additions', async () => {
    await db.query(`insert into warehouses (code, name, kind) values ('BL-OLD','Old Warehouse','blinkit_wh')`);
    const r = await db.tx(ACTOR, tx => addBlinkitWarehouses(tx, ACTOR, [...NAMES, '  lucknow  l6 - feeder warehouse ', 'old warehouse']));
    expect(r.added).toEqual(NAMES);
    expect(r.existing).toEqual(['old warehouse']);       // the repeated Lucknow line is folded into the first one
    const list = await db.tx(null, tx => blinkitWarehouses(tx));
    expect(list.map(w => w.name)).toEqual(['Ahmedabad A3 - Feeder Warehouse', 'Farukhnagar F3 - Feeder Warehouse', 'Lucknow L6 - Feeder Warehouse', 'Old Warehouse']);
    expect((await db.query<{ name: string }>(`select name from warehouses where code = 'BL-OLD'`))[0].name).toBe('Old Warehouse');   // untouched
    expect(Number((await db.query<{ n: number }>(`select count(*)::int n from audit_logs where entity = 'warehouses' and action = 'create'`))[0].n)).toBe(3);
  });

  it('running it again changes nothing', async () => {
    const r = await db.tx(ACTOR, tx => addBlinkitWarehouses(tx, ACTOR, NAMES));
    expect(r.added).toEqual([]); expect(r.existing).toEqual(NAMES);
    expect(Number((await db.query<{ n: number }>(`select count(*)::int n from warehouses where kind = 'blinkit_wh'`))[0].n)).toBe(4);
  });

  it('refuses empty and silly names', async () => {
    await expect(db.tx(ACTOR, tx => addBlinkitWarehouses(tx, ACTOR, ['  ', '']))).rejects.toThrow(/Enter the warehouse name/);
    await expect(db.tx(ACTOR, tx => addBlinkitWarehouses(tx, ACTOR, ['--']))).rejects.toThrow(/3 to 80 characters/);
    await expect(db.tx(ACTOR, tx => addBlinkitWarehouses(tx, ACTOR, ['---']))).rejects.toThrow(/letters or numbers/);
  });
});
