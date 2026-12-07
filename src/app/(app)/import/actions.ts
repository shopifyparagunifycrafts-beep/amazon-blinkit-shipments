'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { readWorkbook, sha256 } from '@/lib/import/common';
import { parseAmazonWorkbook } from '@/lib/import/amazon';
import { parseBlinkitWorkbook } from '@/lib/import/blinkit';
import { commitAmazon, commitBlinkit } from '@/lib/services/import-commit';
import { buildPreview, detectKind, toMappings, type MappingOverrides, type PreviewResult } from '@/lib/services/import-preview';
import { today } from '@/lib/cn';

const MAX = 30 * 1024 * 1024;

async function readUpload(fd: FormData) {
  const f = fd.get('file');
  if (!(f instanceof File) || f.size === 0) throw new Error('Choose an Excel file first');
  if (f.size > MAX) throw new Error('File is larger than 30 MB');
  if (!/\.(xlsx|xlsm|xls)$/i.test(f.name)) throw new Error('Only Excel files (.xlsx, .xlsm, .xls) can be imported');
  const buf = Buffer.from(await f.arrayBuffer());
  let wb; try { wb = readWorkbook(buf); } catch { throw new Error('That file could not be read as an Excel workbook'); }
  const kind = detectKind(wb);
  if (!kind) throw new Error('This workbook does not look like the Amazon shipment file or the Blinkit inventory file (no known sheet names found)');
  let over: MappingOverrides = {};
  try { const raw = String(fd.get('mappings') ?? '{}'); over = JSON.parse(raw); } catch { throw new Error('Invalid column mapping'); }
  return { wb, kind, over, meta: { fileName: f.name.slice(0, 200), sha256: sha256(buf), size: f.size } };
}

/** Step 1: read everything, change nothing. */
export async function previewImportAction(fd: FormData) {
  return guarded<PreviewResult>(async () => {
    await requireAccess('import', 'write');
    const { wb, kind, over, meta } = await readUpload(fd);
    return (await getDb().tx(null, tx => buildPreview(tx, wb, kind, meta, over))).out;
  });
}

/** Step 2: the person confirmed the preview. The file is re-read and must be byte-identical to the one previewed. */
export async function commitImportAction(fd: FormData) {
  return guarded<{ batchId: string; summary: Record<string, number>; kind: string }>(async () => {
    const u = await requireAccess('import', 'write');
    if (fd.get('confirm') !== 'yes') throw new Error('Tick the confirmation box to import');
    const { wb, kind, over, meta } = await readUpload(fd);
    if (fd.get('expectedSha') !== meta.sha256) throw new Error('The file differs from the one you previewed. Preview it again.');
    const date = String(fd.get('snapshotDate') ?? '');
    const snapshotDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today();
    if (snapshotDate > today()) throw new Error('The report date cannot be in the future');
    const opts = { actor: u.id, fileName: meta.fileName, fileSha256: meta.sha256, snapshotDate, fgAsOpeningBalance: fd.get('fgOpening') === 'yes' };
    const r = await getDb().tx(u.id, async tx => {
      const m = toMappings(over) as any;
      if (kind === 'amazon') {
        const p = parseAmazonWorkbook(wb, m);
        if (p.issues.some(i => i.code === 'missing_sheet' && i.severity === 'error')) throw new Error('Required sheets are missing; nothing was imported');
        return commitAmazon(tx, p, opts);
      }
      const p = parseBlinkitWorkbook(wb, m);
      if (p.issues.some(i => i.code === 'missing_sheet' && i.severity === 'error')) throw new Error('Required sheets are missing; nothing was imported');
      return commitBlinkit(tx, p, opts);
    });
    for (const p of ['/', '/amazon', '/blinkit', '/planning', '/import', '/sku-master', '/warehouse', '/inward']) revalidatePath(p);
    return { ...r, kind };
  });
}

export async function resolveMappingAction(queueId: number, sku: string) {
  return guarded(async () => {
    const u = await requireAccess('import', 'write');
    const s = sku.trim().toUpperCase();
    let backfilledLines = 0;
    if (!Number.isInteger(queueId) || !s) throw new Error('Enter the SKU this identifier belongs to');
    await getDb().tx(u.id, async tx => {
      const [p] = await tx.query<{ id: string }>(`select id from products where sku = $1`, [s]);
      if (!p) throw new Error(`SKU ${s} does not exist in the SKU Master`);
      const [q] = await tx.query<{ raw_value: string; kind: string }>(`select raw_value, kind from sku_mapping_queue where id = $1 and resolved_product_id is null`, [queueId]);
      if (!q) throw new Error('Already resolved');
      if (['upc', 'asin', 'item_code'].includes(q.kind)) {
        const taken = await tx.query<{ sku: string }>(`select p.sku from sku_identifiers i join products p on p.id = i.product_id where i.kind = $1::identifier_kind and i.value = $2`, [q.kind, q.raw_value]);
        if (taken.length && taken[0].sku !== s) throw new Error(`${q.raw_value} is already linked to ${taken[0].sku}`);
        await tx.query(`insert into sku_identifiers (product_id, kind, value, channel) values ($1::uuid,$2::identifier_kind,$3,'manual') on conflict (kind, value) do nothing`, [p.id, q.kind, q.raw_value]);
      }
      let backfilled = 0;
      if (q.kind === 'upc' || q.kind === 'item_code') {
        const col = q.kind === 'upc' ? 'upc' : 'item_code';
        const r = await tx.query(`update blinkit_sto_items set product_id = $1::uuid where product_id is null and ${col} = $2 returning 1`, [p.id, q.raw_value]);
        backfilled = r.length;
      }
      await tx.query(`update sku_mapping_queue set resolved_product_id = $2::uuid, resolved_by = $3::uuid, resolved_at = now() where id = $1`, [queueId, p.id, u.id]);
      return backfilled;
    }).then(n => { backfilledLines = n; });
    revalidatePath('/import'); revalidatePath('/blinkit'); revalidatePath('/planning');
    return { backfilledLines };
  });
}
