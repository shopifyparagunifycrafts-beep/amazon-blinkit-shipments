import type { Tx } from '../db/types';
import { normSku, normId } from '../engine/normalize';
import type { Settings } from '../engine/settings';
import { amazonPlanRows } from './amazon';
import { blinkitRestricted } from './restrictions';
import { amazonReplenishment } from '../engine/amazon';
import { KIND_LABEL, detectMapping, extract, readTable, type Mapping, type PlannerKind, type Rec, type Table } from '../import/planner-file';
import { sha256 } from '../import/common';
import { audit } from './audit';

/** Which sales channel a planner screen / file belongs to. */
export type Channel = 'amazon' | 'blinkit';
const SALES_TABLE: Record<Channel, string> = { amazon: 'amazon_sales_snapshots', blinkit: 'blinkit_sales_snapshots' };

// ---------------------------------------------------------------- matching

/** SKU → product id, plus ASIN / UPC / item-code / alias → product id. Everything is matched ignoring case and spaces. */
export async function productIndex(tx: Tx) {
  const [ps, ids] = await Promise.all([
    tx.query<{ id: string; sku: string; display_sku: string | null }>(`select id, sku, display_sku from products`),
    tx.query<{ product_id: string; value: string }>(`select product_id, upper(value) value from sku_identifiers`),
  ]);
  const bySku = new Map(ps.map(p => [p.sku, p.id]));
  const byId = new Map(ids.map(i => [i.value, i.product_id]));
  const name = new Map(ps.map(p => [p.id, p.display_sku ?? p.sku]));
  const resolve = (r: { sku: string | null; asin: string | null; upc: string | null }): string | null => {
    const s = normSku(r.sku); if (s && bySku.has(s)) return bySku.get(s)!;
    for (const v of [r.asin, r.upc, r.sku]) { const n = normId(v)?.toUpperCase(); if (n && byId.has(n)) return byId.get(n)!; }
    return null;
  };
  return { resolve, name };
}

// ---------------------------------------------------------------- analysis (shared by preview and commit)

export interface Item { productId: string; sku: string; v: number | null; v7: number | null; v15: number | null; v30: number | null; transit: number; fc: string }
export interface Analysis {
  channel: Channel; kind: PlannerKind; fileName: string; sha256: string; sheet: string; headerRow: number;
  columns: { index: number; name: string }[]; mapping: Mapping;
  rowsRead: number; matchedSkus: number; combined: number; units: number;
  unmatched: { row: number; value: string }[]; unmatchedCount: number; bad: { row: number; reason: string }[]; badCount: number;
  sample: { sku: string; v: string }[]; items: Item[]; problems: string[]; empty: boolean;
  /** SKUs that are not in the file but currently have sales / stock — they become 0 when “missing = 0” is chosen. */
  missing: number;
}
export type PreviewOut = Omit<Analysis, 'items'>;

const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

