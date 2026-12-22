import Link from 'next/link';
import { readTx } from '@/lib/db';
import { BulkDelivered } from '@/components/bulk-delivered';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { loadSettings } from '@/lib/services/settings';
import { DEFAULT_SETTINGS } from '@/lib/engine/settings';
import { listDimensions } from '@/lib/services/blinkit-dims';
import { BLINKIT_STATUSES, blinkitAlerts, blinkitCounts, blinkitFacets, blinkitWarehouses, lineFiltersFromParams, listStoLines, listStos, stoSummary, stosWithDispatches, summaryBasis, warehouseFlows } from '@/lib/services/blinkit';
import { Badge, Notice, PageHeader, Pager, SimpleTable, Stat, StatusBadge, Tabs, btnCls, inputCls, DownloadLink } from '@/components/ui';
import { fmt, today } from '@/lib/cn';
import { ALERT_LABEL } from '@/lib/alert-labels';
import { LineActions } from './line-actions';
import { AlertsTable, FlowsTable } from './tables';
import { NewSto } from './new-sto';
import { StoSummary } from './summary';
import { Dimensions } from './dimensions';
import { ReturnSto } from './return-sto';
import { StoList } from './sto-list';

const one = (v: string | string[] | undefined) => { const x = Array.isArray(v) ? v[0] : v; return x && x.trim() ? x.trim() : undefined; };
const STATUSES = BLINKIT_STATUSES;

