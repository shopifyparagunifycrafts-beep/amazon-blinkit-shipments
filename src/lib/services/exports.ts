import type { Tx } from '../db/types';
import type { SheetSpec } from '../export';
import { computePlan, listDecisionRows, listRuns } from './planning';
import { today } from '../cn';
import { amazonLines, amazonPlanRows } from './amazon';
import { loadSettings } from './settings';
import { blinkitAlerts, listStoLines } from './blinkit';
import { ALERT_LABEL } from '../alert-labels';
import { SKU_TEMPLATE_HEADERS, listProducts } from './sku-master';
import { factoryStock, listInward, listOrders } from './warehouse';
import { plannerRows, plannerSettings } from './planner';

/**
 * Export builders. Every export is recomputed on the server from the database — the browser never supplies figures,
 * so an exported file can't be tampered with via the request.
 */
export interface ExportDef { module: 'planning' | 'amazon' | 'blinkit' | 'sku_master' | 'warehouse' | 'inward' | 'manufacturing' | 'reports' | 'import' | 'users'; file: string; build: (tx: Tx, q: URLSearchParams) => Promise<SheetSpec[]> }

const n = (v: number | null | undefined, d = 2) => (v == null ? '' : Math.round(v * 10 ** d) / 10 ** d);

export const EXPORTS: Record<string, ExportDef> = {
  'planning-live': {
    module: 'planning', file: 'main-purchase-plan',
    async build(tx) {
      const { rows, settings } = await computePlan(tx, today());
      return [{
        name: 'Purchase plan',
        columns: [
          { header: 'SKU', key: 'sku', width: 22 }, { header: 'Name', key: 'name', width: 36 }, { header: 'UPC', key: 'upc', width: 16 },
          { header: 'FG stock', key: 'fg' }, { header: 'Reserved', key: 'res' }, { header: 'Confirmed incoming', key: 'inc' }, { header: 'Net available', key: 'net' },
          { header: 'Amazon requirement', key: 'amz' }, { header: 'Blinkit requirement', key: 'bl' }, { header: 'Other requirement', key: 'oth' }, { header: 'Gross requirement', key: 'gross' },
          { header: 'Amazon in transit', key: 'azt' }, { header: 'Blinkit in transit', key: 'blt' },
          { header: 'Daily demand', key: 'dd' }, { header: 'Projected demand', key: 'proj' }, { header: 'Safety stock', key: 'safety' }, { header: 'Net requirement', key: 'netreq' },
          { header: 'Recommended qty', key: 'rec' }, { header: 'Manufacture', key: 'manu' }, { header: 'Purchase', key: 'purch' },
          { header: 'Priority', key: 'prio' }, { header: 'Overstock', key: 'over' }, { header: 'FG stock recorded', key: 'rec_ok' },
        ],
        rows: rows.filter(r => r.recommendedQty > 0 || r.grossRequirement > 0 || r.fgStock > 0 || r.projectedDemand > 0).map(r => ({
          sku: r.sku, name: r.name, upc: r.upc, fg: r.fgStock, res: r.reservedStock, inc: r.confirmedIncoming, net: r.netAvailable, amz: n(r.amazonRequirement, 0), bl: n(r.blinkitRequirement, 0), oth: n(r.otherRequirement, 0), gross: n(r.grossRequirement, 0),
          azt: r.amazonInTransit, blt: r.blinkitInTransit, dd: n(r.dailyDemand), proj: n(r.projectedDemand, 0), safety: n(r.safetyStock, 0), netreq: n(r.netRequirement, 0),
          rec: r.recommendedQty, manu: r.recommendedManufacture, purch: r.recommendedPurchase, prio: r.priority, over: r.overstock ? 'Yes' : 'No', rec_ok: r.stockRecorded ? 'Yes' : 'No — treated as 0',
        })),
      }, {
        name: 'Settings used',
        columns: [{ header: 'Setting', key: 'k', width: 34 }, { header: 'Value', key: 'v', width: 20 }],
        rows: [
          ['Velocity weights 7/15/30 d', `${settings.velocity.w7} / ${settings.velocity.w15} / ${settings.velocity.w30}`], ['Forecast period (days)', settings.planning.forecastDays],
          ['Safety days', settings.planning.safetyDays], ['Safety mode', settings.planning.safetyMode], ['Amazon cover days', settings.amazon.coverDays],
          ['Default manufacturing lead time', settings.planning.defaultMfgLeadTimeDays], ['Default supplier lead time', settings.planning.defaultSupplierLeadTimeDays], ['As of', today()],
        ].map(([k, v]) => ({ k, v })),
      }];
    },
  },
  'planning-decisions': {
    module: 'planning', file: 'purchase-decisions',
    async build(tx, q) {
      const runId = q.get('run') ?? (await listRuns(tx))[0]?.id;
      const rows = runId && /^[0-9a-f-]{36}$/i.test(runId) ? await listDecisionRows(tx, runId) : [];
      return [{
        name: 'Decisions',
        columns: [
          { header: 'SKU', key: 'sku', width: 22 }, { header: 'Name', key: 'name', width: 36 }, { header: 'Priority', key: 'prio' }, { header: 'Source', key: 'src' },
          { header: 'Net available', key: 'na' }, { header: 'Projected demand', key: 'pd' }, { header: 'Net requirement', key: 'nr' }, { header: 'System recommended', key: 'rec' },
          { header: 'Decision', key: 'st' }, { header: 'Approved qty', key: 'aq' }, { header: 'Remarks', key: 'rem', width: 30 }, { header: 'Decided by', key: 'by' }, { header: 'Decided at', key: 'at', width: 20 }, { header: 'On order', key: 'ord' },
        ],
        rows: rows.map(r => ({ sku: r.sku, name: r.name, prio: r.priority, src: r.sourcing, na: r.netAvailable, pd: n(r.projectedDemand, 0), nr: n(r.netRequirement, 0), rec: r.recommendedQty, st: r.status, aq: r.approvedQty ?? '', rem: r.remarks ?? '', by: r.decidedBy ?? '', at: r.decidedAt ?? '', ord: r.ordered ? 'Yes' : '' })),
      }];
    },
  },
  'amazon-plan': {
    module: 'amazon', file: 'amazon-shipment-plan',
    async build(tx, q) {
      const settings = await loadSettings(tx);
      const rows = await amazonPlanRows(tx, settings);
      const planId = q.get('plan');
      const saved = new Map<string, any>();
      if (planId && /^[0-9a-f-]{36}$/i.test(planId)) for (const r of await tx.query<any>('select product_id, adjusted_qty, adjusted_boxes, remarks from amazon_plan_items where plan_id = $1::uuid', [planId])) saved.set(r.product_id, r);
      return [{
        name: 'Shipment plan',
        columns: [
          { header: 'SKU', key: 'sku', width: 24 }, { header: 'ASIN', key: 'asin', width: 14 }, { header: 'Name', key: 'name', width: 34 }, { header: 'HSN', key: 'hsn' },
          { header: 'Box qty', key: 'box' }, { header: 'FBA stock (all)', key: 'fba' }, { header: 'FBA sellable', key: 'sell' }, { header: 'Sales 7d', key: 's7' }, { header: 'Sales 15d', key: 's15' }, { header: 'Sales 30d', key: 's30' },
          { header: 'Daily velocity', key: 'vel' }, { header: 'Recent shipment (planned)', key: 'planned' }, { header: 'In transit', key: 'transit' }, { header: 'Required qty', key: 'req' },
          { header: 'System qty', key: 'rec' }, { header: 'System boxes', key: 'boxes' }, ...(planId ? [{ header: 'Adjusted qty', key: 'aq' }, { header: 'Adjusted boxes', key: 'ab' }, { header: 'Remarks', key: 'rem', width: 28 }] : []), { header: 'Restricted', key: 'restr' },
        ],
        rows: rows.filter(r => r.needs || r.restricted || saved.has(r.productId)).map(r => { const a = saved.get(r.productId); return {
          sku: r.sku, asin: r.asin ?? '', name: r.name ?? '', hsn: r.hsn ?? '', box: r.boxQty, fba: r.fbaTotal, sell: r.fbaSellable, s7: r.sales7, s15: r.sales15, s30: r.sales30, vel: n(r.dailyVelocity),
          planned: r.plannedQty, transit: r.inTransitQty, req: n(r.required), rec: r.recommendedQty, boxes: r.recommendedBoxes, aq: a?.adjusted_qty ?? '', ab: a?.adjusted_boxes ?? '', rem: a?.remarks ?? '', restr: r.restricted ? 'Yes' : '' }; }),
      }];
    },
  },
  'amazon-shipments': {
    module: 'amazon', file: 'amazon-shipments',
    async build(tx) {
      const rows = await amazonLines(tx);
      return [{
        name: 'Shipment lines',
        columns: [{ header: 'Shipment ID', key: 'ref', width: 18 }, { header: 'Appointment date', key: 'ad', width: 16 }, { header: 'Appointment time', key: 'at' }, { header: 'SKU', key: 'sku', width: 24 }, { header: 'Qty', key: 'qty' }, { header: 'Boxes', key: 'box' },
          { header: 'Status', key: 'st' }, { header: 'Dispatch date', key: 'dd', width: 14 }, { header: 'Delivered date', key: 'dl', width: 14 }, { header: 'Note', key: 'note', width: 30 }],
        rows: rows.map(r => ({ ref: r.ref, ad: r.apptDate ?? '', at: r.apptTime ?? '', sku: r.sku, qty: r.qty, box: r.boxes ?? '', st: r.status, dd: r.dispatchDate ?? '', dl: r.deliveredDate ?? '', note: r.note ?? '' })),
      }];
    },
  },
  'blinkit-sto': {
    module: 'blinkit', file: 'blinkit-sto',
    async build(tx, q) {
      const id = (k: string) => { const v = q.get(k); return v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined; };
      const dt = (k: string) => { const v = q.get(k); return v && /^d{4}-d{2}-d{2}$/.test(v) ? v : undefined; };
      const { rows } = await listStoLines(tx, { q: q.get('q') || undefined, warehouseId: id('wh'), status: q.get('status') || undefined, priority: q.get('priority') || undefined, from: dt('from'), to: dt('to') }, 1, 200000);
      const d = (v: any) => (v ? String(v).slice(0, 10) : '');
      return [{
        name: 'STO',
        columns: [{ header: 'Expected date', key: 'ex', width: 13 }, { header: 'Created date', key: 'cr', width: 13 }, { header: 'Warehouse', key: 'wh', width: 22 }, { header: 'SKU', key: 'sku', width: 24 }, { header: 'STO number', key: 'ro', width: 18 }, { header: 'Item code', key: 'ic' }, { header: 'HSN', key: 'hsn' },
          { header: 'UPC', key: 'upc', width: 16 }, { header: 'Description', key: 'desc', width: 36 }, { header: 'Qty required', key: 'req' }, { header: 'Dispatched', key: 'dis' }, { header: 'Received', key: 'rec' }, { header: 'Short', key: 'short' },
          { header: 'Landing rate', key: 'lr' }, { header: 'Status', key: 'st' }, { header: 'Status blank in source', key: 'bl' }, { header: 'Priority', key: 'pr' }, { header: 'Appointment expiry', key: 'ap', width: 16 }],
        rows: rows.map((r: any) => ({ ex: d(r.expected_date), cr: d(r.created_date), wh: r.warehouse ?? '', sku: r.sku, ro: r.ro_number, ic: r.item_code ?? '', hsn: r.hsn_code ?? '', upc: r.upc ?? '', desc: r.description ?? '', req: r.qty_required, dis: r.qty_dispatched, rec: r.qty_received,
          short: r.short_dispatch, lr: r.landing_rate ?? '', st: r.status, bl: r.status_blank ? 'Yes' : '', pr: r.priority ?? '', ap: d(r.appointment_expiry) })),
      }];
    },
  },
  'blinkit-alerts': {
    module: 'blinkit', file: 'blinkit-alerts',
    async build(tx) {
      const settings = await loadSettings(tx);
      const { alerts } = await blinkitAlerts(tx, settings, today());
      return [{ name: 'Alerts', columns: [{ header: 'Severity', key: 'sev' }, { header: 'Alert', key: 'k', width: 34 }, { header: 'SKU', key: 'sku', width: 24 }, { header: 'STO', key: 'ro', width: 18 }, { header: 'Warehouse', key: 'wh', width: 22 }, { header: 'Detail', key: 'm', width: 60 }],
        rows: alerts.map(a => ({ sev: a.severity, k: ALERT_LABEL[a.kind] ?? a.kind, sku: a.sku ?? '', ro: a.ro ?? '', wh: a.warehouse ?? '', m: a.message })) }];
    },
  },
  'sku-master': {
    module: 'sku_master', file: 'sku-master',
    async build(tx) {
      const rows = await listProducts(tx);
      const cols = [['SKU', 'sku', 24], ['Name', 'name', 36], ['UPC', 'upc', 18], ['ASIN', 'asin', 14], ['Item Code', 'itemCode', 14], ['HSN', 'hsn', 10], ['GST %', 'gst', 8], ['Box Qty', 'boxQty', 9], ['MOQ', 'moq', 8], ['Sourcing', 'sourcing', 12],
        ['Mfg Lead Time (days)', 'mfgLead', 12], ['Supplier Lead Time (days)', 'supLead', 12], ['Safety Stock', 'safety', 11], ['Min Stock', 'minStock', 10], ['Landing Rate', 'landing', 12], ['Active', 'active', 8], ['FG Stock (set to)', 'fg', 14]] as const;
      return [{ name: 'SKU Master', columns: cols.map(([header, key, width]) => ({ header, key, width })),
        rows: rows.map(r => ({ ...r, active: r.active ? 'Y' : 'N' })) }];
    },
  },
  'sku-template': {
    module: 'sku_master', file: 'sku-master-template',
    async build() {
      const keys = ['sku', 'name', 'upc', 'asin', 'item', 'hsn', 'gst', 'box', 'moq', 'src', 'mfg', 'sup', 'safe', 'min', 'land', 'act', 'fg'];
      const ex = ['EXAMPLE-SKU-1', 'Example product', '8901234567890', 'B0EXAMPLE1', '10222615', '73239390', 18, 12, 100, 'manufacture', 15, '', 200, 100, 120, 'Y', 500];
      return [
        { name: 'SKU Master', columns: SKU_TEMPLATE_HEADERS.map((h, i) => ({ header: h, key: keys[i], width: Math.max(12, h.length + 2) })), rows: [Object.fromEntries(keys.map((k, i) => [k, ex[i]]))] },
        { name: 'Instructions', columns: [{ header: 'Column', key: 'c', width: 28 }, { header: 'Rule', key: 'r', width: 100 }], rows: [
          ['SKU', 'Required. Matched ignoring case and extra spaces. A SKU that already exists is updated; a new one is created.'],
          ['Blank cells', 'Never erase existing data. To change a value, type the new one.'],
          ['UPC / ASIN / Item Code', 'Added to the SKU. If the value already belongs to another SKU it is reported and skipped.'],
          ['Sourcing', 'manufacture, purchase or both.'], ['Active', 'Y or N. Inactive SKUs are left out of planning.'],
          ['Lead times / Safety / Min / MOQ', 'Whole numbers. Blank lead times use the defaults in Settings.'],
          ['FG Stock (set to)', 'Sets the factory finished-goods stock to this number. The difference is posted to the stock ledger and shown in the SKU history.'],
        ].map(([c, r]) => ({ c, r })) },
      ];
    },
  },
  inward: {
    module: 'inward', file: 'inward',
    async build(tx) {
      const { rows } = await listInward(tx, {}, 1, 200000);
      return [{ name: 'Inward', columns: [{ header: 'Date', key: 'date', width: 12 }, { header: 'SKU', key: 'sku', width: 24 }, { header: 'Qty', key: 'qty' }, { header: 'Amount', key: 'amount' }, { header: 'Source', key: 'source', width: 20 }, { header: 'Remarks', key: 'remarks', width: 36 }, { header: 'Added to stock', key: 'posted' }, { header: 'By', key: 'by', width: 18 }],
        rows: rows.map((r: any) => ({ ...r, source: r.source ?? '', remarks: r.remarks ?? '', posted: r.posted ? 'Yes' : 'No (history)', by: r.by ?? '' })) }];
    },
  },
  'manufacturing-orders': {
    module: 'manufacturing', file: 'orders',
    async build(tx) {
      const sheet = (name: string, os: Awaited<ReturnType<typeof listOrders>>) => ({ name,
        columns: [{ header: 'Order', key: 'n', width: 12 }, { header: 'Status', key: 'st' }, { header: 'Expected', key: 'ex', width: 12 }, { header: 'SKU', key: 'sku', width: 24 }, { header: 'Name', key: 'nm', width: 34 }, { header: 'Ordered', key: 'o' }, { header: 'Received', key: 'r' }, { header: 'Outstanding', key: 'l' }, { header: 'Created', key: 'c', width: 12 }],
        rows: os.flatMap(o => o.items.map(i => ({ n: o.number, st: o.status, ex: o.expected ?? '', sku: i.sku, nm: i.name ?? '', o: i.ordered, r: i.received, l: i.ordered - i.received, c: String(o.created).slice(0, 10) }))) });
      return [sheet('Manufacturing', await listOrders(tx, 'mo')), sheet('Purchase', await listOrders(tx, 'po'))];
    },
  },
  'stock-report': {
    module: 'warehouse', file: 'factory-stock',
    async build(tx) {
      const stock = await factoryStock(tx);
      return [{ name: 'Factory stock', columns: [{ header: 'SKU', key: 'sku', width: 24 }, { header: 'Name', key: 'name', width: 36 }, { header: 'On hand', key: 'oh' }, { header: 'Reserved', key: 'rs' }, { header: 'Available', key: 'av' }, { header: 'Stock record', key: 'rec' }, { header: 'Last movement', key: 'lm', width: 14 }],
        rows: stock.map(r => { return { sku: r.sku, name: r.name ?? '', oh: r.onHand, rs: r.reserved, av: r.available, rec: r.recorded ? 'Yes' : 'None', lm: r.lastMove ?? '' }; }) }];
    },
  },
  'planner': {
    module: 'amazon', file: 'shipment-planner',
    async build(tx, q) {
      const num = (k: string) => { const v = q.get(k); return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined; };
      const s = plannerSettings(await loadSettings(tx), { w7: num('w7'), w15: num('w15'), w30: num('w30'), cover: num('cover') });
      const ch = q.get('ch') === 'blinkit' ? 'blinkit' : 'amazon';
      const rows = await plannerRows(tx, s, ch);
      return [{
        name: ch === 'blinkit' ? 'Blinkit planner' : 'Shipment planner',
        columns: [{ header: 'SKU', key: 'sku', width: 24 }, { header: ch === 'blinkit' ? 'UPC' : 'ASIN', key: 'asin', width: 14 }, { header: 'Status', key: 'st' }, { header: 'Stock', key: 'stock' }, { header: 'In transit', key: 'tr' }, { header: ch === 'blinkit' ? 'Requested by Blinkit, not sent' : 'Shipment created (not dispatched)', key: 'pl' }, { header: 'Total incl. shipments', key: 'tot' },
          { header: 'Sales 7d', key: 's7' }, { header: 'Sales 15d', key: 's15' }, { header: 'Sales 30d', key: 's30' }, { header: 'Per day (weighted)', key: 'd' }, { header: 'Trend', key: 'tre' }, { header: 'Cover now (days)', key: 'c1' }, { header: 'Cover incl. shipments (days)', key: 'c2' },
          { header: 'Suggested qty', key: 'sug' }, { header: 'Boxes', key: 'bx' }, { header: 'Box size', key: 'bs' }, { header: ch === 'blinkit' ? 'STOs' : 'Shipments', key: 'sh', width: 40 }],
        rows: rows.filter(r => r.suggested > 0 || r.stock > 0 || r.pipeline > 0 || r.daily > 0).map(r => ({ sku: r.sku, asin: r.asin ?? '', st: r.status, stock: r.stock, tr: r.transit, pl: r.planned, tot: r.pipeline, s7: r.s7, s15: r.s15, s30: r.s30, d: n(r.daily), tre: r.trend,
          c1: r.coverNow == null ? '' : n(r.coverNow, 1), c2: r.coverPipe == null ? '' : n(r.coverPipe, 1), sug: r.suggested, bx: r.boxes, bs: r.boxQty, sh: r.ships })),
      }, { name: 'Settings used', columns: [{ header: 'Setting', key: 'k', width: 30 }, { header: 'Value', key: 'v', width: 16 }],
        rows: [['Weight 7 days', n(s.velocity.w7, 3)], ['Weight 15 days', n(s.velocity.w15, 3)], ['Weight 30 days', n(s.velocity.w30, 3)], ['Cover days', s.amazon.coverDays], ['Excluded FC codes', s.amazon.excludedFcCodes.join(', ')], ['As of', today()]].map(([k, v]) => ({ k, v })) }];
    },
  },
  'planner-template-sales': {
    module: 'amazon', file: 'sales-template',
    async build() { return [{ name: 'Sales', columns: [{ header: 'SKU', key: 'sku', width: 24 }, { header: 'Sales 7 days', key: 'a', width: 14 }, { header: 'Sales 15 days', key: 'b', width: 14 }, { header: 'Sales 30 days', key: 'c', width: 14 }], rows: [{ sku: 'EXAMPLE-SKU-1', a: 12, b: 25, c: 50 }, { sku: 'EXAMPLE-SKU-2', a: 0, b: 3, c: 9 }] }]; },
  },
  'planner-template-inventory': {
    module: 'amazon', file: 'inventory-template',
    async build(_tx, q) {
      if (q.get('ch') === 'blinkit') return [{ name: 'Inventory', columns: [{ header: 'SKU', key: 'sku', width: 24 }, { header: 'Stock', key: 's', width: 12 }, { header: 'Warehouse', key: 'w', width: 16 }], rows: [{ sku: 'EXAMPLE-SKU-1', s: 40, w: '' }] }];
      return [{ name: 'Inventory', columns: [{ header: 'SKU', key: 'sku', width: 24 }, { header: 'Stock', key: 's', width: 12 }, { header: 'In transit', key: 't', width: 12 }, { header: 'FC', key: 'fc', width: 12 }], rows: [{ sku: 'EXAMPLE-SKU-1', s: 40, t: 0, fc: '' }] }];
    },
  },
  'shipment-template': {
    module: 'amazon', file: 'shipment-template',
    async build() { return [{ name: 'Shipments', columns: [{ header: 'Shipment ID', key: 'r', width: 18 }, { header: 'SKU', key: 'sku', width: 24 }, { header: 'Qty', key: 'q', width: 10 }, { header: 'Appointment date', key: 'd', width: 16 }], rows: [{ r: 'FBA15EXAMPLE', sku: 'EXAMPLE-SKU-1', q: 60, d: '2026-12-20' }, { r: 'FBA15EXAMPLE', sku: 'EXAMPLE-SKU-2', q: 120, d: '2026-12-20' }] }]; },
  },
  'import-history': {
    module: 'import', file: 'import-history',
    async build(tx) {
      const rows = await tx.query<any>(`select b.created_at::text at, b.kind, b.source_file, b.file_sha256, b.summary, u.full_name by, (select count(*)::int from import_rows_raw r where r.batch_id = b.id) src_rows from import_batches b left join profiles u on u.id = b.created_by order by b.created_at desc`);
      return [{ name: 'Imports', columns: [{ header: 'When', key: 'at', width: 20 }, { header: 'Type', key: 'k', width: 18 }, { header: 'File', key: 'f', width: 40 }, { header: 'File fingerprint (sha256)', key: 'h', width: 30 }, { header: 'Source rows kept', key: 'n' }, { header: 'By', key: 'by', width: 18 }, { header: 'Result', key: 's', width: 80 }],
        rows: rows.map((r: any) => ({ at: String(r.at).slice(0, 19), k: r.kind, f: r.source_file, h: String(r.file_sha256).slice(0, 16) + '…', n: r.src_rows, by: r.by ?? '', s: JSON.stringify(r.summary?.result ?? r.summary ?? {}) })) }];
    },
  },
  'audit-log': {
    module: 'users', file: 'audit-log',
    async build(tx) {
      const rows = await tx.query<any>(`select a.at::text at, coalesce(u.full_name, a.actor_email, 'system') who, a.action, a.entity, a.entity_id, a.before, a.after from audit_logs a left join profiles u on u.id = a.actor order by a.id desc limit 20000`);
      return [{ name: 'Audit log', columns: [{ header: 'When', key: 'at', width: 20 }, { header: 'Who', key: 'who', width: 22 }, { header: 'Action', key: 'a' }, { header: 'Record type', key: 'e', width: 26 }, { header: 'Record id', key: 'id', width: 38 }, { header: 'Before', key: 'b', width: 60 }, { header: 'After', key: 'af', width: 60 }],
        rows: rows.map((r: any) => ({ at: String(r.at).slice(0, 19), who: r.who, a: r.action, e: r.entity, id: r.entity_id ?? '', b: r.before ? JSON.stringify(r.before).slice(0, 2000) : '', af: r.after ? JSON.stringify(r.after).slice(0, 2000) : '' })) }];
    },
  },
};
/** Blinkit planner exports: same builders, but gated on the Blinkit module. */
EXPORTS['planner-blinkit'] = { ...EXPORTS['planner'], module: 'blinkit', file: 'blinkit-planner', build: (tx, q) => { const p = new URLSearchParams(q); p.set('ch', 'blinkit'); return EXPORTS['planner'].build(tx, p); } };
EXPORTS['planner-template-inventory-blinkit'] = { ...EXPORTS['planner-template-inventory'], module: 'blinkit', file: 'blinkit-inventory-template', build: (tx, q) => { const p = new URLSearchParams(q); p.set('ch', 'blinkit'); return EXPORTS['planner-template-inventory'].build(tx, p); } };
EXPORTS['planner-template-sales-blinkit'] = { ...EXPORTS['planner-template-sales'], module: 'blinkit', file: 'blinkit-sales-template' };
