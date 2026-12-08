'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { today } from '@/lib/cn';
import type { PlannerKind } from '@/lib/import/planner-file';
import { readUploadedFile } from '@/lib/upload';
import { analyse, commitFile, manualAdjust, type Channel, type PreviewOut } from '@/lib/services/planner';

/** The planner takes two files: one sales file (7 / 15 / 30 day columns) and one stock file. */
const KINDS: PlannerKind[] = ['sales_all', 'inventory'];
/** Only the Amazon planner is offered (Blinkit does not use one), so every request is treated as Amazon. */
const channelOf = (_v: unknown): Channel => 'amazon';
/** Amazon planner needs Amazon access, Blinkit planner needs Blinkit access. */
const moduleOf = (c: Channel) => (c === 'blinkit' ? 'blinkit' : 'amazon') as 'blinkit' | 'amazon';

const kindOf = (fd: FormData): PlannerKind => { const k = String(fd.get('kind')) as PlannerKind; if (!KINDS.includes(k)) throw new Error('Unknown file type'); return k; };

/** Step 1 — read the file and show what would happen. Nothing is saved. */
export async function previewPlannerAction(fd: FormData) {
  return guarded<PreviewOut>(async () => {
    const ch = channelOf(fd.get('channel'));
    await requireAccess(moduleOf(ch), 'write');
    const { buf, name, override } = await readUploadedFile(fd);
    const a = await getDb().tx(null, tx => analyse(tx, kindOf(fd), buf, name, override, ch));
    const { items: _items, ...out } = a; void _items;
    return out;
  });
}

/** Step 2 — the person looked at the preview and pressed Import. The file must be identical to the one previewed. */
export async function commitPlannerAction(fd: FormData) {
  return guarded(async () => {
    const ch = channelOf(fd.get('channel'));
    const u = await requireAccess(moduleOf(ch), 'write');
    const { buf, name, override } = await readUploadedFile(fd);
    const date = String(fd.get('date') ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Choose the date this file is as of');
    if (date > today()) throw new Error('The date cannot be in the future');
    const r = await getDb().tx(u.id, async tx => {
      const a = await analyse(tx, kindOf(fd), buf, name, override, ch);
      if (a.sha256 !== fd.get('expectedSha')) throw new Error('The file is different from the one you checked. Check it again.');
      return commitFile(tx, a, { actor: u.id, date, replaceMissing: fd.get('replaceMissing') === 'yes', fileName: name, sha256: a.sha256 });
    });
    for (const p of ['/planner', '/amazon', '/blinkit', '/', '/planning']) revalidatePath(p);
    return r;
  });
}

const qty = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Error(`${label} must be a number from 0 to 10,000,000`);
  return Math.round(n * 100) / 100;
};

/** Manual correction of one SKU's sales (7/15/30) and/or current stock. */
export async function manualAdjustAction(productId: string, e: { s7?: unknown; s15?: unknown; s30?: unknown; stock?: unknown }, channel: unknown = 'amazon') {
  return guarded(async () => {
    const ch = channelOf(channel);
    const u = await requireAccess(moduleOf(ch), 'write');
    if (!/^[0-9a-f-]{36}$/i.test(productId)) throw new Error('Invalid request');
    const edit = { s7: qty(e.s7, '7-day sales'), s15: qty(e.s15, '15-day sales'), s30: qty(e.s30, '30-day sales'), stock: qty(e.stock, 'Stock') };
    if (Object.values(edit).every(v => v === null)) throw new Error('Change at least one number');
    await getDb().tx(u.id, tx => manualAdjust(tx, u.id, productId, edit, today(), ch));
    for (const p of ['/planner', '/amazon', '/blinkit', '/', '/planning']) revalidatePath(p);
  });
}
