import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { getDb } from '@/lib/db';
import { computePlan } from '@/lib/services/planning';
import { blinkitAlerts } from '@/lib/services/blinkit';
import { amazonPlanRows } from '@/lib/services/amazon';
import { Badge, Card, PRIORITY_TONE, PageHeader, SimpleTable, Stat } from '@/components/ui';
import { fmt, money, today } from '@/lib/cn';
import { ALERT_LABEL } from '@/lib/alert-labels';

export default async function Overview() {
  const user = await requireUser();
  const t = today();
  const showPlan = can(user, 'planning'), showAz = can(user, 'amazon'), showBl = can(user, 'blinkit');
  const data = await getDb().tx(null, async tx => {
    const plan = showPlan || showAz || showBl ? await computePlan(tx, t) : null;
    const az = showAz && plan ? await amazonPlanRows(tx, plan.settings) : null;
    const bl = showBl && plan ? await blinkitAlerts(tx, plan.settings, t) : null;
    const [q] = await tx.query<any>(`select
      (select count(*) from blinkit_sto_items where status='needs_review')::int bl_review,
      (select count(*) from amazon_shipment_items where status='needs_review')::int az_review,
      (select count(*) from sku_mapping_queue where resolved_product_id is null)::int unmapped,
      (select count(*) from manufacturing_orders where status in ('approved','in_progress'))::int mo_open,
      (select count(*) from purchase_orders where status in ('approved','in_progress'))::int po_open,
      (select max(created_at) from import_batches) last_import`);
    return { plan, az, bl, q };
  });
  const rows = data.plan?.rows ?? [];
  const rec = rows.filter(r => r.recommendedQty > 0);
  const count = (p: string) => rec.filter(r => r.priority === p).length;
  const alerts = data.bl?.alerts ?? [];
  const byKind = Object.entries(alerts.reduce<Record<string, number>>((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  const KIND = ALERT_LABEL;
  const worry = data.q.bl_review + data.q.az_review + data.q.unmapped;

  return (
    <>
      <PageHeader title="Overview" sub={`As of ${t} · figures are recalculated live from current stock, shipments and STOs`} />
      {showPlan && (
        <>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">What to make or buy</h2>
          <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="SKUs to manufacture" value={fmt(rec.length)} href="/planning" />
            <Stat label="Units required" value={fmt(rec.reduce((a, r) => a + r.recommendedQty, 0))} sub={`≈ ${money(rec.reduce((a, r) => a + (r.estValue ?? 0), 0))}`} href="/planning" />
            <Stat label="Finished goods in stock" value={fmt(rows.reduce((a, r) => a + r.fgStock, 0))} href="/warehouse" />
            <Stat label="Critical" value={fmt(count('Critical'))} tone={count('Critical') ? 'red' : undefined} href="/planning?priority=Critical" />
            <Stat label="Urgent" value={fmt(count('Urgent'))} tone={count('Urgent') ? 'amber' : undefined} href="/planning?priority=Urgent" />
            <Stat label="Overstock SKUs" value={fmt(rows.filter(r => r.overstock).length)} href="/planning?overstock=1" />
          </div>
        </>
      )}
      <div className="mb-6 grid grid-cols-1 gap-4 xl:grid-cols-3">
        {data.az && (
          <Card title="Amazon" actions={<Link className="text-xs text-brand" href="/amazon">Open →</Link>}>
            <div className="grid grid-cols-2 gap-3">
              <Stat label="SKUs to replenish" value={fmt(data.az.filter(r => r.recommendedQty > 0).length)} />
              <Stat label="Suggested units" value={fmt(data.az.reduce((a, r) => a + r.recommendedQty, 0))} />
              <Stat label="Planned, not dispatched" value={fmt(data.az.reduce((a, r) => a + r.plannedQty, 0))} />
              <Stat label="In transit" value={fmt(data.az.reduce((a, r) => a + r.inTransitQty, 0))} />
            </div>
          </Card>
        )}
        {data.bl && (
          <Card title="Blinkit" actions={<Link className="text-xs text-brand" href="/blinkit">Open →</Link>}>
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Open requirement" value={fmt(rows.reduce((a, r) => a + r.blinkitRequirement, 0))} sub="units not yet dispatched" />
              <Stat label="In transit" value={fmt(rows.reduce((a, r) => a + r.blinkitInTransit, 0))} />
              <Stat label="High-severity alerts" value={fmt(alerts.filter(a => a.severity === 'high').length)} tone={alerts.some(a => a.severity === 'high') ? 'red' : undefined} href="/blinkit?tab=alerts" />
              <Stat label="Orders pending" value={`${data.q.mo_open} MO · ${data.q.po_open} PO`} href="/manufacturing" />
            </div>
          </Card>
        )}
        <Card title="Needs a human decision">
          {worry === 0 ? <p className="text-sm text-muted">Nothing waiting.</p> : (
            <ul className="space-y-2 text-sm">
              {data.q.bl_review > 0 && <li><Badge tone="violet">{data.q.bl_review}</Badge> Blinkit lines with conflicting status — <Link className="text-brand" href="/blinkit?status=needs_review">review</Link></li>}
              {data.q.az_review > 0 && <li><Badge tone="violet">{data.q.az_review}</Badge> Amazon lines with conflicting status — <Link className="text-brand" href="/amazon?tab=shipments&status=needs_review">review</Link></li>}
              {data.q.unmapped > 0 && <li><Badge tone="amber">{data.q.unmapped}</Badge> identifiers with no SKU mapping</li>}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted">Last import: {data.q.last_import ? new Date(data.q.last_import).toLocaleString('en-IN') : 'never'}</p>
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {showPlan && (
          <Card title="Most urgent SKUs" actions={<Link className="text-xs text-brand" href="/planning">Decision table →</Link>}>
            <SimpleTable head={[{ label: 'SKU' }, { label: 'Available', num: true }, { label: 'Requirement', num: true }, { label: 'Recommended', num: true }, { label: 'Priority' }]} empty={rec.length ? undefined : 'No SKUs need ordering.'}>
              {[...rec].sort((a, b) => ({ Critical: 0, Urgent: 1, Normal: 2, 'No Action': 3 } as any)[a.priority] - ({ Critical: 0, Urgent: 1, Normal: 2, 'No Action': 3 } as any)[b.priority] || b.recommendedQty - a.recommendedQty).slice(0, 10).map(r => (
                <tr key={r.productId}><td className="font-medium">{r.sku}</td><td className="num">{fmt(r.netAvailable)}{!r.stockRecorded && <span title="No finished-goods stock recorded for this SKU" className="ml-1 text-amber-600">⚠</span>}</td><td className="num">{fmt(r.projectedDemand)}</td><td className="num font-medium">{fmt(r.recommendedQty)}</td><td><Badge tone={PRIORITY_TONE[r.priority]}>{r.priority}</Badge></td></tr>
              ))}
            </SimpleTable>
          </Card>
        )}
        {showBl && (
          <Card title="Blinkit alerts by type" actions={<Link className="text-xs text-brand" href="/blinkit?tab=alerts">All alerts →</Link>}>
            <SimpleTable head={[{ label: 'Alert' }, { label: 'Count', num: true }]} empty={byKind.length ? undefined : 'No alerts.'}>
              {byKind.map(([k, n]) => <tr key={k}><td>{KIND[k] ?? k}</td><td className="num">{fmt(n)}</td></tr>)}
            </SimpleTable>
          </Card>
        )}
      </div>
    </>
  );
}