export async function analyse(tx: Tx, kind: PlannerKind, buf: Buffer, fileName: string, override: Partial<Record<keyof Mapping, number | null>> = {}, channel: Channel = 'amazon'): Promise<Analysis> {
  const t: Table = readTable(buf);
  const mapping = { ...detectMapping(kind, t.headers, t.rows), ...override } as Mapping;
  const problems: string[] = [];
  if (mapping.sku === null && mapping.asin === null && mapping.upc === null) problems.push('Choose which column holds the SKU (or ASIN).');
  if (kind === 'sales_all') { if (mapping.v7 === null && mapping.v15 === null && mapping.v30 === null) problems.push('Choose at least one sales column (7, 15 or 30 days).'); }
  else if (kind === 'sales7' || kind === 'sales15' || kind === 'sales30' || kind === 'inventory') { if (mapping.value === null) problems.push(kind === 'inventory' ? 'Choose the stock quantity column.' : 'Choose the units-sold column.'); }
  const { recs, bad } = problems.length ? { recs: [] as Rec[], bad: [] } : extract(kind, t, mapping);
  const idx = await productIndex(tx);

  const unmatched: { row: number; value: string }[] = []; let unmatchedCount = 0; let combined = 0;
  const map = new Map<string, Item>();
  for (const r of recs) {
    const pid = idx.resolve(r);
    if (!pid) { unmatchedCount++; if (unmatched.length < 40) unmatched.push({ row: r.rowNo, value: r.sku ?? r.asin ?? r.upc ?? '?' }); continue; }
    const fc = (kind === 'inventory' ? (r.fc ?? (channel === 'blinkit' ? 'ALL' : 'UPLOAD')) : '').toUpperCase();
    const key = pid + '|' + fc; const cur = map.get(key);
    if (cur) { combined++; cur.v = add(cur.v, r.value); cur.v7 = add(cur.v7, r.v7); cur.v15 = add(cur.v15, r.v15); cur.v30 = add(cur.v30, r.v30); cur.transit += r.transit ?? 0; }
    else map.set(key, { productId: pid, sku: idx.name.get(pid) ?? '', v: r.value, v7: r.v7, v15: r.v15, v30: r.v30, transit: r.transit ?? 0, fc });
  }
  const items = [...map.values()];
  const matchedSkus = new Set(items.map(i => i.productId)).size;
  const units = items.reduce((a, i) => a + (i.v ?? 0) + (i.v7 ?? 0) + (i.v15 ?? 0) + (i.v30 ?? 0), 0);
  if (!problems.length && !recs.length) problems.push('The file has no data rows under the headings.');
  if (!problems.length && !items.length) problems.push('None of the SKUs in this file match the SKU Master. Check the SKU column choice, or add the SKUs first (SKU Master → Import).');
  const ids = [...new Set(items.map(i => i.productId))];
  const missing = kind === 'shipments' || !ids.length ? 0
    : kind === 'inventory' ? (await tx.query<{ n: number }>(channel === 'blinkit'
        ? `select count(distinct product_id)::int n from blinkit_stock_snapshots where snapshot_date = (select max(snapshot_date) from blinkit_stock_snapshots) and qty > 0 and product_id <> all($1::uuid[])`
        : `select count(distinct product_id)::int n from amazon_fba_stock where snapshot_date = (select max(snapshot_date) from amazon_fba_stock) and ending_balance + in_transit_between_fc > 0 and product_id <> all($1::uuid[])`, [ids]))[0].n
    : (await channelProductIds(tx, channel)).filter(id => !ids.includes(id)).length;
  return {
    channel, kind, fileName, sha256: sha256(buf), sheet: t.sheet, headerRow: t.headerRow, columns: t.headers.map((name, index) => ({ index, name: name || `(column ${index + 1})` })), mapping,
    rowsRead: recs.length + bad.length, matchedSkus, combined, units, unmatched, unmatchedCount, bad: bad.slice(0, 30).map(b => ({ row: b.rowNo, reason: b.reason })), badCount: bad.length,
    sample: items.slice(0, 8).map(i => ({ sku: i.sku, v: kind === 'sales_all' ? `${i.v7 ?? '–'} / ${i.v15 ?? '–'} / ${i.v30 ?? '–'}` : kind === 'inventory' ? `${i.v ?? 0}${i.fc !== 'UPLOAD' && i.fc !== 'ALL' ? ` @ ${i.fc}` : ''}` : String(i.v ?? 0) })),
    items, problems, empty: !items.length, missing,
  };
}

// ---------------------------------------------------------------- commit

export interface CommitOpts { actor: string; date: string; replaceMissing: boolean; fileName: string; sha256: string }
export interface CommitResult { updated: number; zeroed: number; carried: number; uploadId: string }

