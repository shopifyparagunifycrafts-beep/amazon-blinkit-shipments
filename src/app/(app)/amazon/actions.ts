'use server';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/lib/db';
import { guarded, requireAccess, requireUser } from '@/lib/auth/session';
import { canChangeRestriction, assertCan } from '@/lib/auth/permissions';
import { today } from '@/lib/cn';
import { readDate } from '@/lib/dates';
import { publicMessage } from '@/lib/safe-error';
import { godownOf, type Godown } from '@/lib/godowns';
import { loadSettings } from '@/lib/services/settings';
import { amazonPlanRows, createShipment, deletePlan, savePlan, setAmazonLineStatus, setRestriction } from '@/lib/services/amazon';
import { channelRestrictions, setRestrictionChannels } from '@/lib/services/restrictions';
import { analyseShipmentFile, commitShipmentFile, createShipmentBySku, editShipmentLine, type ShipPreview } from '@/lib/services/shipments';
import { readUploadedFile } from '@/lib/upload';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timeOf = (v?: string | null) => (v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
/** A date from a form: empty → null; anything that is not a real day between 2020 and 2100 is refused with a clear message. */
const date = (v?: string | null) => readDate(v, 'Date') ?? null;
const done = () => { for (const p of ['/amazon', '/', '/planning', '/warehouse']) revalidatePath(p); };

export async function createShipmentAction(input: { ref: string; appointmentDate?: string | null; appointmentTime?: string | null; items: { productId: string; qty: number }[] }) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    if (!Array.isArray(input.items) || input.items.length > 500 || !input.items.every(i => uuid.test(i.productId) && Number.isFinite(i.qty))) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, async tx => {
      const settings = await loadSettings(tx);
      const rows = new Map((await amazonPlanRows(tx, settings)).map(r => [r.productId, r]));
      const items = input.items.map(i => { const r = rows.get(i.productId); const qty = Math.round(i.qty); return { productId: i.productId, qty, boxQty: r && r.boxQty > 0 ? Math.ceil(qty / r.boxQty) : null }; });
      return createShipment(tx, u.id, { ref: input.ref.slice(0, 60), appointmentDate: date(input.appointmentDate), appointmentTime: timeOf(input.appointmentTime), items });
    });
    done(); return r;
  });
}

export async function savePlanAction(name: string, adjust: Record<string, { qty?: number | null; remarks?: string }>) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    const clean: Record<string, { qty?: number | null; remarks?: string }> = {};
    for (const [k, v] of Object.entries(adjust ?? {})) {
      if (!uuid.test(k)) continue;
      const q = v.qty == null ? null : Math.round(Number(v.qty));
      if (q != null && (!Number.isFinite(q) || q < 0)) throw new Error('Adjusted quantities must be zero or more');
      clean[k] = { qty: q, remarks: v.remarks?.slice(0, 300) };
    }
    const id = await getDb().tx(u.id, async tx => {
      const settings = await loadSettings(tx);
      const rows = await amazonPlanRows(tx, settings);
      for (const r of rows) if (r.restricted && clean[r.productId]?.qty) throw new Error(`${r.sku} is restricted and cannot be planned`);
      return savePlan(tx, u.id, (name.trim() || `Plan ${today()}`).slice(0, 120), settings, rows, clean);
    });
    revalidatePath('/amazon'); return { id };
  });
}

export async function deletePlanAction(id: string) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    if (!uuid.test(id)) throw new Error('Invalid request');
    await getDb().tx(u.id, tx => deletePlan(tx, u.id, id));
    revalidatePath('/amazon');
  });
}

export async function lineStatusAction(itemId: string, to: 'planned' | 'dispatched' | 'delivered' | 'cancelled', on?: string | null, from?: Godown) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    await getDb().tx(u.id, tx => setAmazonLineStatus(tx, u.id, itemId, to, date(on), undefined, godownOf(from)));
    done();
  });
}

export async function bulkLineStatusAction(itemIds: string[], to: 'dispatched' | 'delivered' | 'cancelled', on?: string | null, from?: Godown) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    if (!Array.isArray(itemIds) || !itemIds.length || itemIds.length > 500 || !itemIds.every(i => uuid.test(i))) throw new Error('Invalid request');
    let ok = 0; const failed: string[] = [];
    for (const id of itemIds) {
      try { await getDb().tx(u.id, tx => setAmazonLineStatus(tx, u.id, id, to, date(on), undefined, godownOf(from))); ok++; } catch (e) { failed.push(publicMessage(e)); }
    }
    done(); return { ok, failed: failed.length, firstError: failed[0] ?? null };
  });
}

export async function restrictionAction(productId: string, restricted: boolean, reason: string) {
  return guarded(async () => {
    const u = await requireUser();
    if (!uuid.test(productId)) throw new Error('Invalid request');
    if (restricted) assertCan(u, 'amazon', 'write'); else if (!canChangeRestriction(u)) throw new Error('Only an authorised user (Amazon approve right) can lift a restriction');
    if (!restricted && !reason.trim()) throw new Error('Give a reason for lifting the restriction');
    await getDb().tx(u.id, tx => setRestriction(tx, u.id, productId, restricted, reason.trim().slice(0, 300) || null));
    done();
  });
}

