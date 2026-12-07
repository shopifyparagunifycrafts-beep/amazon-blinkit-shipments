import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can, canChangeRestriction } from '@/lib/auth/permissions';
import { loadSettings } from '@/lib/services/settings';
import { amazonFbaRows, amazonLines, amazonPlanRows, amazonPlans, amazonRestrictions } from '@/lib/services/amazon';
import { Card, PageHeader, Stat, Tabs, btnCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { PlanTable, type PlanRow } from './plan-table';
import { LinesTable } from './lines-table';
import { Restrictions } from './restrictions';
import { FbaTable } from './fba-table';
import { ShipmentTools } from './shipment-tools';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const TABS = ['plan', 'shipments', 'fba', 'restricted'] as const;

export default async function AmazonPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('amazon', 'read');
  const sp = await searchParams;
  const tab = (TABS as readonly string[]).includes(one(sp.tab) ?? '') ? one(sp.tab)! : 'plan';
  const canWrite = can(user, 'amazon', 'write');
  const data = await getDb().tx(null, async tx => {
    const settings = await loadSettings(tx);
    const [plan, lines, fba, restr, plans] = await Promise.all([
      tab === 'plan' || tab === 'restricted' ? amazonPlanRows(tx, settings) : Promise.resolve([]), tab === 'shipments' ? amazonLines(tx) : Promise.resolve([]),
      tab === 'fba' ? amazonFbaRows(tx, settings) : Promise.resolve([]), tab === 'restricted' ? amazonRestrictions(tx) : Promise.resolve([]), tab === 'plan' ? amazonPlans(tx) : Promise.resolve([]),
    ]);
    const [c] = await tx.query<any>(`select
      count(*) filter (where status='planned')::int planned, coalesce(sum(qty) filter (where status='planned'),0)::int planned_q,
      count(*) filter (where status='dispatched')::int transit, coalesce(sum(qty) filter (where status='dispatched'),0)::int transit_q,
      count(*) filter (where status='delivered')::int delivered, count(*) filter (where status='cancelled')::int cancelled, count(*) filter (where status='needs_review')::int review from amazon_shipment_items`);
    const skus = tab === 'shipments' && canWrite ? (await tx.query<{ s: string }>(`select display_sku s from products where active order by sku limit 5000`)).map(r => r.s) : [];
    return { settings, plan, lines, fba, restr, plans, c, skus };
  });
  const planRows: PlanRow[] = data.plan.map(r => ({ id: r.productId, sku: r.sku, asin: r.asin, name: r.name, boxQty: r.boxQty, hsn: r.hsn, declared: r.declaredValue, fbaTotal: r.fbaTotal, fbaSellable: r.fbaSellable,
    s7: r.sales7, s15: r.sales15, s30: r.sales30, velocity: r.dailyVelocity, planned: r.plannedQty, transit: r.inTransitQty, required: r.required, rec: r.recommendedQty, recBoxes: r.recommendedBoxes, restricted: r.restricted }));
  const q = one(sp.q);
  const exp = tab === 'shipments' ? 'amazon-shipments' : 'amazon-plan';

  return (
    <>
      <PageHeader title="Amazon Management" sub={`Replenishment from FBA stock and sales · cover ${data.settings.amazon.coverDays} days · excluded FCs: ${data.settings.amazon.excludedFcCodes.join(', ') || 'none'}`}
        actions={tab === 'plan' || tab === 'shipments' ? <a className={btnCls()} href={`/api/export/${exp}`}>Export Excel</a> : undefined} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Planned, not dispatched" value={fmt(data.c.planned_q)} sub={`${data.c.planned} lines`} href="/amazon?tab=shipments&status=planned" />
        <Stat label="In transit" value={fmt(data.c.transit_q)} sub={`${data.c.transit} lines`} href="/amazon?tab=shipments&status=dispatched" />
        <Stat label="Delivered lines" value={fmt(data.c.delivered)} href="/amazon?tab=shipments&status=delivered" />
        <Stat label="Cancelled lines" value={fmt(data.c.cancelled)} href="/amazon?tab=shipments&status=cancelled" />
        <Stat label="Needs review" value={fmt(data.c.review)} tone={data.c.review ? 'amber' : undefined} href="/amazon?tab=shipments&status=needs_review" />
      </div>
      <Tabs active={tab} tabs={[{ id: 'plan', label: 'Shipment planning', href: '/amazon' }, { id: 'shipments', label: 'Shipments', href: '/amazon?tab=shipments' }, { id: 'fba', label: 'FBA inventory', href: '/amazon?tab=fba' }, { id: 'restricted', label: 'Restricted SKUs', href: '/amazon?tab=restricted' }]} />
      {tab === 'plan' && (
        <>
          <PlanTable rows={planRows} canWrite={canWrite} initialQuery={q} />
          <Card className="mt-4" title="Saved plans">
            {data.plans.length === 0 ? <p className="text-sm text-muted">No saved plans yet.</p> : (
              <table className="w-full text-sm"><tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:py-1.5">
                {data.plans.map(p => <tr key={p.id}><td className="font-medium">{p.name}</td><td>{new Date(p.created_at).toLocaleString('en-IN')}</td><td>{p.by ?? ''}</td><td className="num">{p.items} SKUs · {p.adjusted} adjusted</td><td className="text-right"><a className="text-brand" href={`/api/export/amazon-plan?plan=${p.id}`}>Export</a></td></tr>)}
              </tbody></table>)}
          </Card>
        </>
      )}
      {tab === 'shipments' && canWrite && <ShipmentTools skus={data.skus} />}
      {tab === 'shipments' && <LinesTable rows={data.lines} canWrite={canWrite} initialStatus={one(sp.status)} initialQuery={q} />}
      {tab === 'fba' && <FbaTable rows={data.fba} />}
      {tab === 'restricted' && <Restrictions rows={data.restr} canAdd={canWrite} canLift={canChangeRestriction(user)} />}
    </>
  );
}