async function channelProductIds(tx: Tx, channel: Channel): Promise<string[]> {
  const q = channel === 'blinkit'
    ? `select p.id from products p where p.active and (p.sold_on_blinkit or exists (select 1 from blinkit_sales_snapshots s where s.product_id = p.id) or exists (select 1 from blinkit_stock_snapshots f where f.product_id = p.id))`
    : `select p.id from products p where p.active and (p.sold_on_amazon or exists (select 1 from amazon_sales_snapshots s where s.product_id = p.id) or exists (select 1 from amazon_fba_stock f where f.product_id = p.id))`;
  return (await tx.query<{ id: string }>(q)).map(r => r.id);
}

/** Writes one row per SKU into amazon_sales_snapshots for `date`. A window the file does not cover keeps its previous value. */
async function writeSales(tx: Tx, rows: { pid: string; v7: number | null; v15: number | null; v30: number | null }[], date: string, source: string, channel: Channel) {
  const T = SALES_TABLE[channel];
  for (let i = 0; i < rows.length; i += 1000) {
    await tx.query(`
      insert into ${T} (product_id, snapshot_date, sales_7d, sales_15d, sales_30d, source)
      select x.pid::uuid, $2::date, coalesce(x.v7, p.sales_7d, 0), coalesce(x.v15, p.sales_15d, 0), coalesce(x.v30, p.sales_30d, 0), $3
        from jsonb_to_recordset($1::jsonb) as x(pid text, v7 numeric, v15 numeric, v30 numeric)
        left join lateral (select s.sales_7d, s.sales_15d, s.sales_30d from ${T} s where s.product_id = x.pid::uuid and s.snapshot_date <= $2::date order by s.snapshot_date desc limit 1) p on true
      on conflict (product_id, snapshot_date) do update set sales_7d = excluded.sales_7d, sales_15d = excluded.sales_15d, sales_30d = excluded.sales_30d, source = excluded.source`,
      [JSON.stringify(rows.slice(i, i + 1000)), date, source]);
  }
}

/** Stock file → amazon_fba_stock. The snapshot date can never go back in time. */
async function commitAmazonStock(tx: Tx, a: Analysis, o: CommitOpts) {
  let zeroed = 0, carried = 0;
  const [{ max }] = await tx.query<{ max: string | null }>(`select max(snapshot_date)::text max from amazon_fba_stock`);
  if (max && o.date < max) throw new Error(`The stock date ${o.date} is older than the current stock (${max}). Use ${max} or a later date.`);
  const ids = [...new Set(a.items.map(i => i.productId))];
  await tx.query(`delete from amazon_fba_stock where snapshot_date = $1::date and product_id = any($2::uuid[])`, [o.date, ids]);
  if (o.replaceMissing && max === o.date) zeroed = (await tx.query(`delete from amazon_fba_stock where snapshot_date = $1::date and product_id <> all($2::uuid[]) returning 1`, [o.date, ids])).length;
  else if (o.replaceMissing) zeroed = (await tx.query(`select 1 from amazon_fba_stock where snapshot_date = $1::date and ending_balance + in_transit_between_fc > 0 and product_id <> all($2::uuid[])`, [max ?? o.date, ids])).length;
  if (!o.replaceMissing && max && max < o.date) carried = (await tx.query(`insert into amazon_fba_stock (snapshot_date, product_id, fc_code, in_transit_between_fc, ending_balance)
      select $1::date, product_id, fc_code, in_transit_between_fc, ending_balance from amazon_fba_stock where snapshot_date = $2::date and product_id <> all($3::uuid[]) returning 1`, [o.date, max, ids])).length;
  for (let i = 0; i < a.items.length; i += 1000) {
    await tx.query(`insert into amazon_fba_stock (snapshot_date, product_id, fc_code, in_transit_between_fc, ending_balance)
      select $2::date, x.pid::uuid, x.fc, x.tr, x.q from jsonb_to_recordset($1::jsonb) as x(pid text, fc text, tr int, q int)
      on conflict (snapshot_date, product_id, fc_code) do update set in_transit_between_fc = excluded.in_transit_between_fc, ending_balance = excluded.ending_balance`,
      [JSON.stringify(a.items.slice(i, i + 1000).map(x => ({ pid: x.productId, fc: x.fc, tr: Math.round(x.transit), q: Math.round(x.v ?? 0) }))), o.date]);
  }
  return { updated: ids.length, zeroed, carried };
}

