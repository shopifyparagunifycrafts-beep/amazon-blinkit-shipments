import type { Tx } from '../db/types';
import { toDate } from '../engine/normalize';
import { detectMapping, extract, readTable, toHHMM, type Mapping } from '../import/planner-file';
import { sha256 } from '../import/common';
import { audit } from './audit';
import { createShipment } from './amazon';
import { productIndex } from './planner';
import { today as istToday } from '../cn';
import { isRealDate, notBefore } from '../dates';

const EPS = 1e-9;
export interface ShipGroup { ref: string; appt: string | null; apptTime: string | null; exists: boolean; items: { productId: string; sku: string; qty: number; boxes: number | null; restricted: boolean }[]; units: number }
export interface ShipAnalysis {
  fileName: string; sha256: string; sheet: string; headerRow: number; columns: { index: number; name: string }[]; mapping: Mapping;
  groups: ShipGroup[]; lines: number; units: number; combined: number;
  unknown: { row: number; value: string }[]; unknownCount: number; bad: { row: number; reason: string }[]; badCount: number; noRef: number;
  problems: string[]; blocking: string[];
}
export type ShipPreview = Omit<ShipAnalysis, never>;

/** Reads a shipment file (Shipment ID, SKU, Qty, optional date / boxes) and checks every line before anything is saved. */
export async function analyseShipmentFile(tx: Tx, buf: Buffer, fileName: string, override: Partial<Record<keyof Mapping, number | null>>, defaultRef: string): Promise<ShipAnalysis> {
  const t = readTable(buf);
  const mapping = { ...detectMapping('shipments', t.headers, t.rows), ...override } as Mapping;
  const problems: string[] = [];
  if (mapping.sku === null && mapping.asin === null && mapping.upc === null) problems.push('Choose which column holds the SKU.');
  if (mapping.value === null) problems.push('Choose the quantity column.');
  if (mapping.ref === null && !defaultRef.trim()) problems.push('This file has no Shipment ID column — type a Shipment ID below to use for every row, or choose the column.');
  const { recs, bad } = problems.length ? { recs: [], bad: [] } : extract('shipments', t, mapping);
  const idx = await productIndex(tx);
  const unknown: { row: number; value: string }[] = []; let unknownCount = 0, combined = 0, noRef = 0;
  const map = new Map<string, { ref: string; appt: string | null; apptTime: string | null; items: Map<string, { productId: string; qty: number; boxes: number | null }> }>();
  for (const r of recs) {
    const ref = (r.ref ?? defaultRef).trim();
    if (!ref) { noRef++; continue; }
    const pid = idx.resolve(r);
    if (!pid) { unknownCount++; if (unknown.length < 40) unknown.push({ row: r.rowNo, value: r.sku ?? r.asin ?? r.upc ?? '?' }); continue; }
    const q = Math.round(r.value ?? 0);
    if (!(q > 0)) { bad.push({ rowNo: r.rowNo, reason: 'quantity is zero or blank' }); continue; }
    let g = map.get(ref); if (!g) { g = { ref, appt: null, apptTime: null, items: new Map() }; map.set(ref, g); }
    g.appt ??= toDate(r.date); g.apptTime ??= toHHMM(r.time);
    const cur = g.items.get(pid);
    if (cur) { combined++; cur.qty += q; cur.boxes = r.box != null && cur.boxes != null ? cur.boxes + Math.round(r.box) : null; } else g.items.set(pid, { productId: pid, qty: q, boxes: r.box != null ? Math.round(r.box) : null });
  }
  const ids = [...new Set([...map.values()].flatMap(g => [...g.items.keys()]))];
  const [prod, restr, exist] = ids.length ? await Promise.all([
    tx.query<{ id: string; box_qty: number }>(`select id, box_qty from products where id = any($1::uuid[])`, [ids]),
    tx.query<{ product_id: string }>(`select product_id from amazon_restrictions where restricted and product_id = any($1::uuid[])`, [ids]),
    tx.query<{ shipment_ref: string }>(`select shipment_ref from amazon_shipments where shipment_ref = any($1::text[])`, [[...map.keys()]]),
  ]) : [[], [], []];
  const boxOf = new Map(prod.map(p => [p.id, p.box_qty])); const restricted = new Set(restr.map(r => r.product_id)); const exists = new Set(exist.map(e => e.shipment_ref));
  const groups: ShipGroup[] = [...map.values()].map(g => ({ ref: g.ref, appt: g.appt, apptTime: g.apptTime, exists: exists.has(g.ref), units: [...g.items.values()].reduce((a, i) => a + i.qty, 0),
    items: [...g.items.values()].map(i => { const bq = boxOf.get(i.productId) ?? 0; return { productId: i.productId, sku: idx.name.get(i.productId) ?? '', qty: i.qty, boxes: i.boxes ?? (bq > 0 ? Math.ceil(i.qty / bq - EPS) : null), restricted: restricted.has(i.productId) }; }) }));
  const blocking: string[] = [];
  if (!problems.length && !groups.length) problems.push('No usable rows were found in this file.');
  for (const g of groups) { if (g.exists) blocking.push(`Shipment ${g.ref} already exists — use a new Shipment ID, or edit the existing shipment.`); const rs = g.items.filter(i => i.restricted).map(i => i.sku); if (rs.length) blocking.push(`Shipment ${g.ref} has restricted SKUs that cannot be shipped: ${rs.join(', ')}`); }
  if (unknownCount) blocking.push(`${unknownCount} rows have SKUs that are not in the SKU Master — add them first, or remove those rows.`);
  if (noRef) blocking.push(`${noRef} rows have no Shipment ID.`);
  return { fileName, sha256: sha256(buf), sheet: t.sheet, headerRow: t.headerRow, columns: t.headers.map((name, index) => ({ index, name: name || `(column ${index + 1})` })), mapping, groups,
    lines: groups.reduce((a, g) => a + g.items.length, 0), units: groups.reduce((a, g) => a + g.units, 0), combined, unknown, unknownCount, bad: bad.slice(0, 30).map(b => ({ row: b.rowNo, reason: b.reason })), badCount: bad.length, noRef, problems, blocking };
}

