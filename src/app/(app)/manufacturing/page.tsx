import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { listOrders } from '@/lib/services/warehouse';
import { Card, PageHeader, Tabs, btnCls, DownloadLink } from '@/components/ui';
import Link from 'next/link';
import { OrderCard } from './order-card';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const STATUS = ['approved', 'in_progress', 'received', 'cancelled'];

export default async function Manufacturing({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('manufacturing', 'read');
  const sp = await searchParams;
  const kind = one(sp.tab) === 'po' ? 'po' : 'mo';
  const status = STATUS.includes(one(sp.status) ?? '') ? one(sp.status) : undefined;
  const d = await getDb().tx(null, async tx => ({ orders: await listOrders(tx, kind, status), c: (await tx.query<any>(`select (select count(*) from manufacturing_orders where status in ('approved','in_progress'))::int mo, (select count(*) from purchase_orders where status in ('approved','in_progress'))::int po`))[0] }));
  return (
    <>
      <PageHeader title="Manufacturing Orders" sub="Orders are created from approved decisions in Main Purchase Planning; goods receipts add to factory stock"
        actions={<DownloadLink className={btnCls()} href="/api/export/manufacturing-orders">Export Excel</DownloadLink>} />
      <Tabs active={kind} tabs={[{ id: 'mo', label: 'Manufacturing orders', href: '/manufacturing', count: d.c.mo }, { id: 'po', label: 'Purchase orders', href: '/manufacturing?tab=po', count: d.c.po }]} />
      <div className="mb-3 flex flex-wrap gap-1.5 text-xs">
        {[undefined, ...STATUS].map(s => <Link key={s ?? 'all'} href={`/manufacturing?tab=${kind}${s ? `&status=${s}` : ''}`} className={`rounded px-2 py-1 ${status === s ? 'bg-brand text-white' : 'border border-border bg-white hover:bg-slate-50'}`}>{s ? s.replace('_', ' ') : 'All'}</Link>)}
      </div>
      {d.orders.length === 0 ? <Card><p className="text-sm text-muted">No {kind === 'mo' ? 'manufacturing' : 'purchase'} orders{status ? ` with status “${status.replace('_', ' ')}”` : ''}. Approve SKUs on the <Link className="text-brand" href="/planning?tab=decisions">decision table</Link> and press “Generate order”.</p></Card> : (
        <div className="space-y-4">{d.orders.map(o => <OrderCard key={o.id} o={o} kind={kind} canReceive={can(user, 'manufacturing', 'write')} canCancel={can(user, 'manufacturing', 'approve')} />)}</div>)}
    </>
  );
}
