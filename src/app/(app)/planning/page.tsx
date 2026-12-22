import Link from 'next/link';
import { readTx } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { amazonFeed, computePlan, listDecisionRows, listRuns, type PlanRow } from '@/lib/services/planning';
import { Card, Notice, PageHeader, Stat, Tabs, btnCls, DownloadLink } from '@/components/ui';
import { fmt, today } from '@/lib/cn';
import { LiveTable, type LiveRow } from './live-table';
import { DecisionTable } from './decision-table';
import { FreezeButton } from './freeze-button';

/** What the Amazon figure is made of — or, when it is 0, why. */
function amazonNote(r: PlanRow): string {
  const x = r.inputs.amazon, req = Math.round(r.amazonRequirement);
  if (req > 0) {
    const planned = Math.min(req, r.inputs.stock.amazonPlannedQty);
    return planned ? [`${fmt(planned)} planned, not dispatched`, req > planned ? `${fmt(req - planned)} new` : ''].filter(Boolean).join(' + ') : '';
  }
  if (x.restricted) return 'Restricted on Amazon';
  if (r.sales7 + r.sales15 + r.sales30 === 0) return 'No Amazon sales data';
  const parts = [x.fbaSellable ? `FBA ${fmt(x.fbaSellable)}` : '', x.inTransit ? `in transit ${fmt(x.inTransit)}` : ''].filter(Boolean);
  return parts.length ? `Covered: ${parts.join(', ')}` : 'Sales too small for one box';
}

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function PlanningPage({ searchParams }: { searchParams: SP }) {
  const user = await requireAccess('planning', 'read');
  const sp = await searchParams;
  const tab = one(sp.tab) === 'decisions' ? 'decisions' : 'live';
  const priority = ['Critical', 'Urgent', 'Normal', 'No Action'].includes(one(sp.priority) ?? '') ? one(sp.priority) : undefined;
  const t = today();

  // read-only: independent queries go out together
  const q = readTx();
  const [runs, plan, feed] = await Promise.all([
    listRuns(q),
    tab === 'live' ? computePlan(q, t) : Promise.resolve(null),
    tab === 'live' ? amazonFeed(q) : Promise.resolve(null),
  ]);
  const runId = one(sp.run) && runs.some(r => r.id === one(sp.run)) ? one(sp.run)! : runs[0]?.id;
  const data = { runs, runId, plan, decisions: tab === 'decisions' && runId ? await listDecisionRows(q, runId) : [] };

  const canWrite = can(user, 'planning', 'write'), canApprove = can(user, 'planning', 'approve'), canOrder = canApprove && can(user, 'manufacturing', 'write');
  const live: LiveRow[] = (data.plan?.rows ?? [])
    .filter(r => r.recommendedQty > 0 || r.grossRequirement > 0 || r.fgStock > 0 || r.projectedDemand > 0 || r.sales30 + r.sales7 + r.sales15 > 0)
    .map(r => ({ id: r.productId, sku: r.sku, name: r.name, upc: r.upc, priority: r.priority, overstock: r.overstock, stockRecorded: r.stockRecorded, sourcing: r.inputs.product.sourcing,
      fg: r.fgStock, reserved: r.reservedStock, incoming: r.confirmedIncoming, netAvailable: r.netAvailable, amazon: Math.round(r.amazonRequirement), blinkit: Math.round(r.blinkitRequirement), other: Math.round(r.otherRequirement), gross: Math.round(r.grossRequirement),
      projected: Math.round(r.projectedDemand), safety: Math.round(r.safetyStock), netReq: Math.round(r.netRequirement), recommended: r.recommendedQty, purchase: r.recommendedPurchase, manufacture: r.recommendedManufacture,
      velocity: r.dailyDemand, leadTime: r.leadTimeDays, amazonWhy: amazonNote(r) }));
  const rec = live.filter(r => r.recommended > 0);
  const noStock = rec.filter(r => !r.stockRecorded).length;
  const s = data.plan?.settings;
  const dec = data.decisions;
  const count = (st: string) => dec.filter(d => d.status === st).length;
  const run = data.runs.find(r => r.id === data.runId);

  return (
    <>
      <PageHeader title="Main Purchase Planning" sub={tab === 'live' ? `Live calculation as of ${t}` : run ? `Frozen run of ${new Date(run.created_at).toLocaleString('en-IN')}` : 'No frozen run yet'}
        actions={<>
          <DownloadLink className={btnCls()} href={`/api/export/${tab === 'live' ? 'planning-live' : 'planning-decisions'}${tab === 'decisions' && data.runId ? `?run=${data.runId}` : ''}`}>Export Excel</DownloadLink>
          {canWrite && <FreezeButton />}
        </>} />
      <Tabs active={tab} tabs={[{ id: 'live', label: 'Live recommendation', href: '/planning' }, { id: 'decisions', label: 'Decisions', href: '/planning?tab=decisions', count: data.runs.length ? undefined : 0 }]} />

      {tab === 'live' && (
        <>
          {feed && <AmazonFeedNotice feed={feed} rows={live} />}
          {noStock > 0 && (
            <Notice tone="amber">
              <b>{noStock} of {rec.length}</b> recommended SKUs have <b>no finished-goods stock recorded</b> (marked ⚠), so the system treats their factory stock as zero and the requirement is probably overstated.
              Record opening stock through <Link className="underline" href="/warehouse">Warehouse Stock</Link> (manual adjustment) or the SKU Master bulk import before ordering.
            </Notice>
          )}
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            <Stat label="SKUs to order" value={fmt(rec.length)} />
            <Stat label="Units required" value={fmt(rec.reduce((a, r) => a + r.recommended, 0))} />
            {(['Critical', 'Urgent', 'Normal'] as const).map(p => <Stat key={p} label={p} value={fmt(rec.filter(r => r.priority === p).length)} tone={p === 'Critical' ? 'red' : p === 'Urgent' ? 'amber' : undefined} href={`/planning?priority=${p}`} />)}
          </div>
          <LiveTable rows={live} initialPriority={priority} />
          <details className="mt-4 rounded-lg border border-border bg-panel p-4 text-sm">
            <summary className="cursor-pointer font-medium">How the recommendation is calculated</summary>
            <ol className="mt-3 list-decimal space-y-1 pl-5 text-slate-700">
              <li><b>Net available</b> = factory finished goods − reserved + confirmed incoming (open manufacturing / purchase orders). Amazon FBA and Blinkit warehouse stock are <u>not</u> factory stock.</li>
              <li><b>Immediate requirement</b> = Amazon shipments planned but not dispatched + new Amazon replenishment (cover {s?.amazon.coverDays} days) + open Blinkit STO quantity not yet dispatched + any manual demand override.</li>
              <li><b>Projected demand</b> = immediate requirement + forecast demand over the horizon ({s?.planning.forecastDays} days + lead time) not already covered by channel stock or in-transit goods.</li>
              <li><b>Net requirement</b> = projected demand + safety stock − net available. <b>Recommended</b> = max(0, net requirement), raised to MOQ and rounded up to whole boxes.</li>
              <li>Daily velocity blends 7/15/30-day sales with weights {s?.velocity.w7} / {s?.velocity.w15} / {s?.velocity.w30}. Cancelled lines are never counted; delivered and dispatched lines are never counted twice.</li>
            </ol>
            <p className="mt-2 text-xs text-muted">Every number is a setting you can change under Settings. Click “How?” on any row to see its exact steps.</p>
          </details>
        </>
      )}

      {tab === 'decisions' && (
        <>
          {data.runs.length === 0 ? (
            <Card><p className="text-sm text-muted">Nothing has been frozen yet. Use <b>Freeze run for decisions</b> to save today&apos;s recommendation, then approve, hold or exclude each SKU here. The original recommendation is never overwritten; your decisions are stored beside it.</p></Card>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
                <span className="text-muted">Run:</span>
                {data.runs.slice(0, 8).map(r => <Link key={r.id} href={`/planning?tab=decisions&run=${r.id}`} className={`rounded px-2 py-1 ${r.id === data.runId ? 'bg-brand text-white' : 'border border-border bg-white hover:bg-slate-50'}`}>{new Date(r.created_at).toLocaleDateString('en-IN')} {new Date(r.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</Link>)}
              </div>
              <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
                <Stat label="Recommended SKUs" value={fmt(dec.length)} sub={`${fmt(dec.reduce((a, r) => a + r.recommendedQty, 0))} units`} />
                <Stat label="Approved" value={fmt(count('approved'))} tone="green" sub={`${fmt(dec.filter(d => d.status === 'approved').reduce((a, r) => a + (r.approvedQty ?? 0), 0))} units`} />
                <Stat label="On hold" value={fmt(count('held'))} tone="amber" />
                <Stat label="Excluded" value={fmt(count('excluded'))} />
                <Stat label="Awaiting decision" value={fmt(count('pending'))} />
              </div>
              {!canApprove && <Notice tone="blue">You can view decisions but approving requires approval rights on Main Purchase Planning.</Notice>}
              <DecisionTable rows={dec} canApprove={canApprove} canOrder={canOrder} />
            </>
          )}
        </>
      )}
    </>
  );
}

function AmazonFeedNotice({ feed, rows }: { feed: { salesDate: string | null; salesSkus: number; fbaDate: string | null }; rows: LiveRow[] }) {
  if (!feed.salesDate) return <Notice tone="red"><b>No Amazon sales report has been uploaded</b>, so every Amazon requirement is 0. Upload the sales and FBA stock reports in <Link className="underline" href="/planner">Shipment Planner</Link>.</Notice>;
  const restricted = rows.filter(r => r.amazonWhy === 'Restricted on Amazon').length, covered = rows.filter(r => r.amazonWhy.startsWith('Covered')).length;
  return <Notice tone="blue">Amazon sales data: <b>{feed.salesDate}</b> ({fmt(feed.salesSkus)} SKUs) · FBA stock: <b>{feed.fbaDate ?? 'not uploaded'}</b>. Amazon req is 0 for <b>{fmt(restricted)}</b> restricted and <b>{fmt(covered)}</b> already covered SKUs — the reason is shown under each. {restricted > 0 && <Link className="underline" href="/amazon?tab=restricted">Check restricted SKUs</Link>}</Notice>;
}