/** All-or-nothing: either every shipment in the file is created, or none. */
export async function commitShipmentFile(tx: Tx, actor: string, a: ShipAnalysis) {
  if (a.problems.length) throw new Error(a.problems[0]);
  if (a.blocking.length) throw new Error(a.blocking[0]);
  let lines = 0;
  for (const g of a.groups) { const r = await createShipment(tx, actor, { ref: g.ref, appointmentDate: g.appt, appointmentTime: g.apptTime, items: g.items.map(i => ({ productId: i.productId, qty: i.qty, boxQty: i.boxes })) }); lines += r.lines; }
  const [u] = await tx.query<{ id: string }>(`insert into planner_uploads (kind, file_name, file_sha256, snapshot_date, rows_read, skus_matched, rows_unmatched, rows_invalid, summary, created_by) values ('shipments',$1,$2,$8::date,$3,$4,0,$5,$6::jsonb,$7::uuid) returning id`,
    [a.fileName.slice(0, 200), a.sha256, lines, lines, a.badCount, JSON.stringify({ shipments: a.groups.map(g => g.ref) }), actor, istToday()]);
  await audit(tx, actor, 'upload', 'planner_upload', u.id, null, { kind: 'shipments', file: a.fileName, shipments: a.groups.length, lines });
  return { shipments: a.groups.length, lines };
}

/** Manual shipment by typing SKUs (SKU or ASIN) and quantities. */
export async function createShipmentBySku(tx: Tx, actor: string, o: { ref: string; appointmentDate?: string | null; appointmentTime?: string | null; items: { sku: string; qty: number }[] }) {
  const idx = await productIndex(tx);
  const unknown: string[] = []; const merged = new Map<string, number>();
  for (const i of o.items) {
    const q = Math.round(Number(i.qty)); if (!String(i.sku ?? '').trim() && !q) continue;
    const pid = idx.resolve({ sku: String(i.sku ?? ''), asin: null, upc: null });
    if (!pid) { unknown.push(String(i.sku).trim() || '(blank)'); continue; }
    if (!(q > 0)) throw new Error(`Enter a quantity above zero for ${idx.name.get(pid)}`);
    merged.set(pid, (merged.get(pid) ?? 0) + q);
  }
  if (unknown.length) throw new Error(`Not in the SKU Master: ${unknown.join(', ')}`);
  const ids = [...merged.keys()];
  const prod = ids.length ? await tx.query<{ id: string; box_qty: number }>(`select id, box_qty from products where id = any($1::uuid[])`, [ids]) : [];
  const boxOf = new Map(prod.map(p => [p.id, p.box_qty]));
  return createShipment(tx, actor, { ref: o.ref, appointmentDate: o.appointmentDate ?? null, appointmentTime: o.appointmentTime ?? null, items: ids.map(id => { const bq = boxOf.get(id) ?? 0; return { productId: id, qty: merged.get(id)!, boxQty: bq > 0 ? Math.ceil(merged.get(id)! / bq - EPS) : null }; }) });
}