/** Same for Blinkit: stock held at Blinkit warehouses → blinkit_stock_snapshots. */
async function commitBlinkitStock(tx: Tx, a: Analysis, o: CommitOpts) {
  let zeroed = 0, carried = 0;
  const [{ max }] = await tx.query<{ max: string | null }>(`select max(snapshot_date)::text max from blinkit_stock_snapshots`);
  if (max && o.date < max) throw new Error(`The stock date ${o.date} is older than the current stock (${max}). Use ${max} or a later date.`);
  const ids = [...new Set(a.items.map(i => i.productId))];
  await tx.query(`delete from blinkit_stock_snapshots where snapshot_date = $1::date and product_id = any($2::uuid[])`, [o.date, ids]);
  if (o.replaceMissing && max === o.date) zeroed = (await tx.query(`delete from blinkit_stock_snapshots where snapshot_date = $1::date and product_id <> all($2::uuid[]) returning 1`, [o.date, ids])).length;
  else if (o.replaceMissing) zeroed = (await tx.query(`select distinct product_id from blinkit_stock_snapshots where snapshot_date = $1::date and qty > 0 and product_id <> all($2::uuid[])`, [max ?? o.date, ids])).length;
  if (!o.replaceMissing && max && max < o.date) carried = (await tx.query(`insert into blinkit_stock_snapshots (snapshot_date, product_id, warehouse, qty)
      select $1::date, product_id, warehouse, qty from blinkit_stock_snapshots where snapshot_date = $2::date and product_id <> all($3::uuid[]) returning 1`, [o.date, max, ids])).length;
  for (let i = 0; i < a.items.length; i += 1000) {
    await tx.query(`insert into blinkit_stock_snapshots (snapshot_date, product_id, warehouse, qty)
      select $2::date, x.pid::uuid, x.wh, x.q from jsonb_to_recordset($1::jsonb) as x(pid text, wh text, q int)
      on conflict (snapshot_date, product_id, warehouse) do update set qty = excluded.qty`,
      [JSON.stringify(a.items.slice(i, i + 1000).map(x => ({ pid: x.productId, wh: x.fc || 'ALL', q: Math.round(x.v ?? 0) }))), o.date]);
  }
  return { updated: ids.length, zeroed, carried };
}

