import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { readTx } from '@/lib/db';
import { computePlan } from '@/lib/services/planning';
import { blinkitAlerts } from '@/lib/services/blinkit';
import { amazonPlanRows } from '@/lib/services/amazon';
import { Badge, Card, PRIORITY_TONE, PageHeader, SimpleTable, Stat } from '@/components/ui';
import { fmt, today } from '@/lib/cn';

const ORDER: Record<string, number> = { Critical: 0, Urgent: 1, Normal: 2, 'No Action': 3 };

export default async function Overview() {
  const user = await requireUser();
  const t = today();
  const showPlan = can(user, 'planning'), showAz = can(user, 'amazon'), showBl = can(user, 'blinkit');
  // read-only: everything that does not depend on the plan goes out at the same time
  const rx = readTx();
  const planning = showPlan || showAz || showBl ? computePlan(rx, t) : Promise.resolve(null);
  const [plan, az, bl, [q]] = await Promise.all([
    planning,
    planning.then(p => (showAz && p ? amazonPlanRows(rx, p.settings) : null)),
    planning.then(p => (showBl && p ? blinkitAlerts(rx, p.settings, t) : null)),
    rx.query<any>(`select
      (select count(*) from blinkit_sto_items where status='needs_review')::int bl_review,
      (select count(*) from amazon_shipment_items where status='needs_review')::int az_review,
      (select count(*) from sku_mapping_queue where resolved_product_id is null)::int unmapped,
      (select count(*) from manufacturing_orders where status in ('approved','in_progress'))::int mo_open`),
  ]);
  const data = { plan, az, bl, q };
  const rows = data.plan?.rows ?? [];
  const rec = rows.filter(r => r.recommendedQty > 0);
  const critical = rec.filter(r => r.priority === 'Critical').length;
  const noStock = rec.filter(r => !r.stockRecorded).length;
  const azNeed = (data.az ?? []).filter(r => r.recommendedQty > 0);
  const highAlerts = (data.bl?.alerts ?? []).filter(a => a.severity === 'high').length;
  const review = data.q.bl_review + data.q.az_review + data.q.unmapped;
  const urgent = [...rec].sort((a, b) => ORDER[a.priority] - ORDER[b.priority] || b.recommendedQty - a.recommendedQty).slice(0, 8);

  return (
    <>
      <PageHeader title="Overview" sub={`As of ${t}`} />
      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {showPlan && <Stat label="SKUs to make / buy" value={fmt(rec.length)} sub={critical ? `${critical} critical` : 'none critical'} tone={critical ? 'red' : undefined} href="/planning" />}
        {showAz && <Stat label="Amazon — need shipment" value={fmt(azNeed.length)} sub={`${fmt(azNeed.reduce((a, r) => a + r.recommendedQty, 0))} units`} href="/planner" />}
        {showBl && <Stat label="Blinkit — pending units" value={fmt(rows.reduce((a, r) => a + r.blinkitRequirement, 0))} sub="not yet dispatched" href="/blinkit" />}
        {showBl && <Stat label="Blinkit — urgent alerts" value={fmt(highAlerts)} tone={highAlerts ? 'red' : undefined} href="/blinkit?tab=alerts" />}
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        {showPlan && (
          <div className="xl:col-span-2">
            <Card title="Most urgent SKUs" actions={<Link className="text-xs text-brand" href="/planning">See all →</Link>}>
              <SimpleTable head={[{ label: 'SKU' }, { label: 'Available', num: true }, { label: 'Make / buy', num: true }, { label: 'Priority' }]} empty={rec.length ? undefined : 'Nothing needs ordering.'}>
                {urgent.map(r => (
                  <tr key={r.productId}>
                    <td className="font-medium">{r.sku}</td>
                    <td className="num">{fmt(r.netAvailable)}{!r.stockRecorded && <span title="No stock recorded for this SKU" className="ml-1 text-amber-600">⚠</span>}</td>
                    <td className="num font-medium">{fmt(r.recommendedQty)}</td>
                    <td><Badge tone={PRIORITY_TONE[r.priority]}>{r.priority}</Badge></td>
                  </tr>
                ))}
              </SimpleTable>
            </Card>
          </div>
        )}
        <Card title="Needs your attention">
          <ul className="space-y-2 text-sm">
            {noStock > 0 && <li><Badge tone="amber">{noStock}</Badge> SKUs have no stock entered — <Link className="text-brand" href="/warehouse">add stock</Link></li>}
            {data.q.bl_review > 0 && <li><Badge tone="violet">{data.q.bl_review}</Badge> Blinkit lines with conflicting status — <Link className="text-brand" href="/blinkit?status=needs_review">review</Link></li>}
            {data.q.az_review > 0 && <li><Badge tone="violet">{data.q.az_review}</Badge> Amazon lines with conflicting status — <Link className="text-brand" href="/amazon?tab=shipments&status=needs_review">review</Link></li>}
            {data.q.unmapped > 0 && <li><Badge tone="amber">{data.q.unmapped}</Badge> unknown SKUs/IDs — <Link className="text-brand" href="/import">map them</Link></li>}
            {data.q.mo_open > 0 && <li><Badge tone="blue">{data.q.mo_open}</Badge> manufacturing orders open — <Link className="text-brand" href="/manufacturing">open</Link></li>}
            {noStock + review + data.q.mo_open === 0 && <li className="text-muted">Nothing waiting.</li>}
          </ul>
        </Card>
      </div>
    </>
  );
}