export default async function BlinkitPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('blinkit', 'read');
  const sp = await searchParams;
  const tab = ['stos', 'sto', 'summary', 'dimensions', 'alerts', 'warehouse'].includes(one(sp.tab) ?? '') ? one(sp.tab)! : 'stos';
  const byLine = tab === 'sto';   // one row per STO line (the old list); the default view is one row per STO
  const stoView = tab === 'stos' || byLine;
  const canWrite = can(user, 'blinkit', 'write');
  const filters = lineFiltersFromParams(k => (Array.isArray(sp[k]) ? (sp[k] as string[]).join(',') : one(sp[k])));
  // every filter that is set, as URL parameters (used for paging links and the Excel export)
  const FILTER_PARAMS: Record<string, string | undefined> = {
    q: filters.q, wh: filters.warehouseId, status: filters.status, priority: filters.priority, from: filters.from, to: filters.to, st: filters.statuses?.join(','), skus: filters.skus?.join(','), ros: filters.ros?.join(','),
    expFrom: filters.expFrom, expTo: filters.expTo, dispFrom: filters.dispFrom, dispTo: filters.dispTo, qmin: filters.qtyMin?.toString(), qmax: filters.qtyMax?.toString(), short: filters.shortOnly ? '1' : undefined };
  const advancedOn = ['st', 'skus', 'ros', 'expFrom', 'expTo', 'dispFrom', 'dispTo', 'qmin', 'qmax', 'short'].some(k => FILTER_PARAMS[k]);
  const sto = one(sp.sto);
  const basis = summaryBasis(one(sp.basis));
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const t = today();

  // A read-only page: every query is started together and the page waits for the slowest one, not for the sum of them all.
  const rx = readTx();
  const settingsP = tab === 'alerts' || tab === 'warehouse' ? loadSettings(rx) : Promise.resolve(DEFAULT_SETTINGS);   // the other tabs never read settings
  const [settings, counts, whs, facets, stoRows, stos, dispatchable, summary, dims, alerts, flows] = await Promise.all([
    settingsP,
    blinkitCounts(rx), blinkitWarehouses(rx), blinkitFacets(rx),
    tab === 'stos' ? listStos(rx, filters, page, 50) : Promise.resolve(null),
    byLine ? listStoLines(rx, filters, page, 50) : Promise.resolve(null),
    tab === 'summary' ? stosWithDispatches(rx, basis) : Promise.resolve([]),
    tab === 'summary' && sto ? stoSummary(rx, sto, basis) : Promise.resolve(null),
    tab === 'dimensions' || tab === 'summary' ? listDimensions(rx) : Promise.resolve([]),
    tab === 'alerts' ? settingsP.then(s => blinkitAlerts(rx, s, t)) : Promise.resolve(null),
    tab === 'warehouse' ? settingsP.then(s => warehouseFlows(rx, { warehouseId: filters.warehouseId, q: filters.q }, s.blinkit.staleAfterDays, t)) : Promise.resolve(null),
  ]);
  const d = { settings, counts, whs, facets, stoRows, stos, alerts, flows, dispatchable, summary, dims };
  const qs = (over: Record<string, string | number | undefined>) => { const p = new URLSearchParams(); const all: Record<string, string | number | undefined> = { tab, ...FILTER_PARAMS, ...over }; for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== '') p.set(k, String(v)); return '/blinkit?' + p.toString(); };
  const c = d.counts;
  const SEV_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const alertRows = [...(d.alerts?.alerts ?? [])].sort((a, b) => (SEV_ORDER[a.severity] ?? 3) - (SEV_ORDER[b.severity] ?? 3)).map(a => ({ kind: a.kind, severity: a.severity, ro: a.ro ?? '', sku: a.sku ?? '', warehouse: a.warehouse ?? '', message: a.message }));

  return (
    <>
      <PageHeader title="Blinkit Management" sub={`Stock transfer orders (STO) to Blinkit warehouses · ${fmt(c.stos)} STOs · ${fmt(c.lines)} lines`}
        actions={<DownloadLink className={btnCls()} href={`/api/export/blinkit-sto${stoView ? '?' + new URLSearchParams(Object.entries(FILTER_PARAMS).filter(([, v]) => v) as [string, string][]).toString() : ''}`}>Export Excel{stoView && (filters.q || advancedOn || filters.status || filters.warehouseId || filters.priority || filters.from || filters.to) ? ' (filtered)' : ''}</DownloadLink>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Required / planned" value={fmt(c.planned)} href={qs({ tab: 'stos', status: 'planned', page: undefined })} sub={c.blank ? `${c.blank} with blank status` : undefined} />
        <Stat label="Dispatched" value={fmt(c.dispatched)} href={qs({ tab: 'stos', status: 'dispatched', page: undefined })} />
        <Stat label="Delivered" value={fmt(c.delivered)} href={qs({ tab: 'stos', status: 'delivered', page: undefined })} />
        <Stat label="Appointment expired" value={fmt(c.expired)} href={qs({ tab: 'stos', status: 'expired', page: undefined })} />
        <Stat label="Cancelled" value={fmt(c.cancelled)} href={qs({ tab: 'stos', status: 'cancelled', page: undefined })} />
        <Stat label="Needs review" value={fmt(c.review)} tone={c.review ? 'amber' : undefined} href={qs({ tab: 'stos', status: 'needs_review', page: undefined })} />
      </div>
      <Tabs active={tab} tabs={[{ id: 'stos', label: 'STOs', href: '/blinkit' }, { id: 'sto', label: 'STO lines', href: '/blinkit?tab=sto' }, { id: 'summary', label: 'Took SS (VM / DM)', href: '/blinkit?tab=summary' }, { id: 'dimensions', label: 'Carton sizes (VM / DM)', href: '/blinkit?tab=dimensions' }, { id: 'alerts', label: 'Alerts', href: '/blinkit?tab=alerts' }, { id: 'warehouse', label: 'Warehouse flows', href: '/blinkit?tab=warehouse' }]} />

      {(stoView || tab === 'warehouse') && (
        <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="tab" value={tab} />
          <input name="q" defaultValue={filters.q} placeholder="Search SKU, STO no., description, UPC…" className={`${inputCls} w-72`} />
          <select name="wh" defaultValue={filters.warehouseId ?? ''} className={inputCls}><option value="">All warehouses</option>{d.whs.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
          {stoView && <>
            <select name="status" defaultValue={filters.status ?? ''} className={inputCls}><option value="">All statuses</option>{STATUSES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
            <select name="priority" defaultValue={filters.priority ?? ''} className={inputCls}><option value="">All priorities</option>{d.facets.priorities.map(p => <option key={p}>{p}</option>)}</select>
            <label className="flex items-center gap-1 text-xs text-muted">STO date from <input type="date" name="from" defaultValue={filters.from} className={inputCls} /></label>
            <label className="flex items-center gap-1 text-xs text-muted">to <input type="date" name="to" defaultValue={filters.to} className={inputCls} /></label></>}
          {stoView && (
            <details className="basis-full rounded-md border border-border bg-white px-3 py-2 text-sm" open={advancedOn}>
              <summary className="cursor-pointer text-xs font-medium text-muted">More filters{advancedOn ? ' (active)' : ''}</summary>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <fieldset className="text-xs text-muted"><legend className="mb-1">Status (tick one or more)</legend>
                  <div className="flex flex-wrap gap-x-3 gap-y-1">{STATUSES.map(x => <label key={x} className="flex items-center gap-1"><input type="checkbox" name="st" value={x} defaultChecked={filters.statuses?.includes(x)} />{x.replace('_', ' ')}</label>)}</div></fieldset>
                <label className="text-xs text-muted">SKUs (one per line or comma)<textarea name="skus" defaultValue={filters.skus?.join('\n')} rows={2} className={`${inputCls} mt-1 block w-52`} /></label>
                <label className="text-xs text-muted">STO numbers<textarea name="ros" defaultValue={filters.ros?.join('\n')} rows={2} className={`${inputCls} mt-1 block w-44`} /></label>
                <label className="text-xs text-muted">Expected from<input type="date" name="expFrom" defaultValue={filters.expFrom} className={`${inputCls} mt-1 block`} /></label>
                <label className="text-xs text-muted">Expected to<input type="date" name="expTo" defaultValue={filters.expTo} className={`${inputCls} mt-1 block`} /></label>
                <label className="text-xs text-muted">Dispatched from<input type="date" name="dispFrom" defaultValue={filters.dispFrom} className={`${inputCls} mt-1 block`} /></label>
                <label className="text-xs text-muted">Dispatched to<input type="date" name="dispTo" defaultValue={filters.dispTo} className={`${inputCls} mt-1 block`} /></label>
                <label className="text-xs text-muted">Qty at least<input name="qmin" inputMode="numeric" defaultValue={filters.qtyMin} className={`${inputCls} mt-1 block w-24`} /></label>
                <label className="text-xs text-muted">Qty at most<input name="qmax" inputMode="numeric" defaultValue={filters.qtyMax} className={`${inputCls} mt-1 block w-24`} /></label>
                <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" name="short" value="1" defaultChecked={filters.shortOnly} />Short only (dispatch or delivery)</label>
              </div>
              <p className="mt-2 text-xs text-muted">The Export Excel button above downloads exactly the lines these filters show (not just this page).</p>
            </details>)}
          <button className={btnCls('primary')} type="submit">Filter</button>
          <Link className={btnCls('ghost')} href={`/blinkit?tab=${tab}`}>Clear</Link>
        </form>
      )}

      {stoView && canWrite && <BulkDelivered channel="blinkit" />}
      {stoView && canWrite && <><NewSto warehouses={d.whs} priorities={d.facets.priorities} /><ReturnSto /></>}

      {tab === 'summary' && <StoSummary key={`${basis}|${sto ?? ''}`} options={d.dispatchable} selected={sto ?? ''} basis={basis} data={d.summary} sizes={d.dims.map(x => ({ sku: x.sku, boxQty: x.boxQty, l: x.l, b: x.b, h: x.h, w: x.w }))} />}

      {tab === 'dimensions' && <Dimensions rows={d.dims} canWrite={canWrite} prefillSku={one(sp.sku)} />}

      {tab === 'stos' && d.stoRows && (
        <div className="rounded-lg border border-border bg-panel">
          <p className="border-b border-border px-3 py-2 text-xs text-muted">One row per STO. <b>Click an STO</b> to open it: dispatch, deliver, cancel, edit, delete, short quantity and the VM / DM sheet are all inside.</p>
          <StoList rows={d.stoRows.rows} canWrite={canWrite} openRo={sto} />
          <Pager page={page} pages={d.stoRows.pages} total={d.stoRows.total} makeHref={p => qs({ page: p })} />
        </div>
      )}

      {byLine && d.stos && (
        <div className="rounded-lg border border-border bg-panel">
          <SimpleTable head={[{ label: 'Created' }, { label: 'Expected' }, { label: 'Warehouse' }, { label: 'SKU' }, { label: 'STO no.' }, { label: 'Item code' }, { label: 'Qty', num: true }, { label: 'Dispatched', num: true }, { label: 'Received', num: true }, { label: 'Short (dispatch)', num: true }, { label: 'Short (delivery)', num: true }, { label: 'Landing rate', num: true }, { label: 'Status' }, { label: 'Priority' }, { label: 'Appt. expiry' }, { label: 'Dispatched on' }, { label: 'Delivered on' }, ...(canWrite ? [{ label: '' }] : [])]}
            empty={d.stos.rows.length ? undefined : 'No STO lines match these filters.'}>
            {d.stos.rows.map((r: any) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{r.created_date ? String(r.created_date).slice(0, 10) : ''}</td><td className="whitespace-nowrap">{r.expected_date ? String(r.expected_date).slice(0, 10) : ''}</td>
                <td className="whitespace-nowrap">{r.warehouse ?? '—'}</td><td className="font-medium">{r.sku}</td><td className="whitespace-nowrap">{r.ro_number}</td><td>{r.item_code ?? ''}</td>
                <td className="num">{fmt(r.qty_required)}</td><td className="num">{fmt(r.qty_dispatched)}</td><td className="num">{fmt(r.qty_received)}</td><td className="num">{r.short_dispatch ? <span className="text-amber-700">{fmt(r.short_dispatch)}</span> : '—'}</td>
                <td className="num">{r.short_receipt ? <span className="text-amber-700">{fmt(r.short_receipt)}</span> : '—'}</td>
                <td className="num">{r.landing_rate == null ? '—' : fmt(r.landing_rate, 2)}</td>
                <td className="whitespace-nowrap" title={r.conflict_note ?? ''}><StatusBadge s={r.status} />{r.status_blank && <span className="ml-1" title="Status was blank in the workbook"><Badge tone="gray">blank</Badge></span>}</td>
                <td>{r.priority ?? ''}</td><td className="whitespace-nowrap">{r.appointment_expiry ? String(r.appointment_expiry).slice(0, 10) : ''}</td>
                <td className="whitespace-nowrap">{r.dispatch_date ?? ''}</td><td className="whitespace-nowrap">{r.delivered_date ?? ''}</td>
                {canWrite && <td><LineActions line={{ id: r.id, ro: r.ro_number, sku: r.sku, status: r.status, required: r.qty_required, dispatched: r.qty_dispatched, received: r.qty_received, created: r.created_date, expected: r.expected_date, expiry: r.appointment_expiry,
                  dispatchDate: r.dispatch_date, deliveredDate: r.delivered_date, cancelledDate: r.cancelled_date }} /></td>}
              </tr>
            ))}
          </SimpleTable>
          <Pager page={page} pages={d.stos.pages} total={d.stos.total} makeHref={p => qs({ page: p })} />
        </div>
      )}

      {tab === 'alerts' && (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            {Object.entries(alertRows.reduce<Record<string, number>>((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]).map(([k, n]) => <Link key={k} href={`/blinkit?tab=alerts&kind=${k}`} className="rounded border border-border bg-white px-2 py-1 text-xs hover:bg-slate-50">{ALERT_LABEL[k] ?? k} <b>{n}</b></Link>)}
          </div>
          <p className="mb-2 text-xs text-muted">Thresholds: STO pending &gt; {d.settings.blinkit.pendingAlertDays} days · not delivered &gt; {d.settings.blinkit.undeliveredAlertDays} days · dispatched &gt; {d.settings.blinkit.staleAfterDays} days with no delivery is treated as stale · low-stock buffer {d.settings.blinkit.lowStockBuffer} units. Change them in Settings.</p>
          <AlertsTable rows={alertRows} initialKind={one(sp.kind)} />
        </>
      )}

      {tab === 'warehouse' && d.flows && (
        <>
          <Notice tone="blue">The source workbooks contain STO flows but <b>no on-hand stock at Blinkit warehouses</b>, so this view shows requirement, dispatched, in-transit and received quantities — not stock held. In-transit counts only dispatches within the last {d.settings.blinkit.staleAfterDays} days; older, never-closed dispatches are listed separately.</Notice>
          <FlowsTable rows={d.flows.map((r: any) => ({ id: r.warehouse_id + r.product_id, warehouse: r.warehouse, sku: r.sku, pending: r.pending_sto, requirement: r.current_requirement, dispatched: r.dispatched, inTransit: r.in_transit, stale: r.stale_dispatched, received: r.received, short: r.short_qty }))} />
        </>
      )}
    </>
  );
}