export async function commitFile(tx: Tx, a: Analysis, o: CommitOpts): Promise<CommitResult> {
  if (a.problems.length) throw new Error(a.problems[0]);
  let updated = 0, zeroed = 0, carried = 0;
  const source = `upload:${o.fileName}`.slice(0, 200);
  if (a.kind === 'inventory') {
    ({ updated, zeroed, carried } = a.channel === 'blinkit' ? await commitBlinkitStock(tx, a, o) : await commitAmazonStock(tx, a, o));
  } else {
    const w = a.kind === 'sales7' ? 'v7' : a.kind === 'sales15' ? 'v15' : a.kind === 'sales30' ? 'v30' : null;
    const rows = a.items.map(i => ({ pid: i.productId, v7: w === 'v7' ? i.v : i.v7, v15: w === 'v15' ? i.v : i.v15, v30: w === 'v30' ? i.v : i.v30 }));
    if (o.replaceMissing) {
      const have = new Set(rows.map(r => r.pid));
      const zeros = (await channelProductIds(tx, a.channel)).filter(id => !have.has(id));
      const z = (on: boolean) => (on ? 0 : null);
      const cover = { v7: w === 'v7' || (w === null && a.mapping.v7 !== null), v15: w === 'v15' || (w === null && a.mapping.v15 !== null), v30: w === 'v30' || (w === null && a.mapping.v30 !== null) };
      for (const pid of zeros) rows.push({ pid, v7: z(cover.v7), v15: z(cover.v15), v30: z(cover.v30) });
      zeroed = zeros.length;
    }
    await writeSales(tx, rows, o.date, source, a.channel);
    updated = a.items.length;
  }
  const [u] = await tx.query<{ id: string }>(`insert into planner_uploads (channel, kind, file_name, file_sha256, snapshot_date, rows_read, skus_matched, rows_unmatched, rows_invalid, summary, created_by) values ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10::jsonb,$11::uuid) returning id`,
    [a.channel, a.kind, o.fileName.slice(0, 200), o.sha256, o.date, a.rowsRead, a.matchedSkus, a.unmatchedCount, a.badCount, JSON.stringify({ updated, zeroed, carried, replaceMissing: o.replaceMissing, mapping: a.mapping, unmatched: a.unmatched.slice(0, 20).map(x => x.value) }), o.actor]);
  await audit(tx, o.actor, 'upload', 'planner_upload', u.id, null, { channel: a.channel, kind: a.kind, file: o.fileName, date: o.date, updated, zeroed });
  return { updated, zeroed, carried, uploadId: u.id };
}

// ---------------------------------------------------------------- manual edit

export interface ManualEdit { s7?: number | null; s15?: number | null; s30?: number | null; stock?: number | null }

/** Manual correction of one SKU's sales and/or stock. Old and new values go to the audit log. */
export async function manualAdjust(tx: Tx, actor: string, productId: string, e: ManualEdit, today: string, channel: Channel = 'amazon') {
  const [p] = await tx.query<{ display_sku: string | null; sku: string }>(`select display_sku, sku from products where id = $1::uuid`, [productId]);
  if (!p) throw new Error('SKU not found');
  const before: Record<string, number> = {}; const after: Record<string, number> = {};
  if (e.s7 != null || e.s15 != null || e.s30 != null) {
    const [cur] = await tx.query<any>(`select sales_7d::float a, sales_15d::float b, sales_30d::float c from ${SALES_TABLE[channel]} where product_id = $1::uuid order by snapshot_date desc limit 1`, [productId]);
    before.s7 = cur?.a ?? 0; before.s15 = cur?.b ?? 0; before.s30 = cur?.c ?? 0;
    await writeSales(tx, [{ pid: productId, v7: e.s7 ?? null, v15: e.s15 ?? null, v30: e.s30 ?? null }], today, 'manual', channel);
    after.s7 = e.s7 ?? before.s7; after.s15 = e.s15 ?? before.s15; after.s30 = e.s30 ?? before.s30;
  }
  if (e.stock != null) {
    if (channel === 'blinkit') {
      const [{ max }] = await tx.query<{ max: string | null }>(`select max(snapshot_date)::text max from blinkit_stock_snapshots`);
      const d = max ?? today;
      const [cur] = await tx.query<{ n: number }>(`select coalesce(sum(qty),0)::int n from blinkit_stock_snapshots where product_id = $1::uuid and snapshot_date = $2::date`, [productId, d]);
      before.stock = cur.n;
      await tx.query(`delete from blinkit_stock_snapshots where product_id = $1::uuid and snapshot_date = $2::date`, [productId, d]);
      await tx.query(`insert into blinkit_stock_snapshots (snapshot_date, product_id, warehouse, qty) values ($2::date, $1::uuid, 'MANUAL', $3)`, [productId, d, Math.round(e.stock)]);
    } else {
      const [{ max }] = await tx.query<{ max: string | null }>(`select max(snapshot_date)::text max from amazon_fba_stock`);
      const d = max ?? today;
      const [cur] = await tx.query<{ n: number }>(`select coalesce(sum(ending_balance + in_transit_between_fc),0)::int n from amazon_fba_stock where product_id = $1::uuid and snapshot_date = $2::date`, [productId, d]);
      before.stock = cur.n;
      await tx.query(`delete from amazon_fba_stock where product_id = $1::uuid and snapshot_date = $2::date`, [productId, d]);
      await tx.query(`insert into amazon_fba_stock (snapshot_date, product_id, fc_code, in_transit_between_fc, ending_balance) values ($2::date, $1::uuid, 'MANUAL', 0, $3)`, [productId, d, Math.round(e.stock)]);
    }
    after.stock = Math.round(e.stock);
  }
  await audit(tx, actor, 'manual_edit', 'planner', productId, { channel, sku: p.display_sku ?? p.sku, ...before }, { channel, sku: p.display_sku ?? p.sku, ...after });
}

