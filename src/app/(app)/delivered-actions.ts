'use server';
import { revalidatePath } from 'next/cache';
import { getDb, readTx } from '@/lib/db';
import { guarded, requireAccess } from '@/lib/auth/session';
import { isRealDate } from '@/lib/dates';
import { today } from '@/lib/cn';
import { markDelivered, previewDelivered, type DeliveredChannel, type DeliveredPreview } from '@/lib/services/bulk-delivered';

function check(channel: DeliveredChannel, before: string) {
  if (channel !== 'blinkit' && channel !== 'amazon') throw new Error('Invalid request');
  if (!isRealDate(before)) throw new Error('Pick a valid date');
  if (before > today()) throw new Error('The date cannot be in the future');
}

export async function previewDeliveredAction(channel: DeliveredChannel, before: string) {
  return guarded<DeliveredPreview>(async () => {
    check(channel, before);
    await requireAccess(channel, 'write');
    return previewDelivered(readTx(), channel, before);
  });
}

export async function markDeliveredAction(channel: DeliveredChannel, before: string, expectedLines: number, includePlanned = false) {
  return guarded<{ lines: number }>(async () => {
    check(channel, before);
    const u = await requireAccess(channel, 'write');
    const r = await getDb().tx(u.id, async tx => {
      const out = await markDelivered(tx, u.id, channel, before, includePlanned === true);
      // what is applied must be what was confirmed; a throw rolls the whole change back
      if (out.lines !== expectedLines) throw new Error('The data changed after the preview. Check again.');
      return out;
    });
    for (const p of ['/', `/${channel}`, '/planning', '/planner']) revalidatePath(p);
    return r;
  });
}
