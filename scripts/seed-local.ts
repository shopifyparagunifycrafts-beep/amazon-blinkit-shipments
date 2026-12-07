/**
 * Seeds the LOCAL development database from the two Excel workbooks.
 *   npx tsx scripts/seed-local.ts "<AZ file>" "<Blinkit file>" [YYYY-MM-DD snapshot date]
 * Stop `npm run dev` first (the embedded database allows one process at a time).
 */
import fs from 'node:fs';
process.env.PARAGE_LOCAL_DB = '1';
import { getLocalDb } from '../src/lib/db/local';
import { readWorkbook, sha256 } from '../src/lib/import/common';
import { parseAmazonWorkbook } from '../src/lib/import/amazon';
import { parseBlinkitWorkbook } from '../src/lib/import/blinkit';
import { commitAmazon, commitBlinkit } from '../src/lib/services/import-commit';

const [az, bl, date] = process.argv.slice(2);
if (!az || !bl) { console.error('usage: tsx scripts/seed-local.ts <AZ.xlsx> <BLINKIT.xlsx> [snapshot-date]'); process.exit(1); }
const snapshotDate = date ?? new Date().toISOString().slice(0, 10);
const ACTOR = '00000000-0000-0000-0000-000000000001';
(async () => {
  const db = await getLocalDb();
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int n from import_batches');
  if (n > 0) { console.log('Local database already has imports; delete the .local-db folder to start over.'); return; }
  const a = fs.readFileSync(az), b = fs.readFileSync(bl);
  const opt = (f: string, buf: Buffer) => ({ actor: ACTOR, fileName: f, fileSha256: sha256(buf), snapshotDate, fgAsOpeningBalance: true });
  console.log('Importing Amazon workbook…'); console.log((await db.tx(ACTOR, tx => commitAmazon(tx, parseAmazonWorkbook(readWorkbook(a)), opt('AZ SHIPMENT DETAILS.xlsx', a)))).summary);
  console.log('Importing Blinkit workbook…'); console.log((await db.tx(ACTOR, tx => commitBlinkit(tx, parseBlinkitWorkbook(readWorkbook(b)), opt('BLINKIT INVENTORY REQUIRMENT.xlsx', b)))).summary);
  console.log('Done.');
})().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