// ---------------------------------------------------------------- planner rows

export interface PlannerOpts { w7?: number; w15?: number; w30?: number; cover?: number }
export type PlannerStatus = 'Out of stock' | 'Send now' | 'Send' | 'OK' | 'Excess' | 'No sales' | 'Restricted';
export interface PlannerRow {
  id: string; sku: string; asin: string | null; name: string | null; boxQty: number; restricted: boolean;
  s7: number; s15: number; s30: number; d7: number; d15: number; d30: number; daily: number; trend: 'Rising' | 'Falling' | 'Steady' | 'No sales';
  stock: number; transit: number; planned: number; pipeline: number; coverNow: number | null; coverPipe: number | null;
  required: number; suggested: number; boxes: number; status: PlannerStatus; ships: string;
}

/** Weights are shares of the blended rate; they are normalised so they always add up to 1. */
export function plannerSettings(base: Settings, o: PlannerOpts): Settings {
  const s = structuredClone(base);
  const w = [o.w7 ?? s.velocity.w7, o.w15 ?? s.velocity.w15, o.w30 ?? s.velocity.w30].map(x => (Number.isFinite(x) && x >= 0 ? x : 0));
  const sum = w[0] + w[1] + w[2];
  if (sum > 0) { s.velocity.w7 = w[0] / sum; s.velocity.w15 = w[1] / sum; s.velocity.w30 = w[2] / sum; }
  if (o.cover != null && Number.isFinite(o.cover) && o.cover > 0) s.amazon.coverDays = Math.min(365, Math.round(o.cover));
  return s;
}

/**
 * One row per Blinkit SKU. Stock = the uploaded Blinkit stock; in transit = dispatched to Blinkit, not yet delivered (recent only);
 * "planned" = what Blinkit has asked for in open STOs and we have not sent yet. Until a sales file is uploaded for a SKU, its sales are
 * taken from what was dispatched to Blinkit (same fallback the main planning engine uses).
 */
