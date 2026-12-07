import { describe, it, expect, beforeAll } from 'vitest';
import * as XLSX from 'xlsx';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';
import { readWorkbook, sha256 } from '@/lib/import/common';
import { addIdentifier, commitSkuImport, createProduct, parseSkuSheet, planSkuImport, updateProduct, SKU_TEMPLATE_HEADERS } from '@/lib/services/sku-master';

const ACTOR = '33333333-3333-3333-3333-333333333333';
const book = (rows: unknown[][]) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'SKU Master'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
const H = [...SKU_TEMPLATE_HEADERS];
const row = (o: Record<string, unknown>) => H.map(h => o[h] ?? null);

describe('SKU master', () => {
  let db: Db;
  beforeAll(async () => { db = (await makeTestDb()).db; }, 60000);

  it('creates, validates and edits a product', async () => {
    const id = await db.tx(ACTOR, tx => createProduct(tx, { sku: ' abc-1 ', name: 'Alpha', box_qty: 12, sourcing: 'manufacture' }));
    expect((await db.query<any>('select sku, display_sku, box_qty from products where id=$1::uuid', [id]))[0]).toMatchObject({ sku: 'ABC-1', display_sku: 'abc-1', box_qty: 12 });
    await expect(db.tx(ACTOR, tx => createProduct(tx, { sku: 'ABC-1' }))).rejects.toThrow(/already exists/);
    await expect(db.tx(ACTOR, tx => createProduct(tx, { sku: 'X', box_qty: 0 }))).rejects.toThrow();
    await db.tx(ACTOR, tx => updateProduct(tx, id, { moq: 50, unit_cost: '12.5', sourcing: 'purchase' }));
    expect((await db.query<any>('select moq, unit_cost::float c, sourcing::text s from products where id=$1::uuid', [id]))[0]).toEqual({ moq: 50, c: 12.5, s: 'purchase' });
    await expect(db.tx(ACTOR, tx => updateProduct(tx, id, { sourcing: 'nonsense' }))).rejects.toThrow();
    await expect(db.tx(ACTOR, tx => updateProduct(tx, id, { moq: -5 }))).rejects.toThrow();
    const audit = await db.query<any>(`select count(*)::int n from audit_logs where entity='products' and entity_id=$1 and actor=$2::uuid`, [id, ACTOR]);
    expect(audit[0].n).toBeGreaterThanOrEqual(2);
  });

  it('identifiers are unique across SKUs', async () => {
    const a = await db.tx(ACTOR, tx => createProduct(tx, { sku: 'IDA' })), b = await db.tx(ACTOR, tx => createProduct(tx, { sku: 'IDB' }));
    await db.tx(ACTOR, tx => addIdentifier(tx, a, 'upc', '8901234567890'));
    await expect(db.tx(ACTOR, tx => addIdentifier(tx, b, 'upc', '8901234567890'))).rejects.toThrow(/already linked to IDA/);
    await expect(db.tx(ACTOR, tx => addIdentifier(tx, a, 'upc', '8901234567890'))).rejects.toThrow(/already on this SKU/);
  });

  it('Excel import: creates, updates, never clears blanks, flags conflicts/duplicates/errors, sets stock once', async () => {
    const buf = book([H,
      row({ SKU: 'imp-1', Name: 'One', UPC: '111', 'Box Qty': 6, Sourcing: 'manufacture', 'FG Stock (set to)': 40 }),
      row({ SKU: 'IMP-2', Name: 'Two', UPC: '222', MOQ: 100, Active: 'N' }),
      row({ SKU: 'IMP-1', Name: 'dup of one' }),                         // duplicate
      row({ SKU: 'IMP-3', UPC: '111' }),                                   // UPC owned by IMP-1 (same file) → conflict
      row({ SKU: 'IMP-4', 'Box Qty': 'abc' }),                             // invalid number
      row({ SKU: 'IMP-5', Sourcing: 'magic' }),                            // invalid value
      row({ Name: 'no sku' }),                                             // missing SKU
    ]);
    const wb = readWorkbook(buf); const parsed = parseSkuSheet(wb);
    expect(parsed.drafts.map(d => d.sku)).toEqual(['IMP-1', 'IMP-2', 'IMP-3']);
    const codes = parsed.issues.map(i => i.code).sort();
    expect(codes).toEqual(['duplicate_sku', 'invalid_number', 'invalid_value', 'missing_sku']);
    const planned = await db.tx(null, tx => planSkuImport(tx, parsed.drafts));
    expect(planned.plan.map(p => p.action)).toEqual(['create', 'create', 'create']);
    expect(planned.plan[2].conflicts[0]).toMatch(/UPC 111 already belongs to IMP-1/);
    const meta = { fileName: 'skus.xlsx', sha256: sha256(buf) };
    const r1 = await db.tx(ACTOR, tx => commitSkuImport(tx, ACTOR, meta, parsed, planned));
    expect(r1.summary).toMatchObject({ created: 3, identifiers_added: 2, identifier_conflicts: 1, stock_set: 1 });
    const q = async (sku: string) => (await db.query<any>(`select p.*, coalesce((select sum(qty_on_hand) from inventory_balances b where b.product_id=p.id),0)::int fg from products p where sku=$1`, [sku]))[0];
    expect(await q('IMP-1')).toMatchObject({ display_sku: 'imp-1', name: 'One', box_qty: 6, fg: 40 });
    expect(await q('IMP-2')).toMatchObject({ active: false, moq: 100 });
    expect((await db.query<any>(`select count(*)::int n from sku_identifiers where value='111'`))[0].n).toBe(1);
    expect((await db.query<any>(`select txn_type::text t from inventory_transactions where remarks like 'Factory stock set%'`))[0].t).toBe('opening_balance');

    // second file: blanks must not clear, stock is set by difference, unchanged rows are recognised
    const buf2 = book([H, row({ SKU: 'IMP-1', 'FG Stock (set to)': 55 }), row({ SKU: 'IMP-2', Name: 'Two' })]);
    const p2 = parseSkuSheet(readWorkbook(buf2)); const pl2 = await db.tx(null, tx => planSkuImport(tx, p2.drafts));
    expect(pl2.plan.map(p => [p.sku, p.action])).toEqual([['IMP-1', 'update'], ['IMP-2', 'unchanged']]);
    await db.tx(ACTOR, tx => commitSkuImport(tx, ACTOR, { fileName: 'b.xlsx', sha256: sha256(buf2) }, p2, pl2));
    expect(await q('IMP-1')).toMatchObject({ name: 'One', box_qty: 6, fg: 55 });
    // identical file again: nothing to do, no second posting
    const pl3 = await db.tx(null, tx => planSkuImport(tx, p2.drafts));
    expect(pl3.plan.every(p => p.action === 'unchanged')).toBe(true);
    const r3 = await db.tx(ACTOR, tx => commitSkuImport(tx, ACTOR, { fileName: 'b.xlsx', sha256: sha256(buf2) }, p2, pl3));
    expect(r3.summary).toMatchObject({ created: 0, updated: 0, stock_set: 0 });
    expect((await q('IMP-1')).fg).toBe(55);
    expect((await db.query<any>(`select count(*)::int n from inventory_transactions t join products p on p.id=t.product_id where p.sku='IMP-1'`))[0].n).toBe(2);
  }, 120000);
});
