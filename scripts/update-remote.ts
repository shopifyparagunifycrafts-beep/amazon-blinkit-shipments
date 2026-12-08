/**
 * Brings an existing (Supabase) database up to date with this version of the app and fills in carton sizes:
 *   1. creates the saved-views table and the carton size/weight columns (migration 0005), only if they are missing;
 *   2. reads the carton size and weight of every SKU from the Blinkit workbook (ItemDataBase sheet) and stores them on the matching SKUs.
 *
 *   npx tsx --env-file=.env.remote scripts/update-remote.ts "<BLINKIT.xlsx>"   (real database, needs DATABASE_URL)
 *   PARAGE_LOCAL_DB=1 npx tsx scripts/update-remote.ts "<BLINKIT.xlsx>"        (the local test database)
 * Safe to run twice. The workbook is only read. Existing carton sizes are only filled where they are empty, never overwritten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../src/lib/db';
import { readWorkbook } from '../src/lib/import/common';
import { parseBlinkitWorkbook } from '../src/lib/import/blinkit';

const file = process.argv[2];
if (!file) { console.error('usage: tsx scripts/update-remote.ts <BLINKIT.xlsx>'); process.exit(1); }
(async () => {
  const db = getDb();
  const [{ has }] = await db.query<{ has: boolean }>(`select to_regclass('public.saved_views') is not null has`);
  if (!has) {
    const sql = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/0005_views_and_boxes.sql'), 'utf8');
    await db.tx(null, async tx => { for (const stmt of sql.split(/;\s*\n/).map(s => s.replace(/^(\s*--.*\n)+/gm, '').trim()).filter(Boolean)) await tx.query(stmt); });
    console.log('Created saved views + carton columns.');
  } else {
    await db.query(`alter table products add column if not exists box_l numeric(8,2), add column if not exists box_b numeric(8,2), add column if not exists box_h numeric(8,2), add column if not exists box_weight numeric(8,3)`);
    console.log('Saved views already exist (carton columns checked).');
  }
  const parsed = parseBlinkitWorkbook(readWorkbook(fs.readFileSync(file)));
  const rows = parsed.products.filter(p => p.boxL != null || p.boxB != null || p.boxH != null || p.boxW != null).map(p => ({ sku: p.sku, l: p.boxL, b: p.boxB, h: p.boxH, w: p.boxW }));
  const n = await db.tx(null, async tx => {
    const r = await tx.query<{ id: string }>(`
      update products p set box_l = coalesce(p.box_l, x.l), box_b = coalesce(p.box_b, x.b), box_h = coalesce(p.box_h, x.h), box_weight = coalesce(p.box_weight, x.w)
        from jsonb_to_recordset($1::jsonb) as x(sku text, l numeric, b numeric, h numeric, w numeric)
       where p.sku = x.sku returning p.id`, [JSON.stringify(rows)]);
    return r.length;
  });
  console.log(`Carton sizes: ${rows.length} SKUs in the workbook, ${n} matched SKUs updated.`);
})().then(() => process.exit(0)).catch(e => { console.error('FAILED:', (e.message ?? String(e)).replace(/postgres(ql)?:\/\/\S+/g, 'postgres://[hidden]')); process.exit(1); });