async function blinkitPlanRows(tx: Tx, s: Settings, asOf: string) {
  const rows = await tx.query<any>(`
    with stock as (select product_id, sum(qty)::int qty from blinkit_stock_snapshots where snapshot_date = (select max(snapshot_date) from blinkit_stock_snapshots) group by 1),
    snap as (select distinct on (product_id) product_id, sales_7d::float s7, sales_15d::float s15, sales_30d::float s30 from blinkit_sales_snapshots order by product_id, snapshot_date desc),
    bl as (select i.product_id,
             coalesce(sum(greatest(i.qty_required - i.qty_dispatched, 0)) filter (where i.status = 'planned' and (not i.status_blank or $1::boolean)),0)::int planned,
             coalesce(sum(i.qty_dispatched) filter (where i.status = 'dispatched' and coalesce(i.dispatch_date, t.created_date) > $2::date - $3::int),0)::int transit,
             coalesce(sum(i.qty_dispatched) filter (where i.status in ('dispatched','delivered') and coalesce(i.dispatch_date, i.delivered_date, t.created_date) > $2::date - 7),0)::float d7,
             coalesce(sum(i.qty_dispatched) filter (where i.status in ('dispatched','delivered') and coalesce(i.dispatch_date, i.delivered_date, t.created_date) > $2::date - 15),0)::float d15,
             coalesce(sum(i.qty_dispatched) filter (where i.status in ('dispatched','delivered') and coalesce(i.dispatch_date, i.delivered_date, t.created_date) > $2::date - 30),0)::float d30
             from blinkit_sto_items i join blinkit_stos t on t.id = i.sto_id where i.product_id is not null group by 1),
    upc as (select distinct on (product_id) product_id, value from sku_identifiers where kind = 'upc' order by product_id, created_at)
    select p.id, p.sku, p.display_sku, p.name, p.box_qty, upc.value upc, coalesce(stock.qty,0) stock,
           (snap.product_id is not null) has_sales,
           coalesce(snap.s7, bl.d7, 0) s7, coalesce(snap.s15, bl.d15, 0) s15, coalesce(snap.s30, bl.d30, 0) s30,
           coalesce(bl.planned,0) planned, coalesce(bl.transit,0) transit
      from products p left join stock on stock.product_id = p.id left join snap on snap.product_id = p.id left join bl on bl.product_id = p.id left join upc on upc.product_id = p.id
     where p.active and (p.sold_on_blinkit or stock.product_id is not null or snap.product_id is not null or bl.product_id is not null)
     order by p.sku`, [s.blinkit.blankStatusCountsAsRequired, asOf, s.blinkit.staleAfterDays]);
  const blocked = await blinkitRestricted(tx);
  return rows.map((r: any) => {
    const res = amazonReplenishment({ sku: r.sku, restricted: blocked.has(r.id), sales7: r.s7, sales15: r.s15, sales30: r.s30, boxQty: r.box_qty,
      fba: [{ fc: 'ALL', inTransitBetweenFc: 0, endingBalance: r.stock }], plannedQty: r.planned, inTransitQty: r.transit }, s);
    return { ...res, productId: r.id as string, asin: r.upc as string | null, name: r.name as string | null, boxQty: r.box_qty as number, sales7: r.s7 as number, sales15: r.s15 as number, sales30: r.s30 as number, sku: (r.display_sku ?? r.sku) as string };
  });
}

export async function plannerRows(tx: Tx, s: Settings, channel: Channel = 'amazon', asOf: string = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)): Promise<PlannerRow[]> {
  const [rows, refs] = await Promise.all([
    channel === 'blinkit' ? blinkitPlanRows(tx, s, asOf) : amazonPlanRows(tx, s),
    channel === 'blinkit'
      ? tx.query<{ product_id: string; refs: string }>(`select i.product_id, string_agg(t.ro_number || ' ' || (case when i.status='dispatched' then i.qty_dispatched else greatest(i.qty_required - i.qty_dispatched, 0) end) || (case when i.status='dispatched' then ' (on the way)' else ' (requested)' end), ', ' order by t.ro_number) refs
          from blinkit_sto_items i join blinkit_stos t on t.id = i.sto_id where i.status in ('planned','dispatched') and i.product_id is not null group by 1`)
      : tx.query<{ product_id: string; refs: string }>(`select i.product_id, string_agg(sh.shipment_ref || ' ' || i.qty || (case when i.status='dispatched' then ' (on the way)' else ' (planned)' end), ', ' order by sh.shipment_ref) refs
          from amazon_shipment_items i join amazon_shipments sh on sh.id = i.shipment_id where i.status in ('planned','dispatched') group by 1`),
  ]);
  const ships = new Map(refs.map(r => [r.product_id, r.refs]));
  return rows.map(r => {
    const d7 = r.sales7 / 7, d15 = r.sales15 / 15, d30 = r.sales30 / 30;
    const daily = r.dailyVelocity;
    const pipeline = r.fbaSellable + r.inTransitQty + r.plannedQty;
    const coverNow = daily > 0 ? r.fbaSellable / daily : null, coverPipe = daily > 0 ? pipeline / daily : null;
    const trend: PlannerRow['trend'] = r.sales7 + r.sales15 + r.sales30 === 0 ? 'No sales' : d7 > d30 * 1.2 + 1e-9 ? 'Rising' : d7 < d30 * 0.8 - 1e-9 ? 'Falling' : 'Steady';
    let status: PlannerStatus;
    if (r.restricted) status = 'Restricted';
    else if (daily <= 0) status = 'No sales';
    else if (r.fbaSellable <= 0 && r.recommendedQty > 0) status = 'Out of stock';
    else if (r.recommendedQty > 0) status = coverNow! < s.planning.criticalCoverDays ? 'Send now' : 'Send';
    else if (coverPipe! > s.amazon.coverDays * 2) status = 'Excess';
    else status = 'OK';
    return { id: r.productId, sku: r.sku, asin: r.asin, name: r.name, boxQty: r.boxQty, restricted: r.restricted, s7: r.sales7, s15: r.sales15, s30: r.sales30, d7, d15, d30, daily, trend,
      stock: r.fbaSellable, transit: r.inTransitQty, planned: r.plannedQty, pipeline, coverNow, coverPipe, required: r.required, suggested: r.recommendedQty, boxes: r.recommendedBoxes, status, ships: ships.get(r.productId) ?? '' };
  });
}

