import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import { readWorkbook, sha256 } from '@/lib/import/common';
import { parseAmazonWorkbook } from '@/lib/import/amazon';
import { parseBlinkitWorkbook } from '@/lib/import/blinkit';
import { commitAmazon, commitBlinkit } from '@/lib/services/import-commit';
import { makeTestDb } from './helpers';
import type { Db } from '@/lib/db/types';

const AZ = process.env.AZ_FILE ?? 'C:/Users/DELL/Downloads/AZ SHIPMENT DETAILS .xlsx';
const BL = process.env.BL_FILE ?? 'C:/Users/DELL/Downloads/BLINKIT INVENTORY REQUIRMENT.xlsx';
const has = fs.existsSync(AZ) && fs.existsSync(BL);
const ACTOR = '22222222-2222-2222-2222-222222222222';
const opts = (f: string, b: Buffer) => ({ actor: ACTOR, fileName: f, fileSha256: sha256(b), snapshotDate: '2026-12-04', fgAsOpeningBalance: true });

describe.skipIf(!has)('import commit → database', () => {
  let db: Db; const counts = async () => {
    const q = async (t: string) => Number((await db.query<{ n: string }>(`select count(*)::int as n from ${t}`))[0].n);
    return { products: await q('products'), ident: await q('sku_identifiers'), ships: await q('amazon_shipments'), aItems: await q('amazon_shipment_items'), stos: await q('blinkit_stos'), bItems: await q('blinkit_sto_items'), inward: await q('inward_records'), txns: await q('inventory_transactions'), hist: await q('shipment_status_history'), wh: await q('warehouses'), restr: await q('amazon_restrictions'), sales: await q('amazon_sales_snapshots'), fba: await q('amazon_fba_stock') };
  };
  const azBuf = has ? fs.readFileSync(AZ) : Buffer.alloc(0), blBuf = has ? fs.readFileSync(BL) : Buffer.alloc(0);
  let azParsed: any, blParsed: any; let first: any;

  beforeAll(async () => {
    db = (await makeTestDb()).db;
    azParsed = parseAmazonWorkbook(readWorkbook(azBuf)); blParsed = parseBlinkitWorkbook(readWorkbook(blBuf));
    await db.tx(ACTOR, tx => commitAmazon(tx, azParsed, opts('az.xlsx', azBuf)));
    await db.tx(ACTOR, tx => commitBlinkit(tx, blParsed, opts('bl.xlsx', blBuf)));
    first = await counts();
  }, 240000);

  it('loads the expected volumes', () => {
    expect(first.ships).toBe(32); expect(first.aItems).toBe(761); expect(first.restr).toBe(azParsed.restrictedSkus.length); expect(azParsed.restrictedSkus.length).toBe(140);
    expect(first.bItems).toBe(blParsed.lines.length); expect(first.stos).toBe(blParsed.stats.sto_count);
    expect(first.products).toBeGreaterThan(600);
  });

  it('re-importing the same workbooks creates NO duplicates and posts nothing twice', async () => {
    await db.tx(ACTOR, tx => commitAmazon(tx, azParsed, opts('az.xlsx', azBuf)));
    await db.tx(ACTOR, tx => commitBlinkit(tx, blParsed, opts('bl.xlsx', blBuf)));
    const again = await counts();
    expect(again).toEqual(first);
  }, 240000);

  it('opening FG stock = workbook figure (83,000) and the balance equals the ledger', async () => {
    const [b] = await db.query<{ s: string }>(`select coalesce(sum(qty_on_hand),0)::int as s from inventory_balances`);
    expect(Number(b.s)).toBe(83000);
    const bad = await db.query(`select b.product_id from inventory_balances b
      where b.qty_on_hand <> coalesce((select sum(qty_delta) from inventory_transactions t where t.product_id=b.product_id and t.warehouse_id=b.warehouse_id),0)`);
    expect(bad).toEqual([]);
  });

  it('historical inward is stored but does not move stock; every inward row kept', async () => {
    const [r] = await db.query<{ n: string; led: string }>(`select count(*)::int n, count(txn_id)::int led from inward_records`);
    expect(Number(r.n)).toBe(153); expect(Number(r.led)).toBe(0);
  });

  it('a delivered line is stored once with status delivered; cancelled lines are not planned', async () => {
    const dup = await db.query(`select sto_id, line_key from blinkit_sto_items group by 1,2 having count(*)>1`);
    expect(dup).toEqual([]);
    const [c] = await db.query<{ n: string }>(`select count(*)::int n from blinkit_sto_items where status='planned' and cancelled_date is not null`);
    expect(Number(c.n)).toBe(0);
  });

  it('conflicting lines are held as needs_review, not silently counted', async () => {
    const [a] = await db.query<{ n: string }>(`select count(*)::int n from amazon_shipment_items where status='needs_review'`);
    expect(Number(a.n)).toBe(1);
    const [b] = await db.query<{ n: string }>(`select count(*)::int n from blinkit_sto_items where status='needs_review'`);
    expect(Number(b.n)).toBe(blParsed.stats.lines_needs_review);
  });

  it('every source row is preserved in import_rows_raw', async () => {
    const [r] = await db.query<{ n: string }>(`select count(*)::int n from import_rows_raw`);
    expect(Number(r.n)).toBeGreaterThan(20000);
    const errs = await db.query<{ n: string }>(`select count(*)::int n from import_rows_raw where outcome='error'`);
    expect(Number(errs[0].n)).toBeGreaterThan(400);
  });

  it('a later re-import that advances a known line posts the dispatch to the ledger exactly once', async () => {
    const [line] = await db.query<{ id: string; product_id: string; qty: number; shipment_ref: string }>(
      `select i.id, i.product_id, i.qty, s.shipment_ref from amazon_shipment_items i join amazon_shipments s on s.id=i.shipment_id where i.status='planned' limit 1`);
    const before = Number((await db.query<{ q: string }>(`select coalesce(sum(qty_on_hand),0)::int q from inventory_balances where product_id=$1::uuid`, [line.product_id]))[0].q);
    const mod = structuredClone(azParsed);
    for (const sh of mod.shipments) if (sh.ref === line.shipment_ref) for (const it of sh.items) if (it.status === 'planned') it.status = 'dispatched';
    await db.tx(ACTOR, tx => commitAmazon(tx, mod, opts('az2.xlsx', azBuf)));
    await db.tx(ACTOR, tx => commitAmazon(tx, mod, opts('az2.xlsx', azBuf)));
    const after = Number((await db.query<{ q: string }>(`select coalesce(sum(qty_on_hand),0)::int q from inventory_balances where product_id=$1::uuid`, [line.product_id]))[0].q);
    const lineQty = await db.query<{ q: string }>(`select coalesce(sum(i.qty),0)::int q from amazon_shipment_items i join amazon_shipments s on s.id=i.shipment_id where s.shipment_ref=$1 and i.product_id=$2::uuid and i.status='dispatched'`, [line.shipment_ref, line.product_id]);
    expect(before - after).toBe(Number(lineQty[0].q));
    const [st] = await db.query<{ status: string }>(`select status from amazon_shipment_items where id=$1::uuid`, [line.id]);
    expect(st.status).toBe('dispatched');
  }, 120000);

  it('statuses never move backwards on re-import', async () => {
    const [d] = await db.query<{ id: string }>(`select id from amazon_shipment_items where status='delivered' limit 1`);
    await db.tx(ACTOR, tx => commitAmazon(tx, azParsed, opts('az.xlsx', azBuf)));
    const [s] = await db.query<{ status: string }>(`select status from amazon_shipment_items where id=$1::uuid`, [d.id]);
    expect(s.status).toBe('delivered');
  }, 120000);
});