export async function addRestrictionsAction(skus: string, amazon: boolean, blinkit: boolean, reason: string) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    const list = [...new Set(skus.split(/[,;\n\t]+/).map(s => s.trim().toUpperCase()).filter(Boolean))];
    if (!list.length || (!amazon && !blinkit)) throw new Error('Enter a SKU');
    await getDb().tx(u.id, async tx => {
      const found = await tx.query<{ id: string; sku: string }>(`select id, sku from products where sku = any($1::text[])`, [list]);
      const missing = list.filter(s => !found.some(f => f.sku === s));
      if (missing.length) throw new Error(`Not in the SKU Master: ${missing.join(', ')}`);
      const now = await channelRestrictions(tx);
      // adding a channel never takes another one away
      for (const p of found) {
        const cur = now.find(r => r.product_id === p.id);
        await setRestrictionChannels(tx, u.id, [p.id], { amazon: amazon || !!cur?.amazon, blinkit: blinkit || !!cur?.blinkit }, reason.trim().slice(0, 300) || null);
      }
    });
    done();
  });
}

export async function restrictionChannelsAction(productIds: string[], amazon: boolean, blinkit: boolean, reason: string) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    if (!productIds.length || productIds.length > 2000 || !productIds.every(i => uuid.test(i))) throw new Error('Invalid request');
    await getDb().tx(u.id, async tx => {
      if (!amazon && !canChangeRestriction(u)) {
        const lifting = await tx.query(`select 1 from amazon_restrictions where restricted and product_id = any($1::uuid[]) limit 1`, [productIds]);
        if (lifting.length) throw new Error('Only an authorised user (Amazon approve right) can lift an Amazon restriction');
      }
      if (!amazon && !reason.trim()) {
        const lifting = await tx.query(`select 1 from amazon_restrictions where restricted and product_id = any($1::uuid[]) limit 1`, [productIds]);
        if (lifting.length) throw new Error('Give a reason for lifting the restriction');
      }
      await setRestrictionChannels(tx, u.id, productIds, { amazon, blinkit }, reason.trim().slice(0, 300) || null);
    });
    done(); revalidatePath('/planner');
  });
}

// ---- manual shipment creation, shipment files and edits ------------------------------------------------

export async function createShipmentBySkuAction(input: { ref: string; appointmentDate?: string | null; appointmentTime?: string | null; items: { sku: string; qty: number }[] }) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    if (!Array.isArray(input.items) || input.items.length > 500) throw new Error('Invalid request');
    const r = await getDb().tx(u.id, tx => createShipmentBySku(tx, u.id, { ref: String(input.ref ?? '').slice(0, 60), appointmentDate: date(input.appointmentDate), appointmentTime: timeOf(input.appointmentTime), items: input.items.map(i => ({ sku: String(i.sku ?? '').slice(0, 80), qty: Number(i.qty) })) }));
    done(); return r;
  });
}

export async function previewShipmentFileAction(fd: FormData) {
  return guarded<ShipPreview>(async () => {
    await requireAccess('amazon', 'write');
    const { buf, name, override } = await readUploadedFile(fd);
    return getDb().tx(null, tx => analyseShipmentFile(tx, buf, name, override, String(fd.get('defaultRef') ?? '').slice(0, 60)));
  });
}

export async function commitShipmentFileAction(fd: FormData) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    const { buf, name, override } = await readUploadedFile(fd);
    const r = await getDb().tx(u.id, async tx => {
      const a = await analyseShipmentFile(tx, buf, name, override, String(fd.get('defaultRef') ?? '').slice(0, 60));
      if (a.sha256 !== fd.get('expectedSha')) throw new Error('The file is different from the one you checked. Check it again.');
      return commitShipmentFile(tx, u.id, a);
    });
    done(); revalidatePath('/planner'); return r;
  });
}

export async function editShipmentLineAction(itemId: string, e: { qty?: number | null; apptDate?: string | null; apptTime?: string | null; dispatchDate?: string | null; deliveredDate?: string | null; shipmentRef?: string }) {
  return guarded(async () => {
    const u = await requireAccess('amazon', 'write');
    if (!uuid.test(itemId)) throw new Error('Invalid request');
    const d = (v: string | null | undefined) => readDate(v, 'Date');
    const qty = e.qty == null || (e.qty as unknown) === '' ? null : Math.round(Number(e.qty));
    if (qty != null && !Number.isFinite(qty)) throw new Error('Quantity must be a number');
    await getDb().tx(u.id, tx => editShipmentLine(tx, u.id, itemId, { qty, apptDate: d(e.apptDate), apptTime: e.apptTime === undefined ? undefined : e.apptTime === null || e.apptTime === '' ? null : (timeOf(e.apptTime) ?? (() => { throw new Error('Enter the appointment time as HH:MM'); })()), dispatchDate: d(e.dispatchDate), deliveredDate: d(e.deliveredDate), shipmentRef: e.shipmentRef === undefined ? undefined : String(e.shipmentRef) }, today()));
    done(); revalidatePath('/planner');
  });
}