export async function openShipments(tx: Tx) {
  return tx.query<{ ref: string; appt: string | null; lines: number; units: number; planned: number; transit: number }>(`
    select s.shipment_ref ref, s.appointment_date::text appt, count(*)::int lines, sum(i.qty)::int units,
           coalesce(sum(i.qty) filter (where i.status='planned'),0)::int planned, coalesce(sum(i.qty) filter (where i.status='dispatched'),0)::int transit
      from amazon_shipments s join amazon_shipment_items i on i.shipment_id = s.id
     where i.status in ('planned','dispatched') group by s.id, s.shipment_ref, s.appointment_date order by s.appointment_date desc nulls last, s.shipment_ref desc limit 50`);
}

/** Blinkit equivalent of "open shipments": STOs that still have something requested or on the way. Same row shape. */
export async function openStos(tx: Tx, staleAfterDays: number, asOf: string = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)) {
  return tx.query<{ ref: string; appt: string | null; lines: number; units: number; planned: number; transit: number }>(`
    select t.ro_number ref, t.expected_date::text appt, count(*)::int lines,
           (coalesce(sum(greatest(i.qty_required - i.qty_dispatched, 0)) filter (where i.status = 'planned'),0) + coalesce(sum(i.qty_dispatched) filter (where i.status = 'dispatched' and coalesce(i.dispatch_date, t.created_date) > $1::date - $2::int),0))::int units,
           coalesce(sum(greatest(i.qty_required - i.qty_dispatched, 0)) filter (where i.status = 'planned'),0)::int planned,
           coalesce(sum(i.qty_dispatched) filter (where i.status = 'dispatched' and coalesce(i.dispatch_date, t.created_date) > $1::date - $2::int),0)::int transit
      from blinkit_stos t join blinkit_sto_items i on i.sto_id = t.id
     where i.status in ('planned','dispatched') group by t.id, t.ro_number, t.expected_date order by t.expected_date desc nulls last, t.ro_number desc limit 50`, [asOf, staleAfterDays]);
}

export async function lastUploads(tx: Tx, channel: Channel = 'amazon') {
  return tx.query<{ kind: string; file_name: string; snapshot_date: string; created_at: string; skus_matched: number; rows_unmatched: number }>(`
    select distinct on (kind) kind, file_name, snapshot_date::text, created_at::text, skus_matched, rows_unmatched from planner_uploads where channel = $1 order by kind, created_at desc`, [channel]);
}
export { KIND_LABEL };
