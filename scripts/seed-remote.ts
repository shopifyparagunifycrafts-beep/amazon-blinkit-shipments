/**
 * Loads the two Excel workbooks into the REAL (Supabase) database — the same import the Import Center does.
 *   npx tsx scripts/seed-remote.ts "<AZ file>" "<Blinkit file>" [YYYY-MM-DD snapshot date]   (needs DATABASE_URL in the environment)
 *   npx tsx scripts/seed-remote.ts --check "<AZ file>" "<Blinkit file>"                      (only reads the files, touches no database)
 * The workbooks are only read, never changed. Refuses to run if the database already has imports.
 */
import fs from 'node:fs';
import { getDb } from '../src/lib/db';
import { readWorkbook, sha256 } from '../src/lib/import/common';
import { parseAmazonWorkbook } from '../src/lib/import/amazon';
import { parseBlinkitWorkbook } from '../src/lib/import/blinkit';
import { commitAmazon, commitBlinkit } from '../src/lib/services/import-commit';

const args = process.argv.slice(2); const check = args[0] === '--check'; if (check) args.shift();
const [az, bl, date] = args;
if (!az || !bl) { console.error('usage: tsx scripts/seed-remote.ts [--check] <AZ.xlsx> <BLINKIT.xlsx> [snapshot-date]'); process.exit(1); }
const snapshotDate = date ?? new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const ACTOR = '00000000-0000-0000-0000-0000000000a0';   // the fixed "open access" user
(async () => {
  const a = fs.readFileSync(az), b = fs.readFileSync(bl);
  const pa = parseAmazonWorkbook(readWorkbook(a)), pb = parseBlinkitWorkbook(readWorkbook(b));
  if (check) { console.log('Amazon workbook read OK'); console.log('Blinkit workbook read OK'); console.log('(--check: nothing was written)'); return; }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  if (process.env.PARAGE_LOCAL_DB === '1') throw new Error('PARAGE_LOCAL_DB is set — this script is for the real database');
  const db = getDb();
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int n from import_batches');
  if (n > 0) throw new Error('The database already has imports. Nothing was changed. Use the Import Center for further files.');
  const opt = (f: string, buf: Buffer) => ({ actor: ACTOR, fileName: f, fileSha256: sha256(buf), snapshotDate, fgAsOpeningBalance: true });
  console.log('Importing Amazon workbook…'); console.log((await db.tx(ACTOR, tx => commitAmazon(tx, pa, opt('AZ SHIPMENT DETAILS.xlsx', a)))).summary);
  console.log('Importing Blinkit workbook…'); console.log((await db.tx(ACTOR, tx => commitBlinkit(tx, pb, opt('BLINKIT INVENTORY REQUIRMENT.xlsx', b)))).summary);
  console.log('Done.');
})().then(() => process.exit(0)).catch(e => { console.error('FAILED:', e.message ?? e); process.exit(1); });