/** Manual edit of one shipment line and/or its shipment's appointment. Quantity can only change while the line is still only planned. */
export async function editShipmentLine(tx: Tx, actor: string, itemId: string, e: { qty?: number | null; apptDate?: string | null; apptTime?: string | null; dispatchDate?: string | null; deliveredDate?: string | null; shipmentRef?: string }, today: string) {
  const [it] = await tx.query<any>(`select i.id, i.status, i.qty, i.dispatch_date::text dd, i.delivered_date::text dl, i.shipment_id, s.shipment_ref, s.appointment_date::text appt, s.appointment_time appt_time, p.box_qty, p.display_sku sku
      from amazon_shipment_items i join amazon_shipments s on s.id = i.shipment_id join products p on p.id = i.product_id where i.id = $1::uuid for update of i`, [itemId]);
  if (!it) throw new Error('Line not found');
  const ref = e.shipmentRef?.replace(/\s+/g, ' ').trim();
  if (e.shipmentRef !== undefined && ref !== it.shipment_ref) {              // renames the whole shipment, all its lines with it
    if (!ref || ref.length > 80) throw new Error('Enter the shipment ID (up to 80 characters)');   // names may carry the FC: "FBA15… - BOM5"
    const taken = await tx.query(`select 1 from amazon_shipments where upper(shipment_ref) = upper($1) and id <> $2::uuid`, [ref, it.shipment_id]);
    if (taken.length) throw new Error(`Shipment ${ref} already exists`);
    await tx.query(`update amazon_shipments set shipment_ref = $2 where id = $1::uuid`, [it.shipment_id, ref]);
    await audit(tx, actor, 'update', 'amazon_shipments', it.shipment_id, { shipment_ref: it.shipment_ref }, { shipment_ref: ref });
  }
  if (e.qty != null && e.qty !== it.qty) {
    if (it.status !== 'planned') throw new Error('Quantity can only be changed before the shipment is dispatched. Cancel the line and create a new one if needed.');
    if (!Number.isInteger(e.qty) || e.qty <= 0 || e.qty > 10_000_000) throw new Error('Quantity must be a whole number above zero');
    await tx.query(`update amazon_shipment_items set qty = $2, box_qty = $3 where id = $1::uuid`, [itemId, e.qty, it.box_qty > 0 ? Math.ceil(e.qty / it.box_qty - EPS) : null]);
  }
  if (e.dispatchDate !== undefined && e.dispatchDate !== it.dd) {
    if (!['dispatched', 'delivered'].includes(it.status)) throw new Error('A dispatch date only exists once the line is dispatched');
    if (e.dispatchDate && e.dispatchDate > today) throw new Error('The dispatch date cannot be in the future');
    if (!e.dispatchDate) throw new Error('A dispatched line needs a dispatch date');
    if (!isRealDate(e.dispatchDate)) throw new Error('Enter a valid dispatch date');
    notBefore(e.deliveredDate !== undefined ? e.deliveredDate : it.dl, e.dispatchDate, 'The delivery date', 'the dispatch date');
    await tx.query(`update amazon_shipment_items set dispatch_date = $2::date where id = $1::uuid`, [itemId, e.dispatchDate]);
  }
  if (e.deliveredDate !== undefined && e.deliveredDate !== it.dl) {
    if (it.status !== 'delivered') throw new Error('A delivery date only exists once the line is delivered');
    if (!e.deliveredDate || e.deliveredDate > today) throw new Error('Enter a delivery date that is not in the future');
    if (!isRealDate(e.deliveredDate)) throw new Error('Enter a valid delivery date');
    notBefore(e.deliveredDate, e.dispatchDate !== undefined ? e.dispatchDate : it.dd, 'The delivery date', 'the dispatch date');
    await tx.query(`update amazon_shipment_items set delivered_date = $2::date where id = $1::uuid`, [itemId, e.deliveredDate]);
  }
  if (e.apptTime !== undefined && e.apptTime !== (it.appt_time ?? null)) {
    if (e.apptTime !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(e.apptTime)) throw new Error('Enter the appointment time as HH:MM');
    await tx.query(`update amazon_shipments set appointment_time = $2 where id = $1::uuid`, [it.shipment_id, e.apptTime]);
    await audit(tx, actor, 'update', 'amazon_shipments', it.shipment_id, { shipment: it.shipment_ref, appointment_time: it.appt_time ?? null }, { shipment: it.shipment_ref, appointment_time: e.apptTime });
  }
  if (e.apptDate !== undefined && e.apptDate !== it.appt) {
    if (e.apptDate !== null && !isRealDate(e.apptDate)) throw new Error('Enter a valid appointment date');
    await tx.query(`update amazon_shipments set appointment_date = $2::date where id = $1::uuid`, [it.shipment_id, e.apptDate]);
    await audit(tx, actor, 'update', 'amazon_shipments', it.shipment_id, { shipment: it.shipment_ref, appointment_date: it.appt }, { shipment: it.shipment_ref, appointment_date: e.apptDate });
  }
}
