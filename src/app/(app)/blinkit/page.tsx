import Link from 'next/link';
import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { loadSettings } from '@/lib/services/settings';
import { blinkitAlerts, blinkitCounts, blinkitFacets, blinkitWarehouses, listStoLines, warehouseFlows } from '@/lib/services/blinkit';
import { Badge, Card, Notice, PageHeader, Pager, SimpleTable, Stat, StatusBadge, Tabs, btnCls, inputCls } from '@/components/ui';
import { fmt, today } from '@/lib/cn';
import { ALERT_LABEL } from '@/lib/alert-labels';
import { LineActions } from './line-actions';
import { AlertsTable, FlowsTable } from './tables';

const one = (v: string | string[] | undefined) => { const x = Array.isArray(v) ? v[0] : v; return x && x.trim() ? x.trim() : undefined; };
const isUuid = (s?: string) => !!s && /^[0-9a-f-]{36}$/i.test(s);
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const STATUSES = ['planned', 'dispatched', 'delivered', 'cancelled', 'expired', 'needs_review'];

export default async function BlinkitPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('blinkit', 'read');
  const sp = await searchParams;
  const tab = ['sto', 'alerts', 'warehouse'].includes(one(sp.tab) ?? '') ? one(sp.tab)! : 'sto';
  const canWrite = can(user, 'blinkit', 'write');
  const filters = { q: one(sp.q), warehouseId: isUuid(one(sp.wh)) ? one(sp.wh) : undefined, status: STATUSES.includes(one(sp.status) ?? '') ? one(sp.status) : undefined, priority: one(sp.priority), from: isDate(one(sp.from)) ? one(sp.from) : undefined, to: isDate(one(sp.to)) ? one(sp.to) : undefined };
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const t = today();

  const d = await getDb().tx(null, async tx => {
    const settings = await loadSettings(tx);
    const [counts, whs, facets] = await Promise.all([blinkitCounts(tx), blinkitWarehouses(tx), blinkitFacets(tx)]);
    const stos = tab === 'sto' ? await listStoLines(tx, filters, page, 50) : null;
    const alerts = tab === 'alerts' ? await blinkitAlerts(tx, settings, t) : null;
    const flows = tab === 'warehouse' ? await warehouseFlows(tx, { warehouseId: filters.warehouseId, q: filters.q }, settings.blinkit.staleAfterDays, t) : null;
    return { settings, counts, whs, facets, stos, alerts, flows };
  });
  const qs = (over: Record<string, string | number | undefined>) => { const p = new URLSearchParams(); const all: Record<string, string | number | undefined> = { tab, q: filters.q, wh: filters.warehouseId, status: filters.status, priority: filters.priority, from: filters.from, to: filters.to, ...over }; for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== '') p.set(k, String(v)); return '/blinkit?' + p.toString(); };
  const c = d.counts;
  const SEV_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const alertRows = [...(d.alerts?.alerts ?? [])].sort((a, b) => (SEV_ORDER[a.severity] ?? 3) - (SEV_ORDER[b.severity] ?? 3)).map(a => ({ kind: a.kind, severity: a.severity, ro: a.ro ?? '', sku: a.sku ?? '', warehouse: a.warehouse ?? '', message: a.message }));

  return (
    <>
      <PageHeader title="Blinkit Management" sub={`Stock transfer orders (STO) to Blinkit warehouses · ${fmt(c.stos)} STOs · ${fmt(c.lines)} lines`}
        actions={<a className={btnCls()} href={`/api/export/blinkit-sto${tab === 'sto' ? '?' + new URLSearchParams(Object.entries({ q: filters.q, wh: filters.warehouseId, status: filters.status, priority: filters.priority, from: filters.from, to: filters.to }).filter(([, v]) => v) as [string, string][]).toString() : ''}`}>Export Excel</a>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Required / planned" value={fmt(c.planned)} href={qs({ tab: 'sto', status: 'planned', page: undefined })} sub={c.blank ? `${c.blank} with blank status` : undefined} />
        <Stat label="Dispatched" value={fmt(c.dispatched)} href={qs({ tab: 'sto', status: 'dispatched', page: undefined })} />
        <Stat label="Delivered" value={fmt(c.delivered)} href={qs({ tab: 'sto', status: 'delivered', page: undefined })} />
        <Stat label="Appointment expired" value={fmt(c.expired)} href={qs({ tab: 'sto', status: 'expired', page: undefined })} />
        <Stat label="Cancelled" value={fmt(c.cancelled)} href={qs({ tab: 'sto', status: 'cancelled', page: undefined })} />
        <Stat label="Needs review" value={fmt(c.review)} tone={c.review ? 'amber' : undefined} href={qs({ tab: 'sto', status: 'needs_review', page: undefined })} />
      </div>
      <Tabs active={tab} tabs={[{ id: 'sto', label: 'STO lines', href: '/blinkit' }, { id: 'alerts', label: 'Alerts', href: '/blinkit?tab=alerts' }, { id: 'warehouse', label: 'Warehouse flows', href: '/blinkit?tab=warehouse' }]} />

      {tab !== 'alerts' && (
        <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="tab" value={tab} />
          <input name="q" defaultValue={filters.q} placeholder="Search SKU, STO no., description, UPC…" className={`${inputCls} w-72`} />
          <select name="wh" defaultValue={filters.warehouseId ?? ''} className={inputCls}><option value="">All warehouses</option>{d.whs.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
          {tab === 'sto' && <>
            <select name="status" defaultValue={filters.status ?? ''} className={inputCls}><option value="">All statuses</option>{STATUSES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
            <select name="priority" defaultValue={filters.priority ?? ''} className={inputCls}><option value="">All priorities</option>{d.facets.priorities.map(p => <option key={p}>{p}</option>)}</select>
            <label className="flex items-center gap-1 text-xs text-muted">STO date from <input type="date" name="from" defaultValue={filters.from} className={inputCls} /></label>
            <label className="flex items-center gap-1 text-xs text-muted">to <input type="date" name="to" defaultValue={filters.to} className={inputCls} /></label></>}
          <button className={btnCls('primary')} type="submit">Filter</button>
          <Link className={btnCls('ghost')} href={`/blinkit?tab=${tab}`}>Clear</Link>
        </form>
      )}

      {tab === 'sto' && d.stos && (
        <div className="rounded-lg border border-border bg-panel">
          <SimpleTable head={[{ label: 'Created' }, { label: 'Expected' }, { label: 'Warehouse' }, { label: 'SKU' }, { label: 'STO no.' }, { label: 'Item code' }, { label: 'Qty', num: true }, { label: 'Dispatched', num: true }, { label: 'Received', num: true }, { label: 'Short', num: true }, { label: 'Landing rate', num: true }, { label: 'Status' }, { label: 'Priority' }, { label: 'Appt. expiry' }, ...(canWrite ? [{ label: '' }] : [])]}
            empty={d.stos.rows.length ? undefined : 'No STO lines match these filters.'}>
            {d.stos.rows.map((r: any) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{r.created_date ? String(r.created_date).slice(0, 10) : ''}</td><td className="whitespace-nowrap">{r.expected_date ? String(r.expected_date).slice(0, 10) : ''}</td>
                <td className="whitespace-nowrap">{r.warehouse ?? '—'}</td><td className="font-medium">{r.sku}</td><td className="whitespace-nowrap">{r.ro_number}</td><td>{r.item_code ?? ''}</td>
                <td className="num">{fmt(r.qty_required)}</td><td className="num">{fmt(r.qty_dispatched)}</td><td className="num">{fmt(r.qty_received)}</td><td className="num">{r.short_dispatch ? <span className="text-amber-700">{fmt(r.short_dispatch)}</span> : '—'}</td>
                <td className="num">{r.landing_rate == null ? '—' : fmt(r.landing_rate, 2)}</td>
                <td className="whitespace-nowrap" title={r.conflict_note ?? ''}><StatusBadge s={r.status} />{r.status_blank && <span className="ml-1" title="Status was blank in the workbook"><Badge tone="gray">blank</Badge></span>}</td>
                <td>{r.priority ?? ''}</td><td className="whitespace-nowrap">{r.appointment_expiry ? String(r.appointment_expiry).slice(0, 10) : ''}</td>
                {canWrite && <td><LineActions id={r.id} status={r.status} required={r.qty_required} dispatched={r.qty_dispatched} expected={r.expected_date ? String(r.expected_date).slice(0, 10) : null} /></td>}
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
