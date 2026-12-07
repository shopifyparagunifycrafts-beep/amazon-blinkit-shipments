import Link from 'next/link';
import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { listInward } from '@/lib/services/warehouse';
import { Badge, PageHeader, Pager, SimpleTable, Stat, btnCls, inputCls } from '@/components/ui';
import { fmt, money, today } from '@/lib/cn';
import { InwardForm } from './inward-form';

const one = (v: string | string[] | undefined) => { const x = Array.isArray(v) ? v[0] : v; return x && x.trim() ? x.trim() : undefined; };
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export default async function Inward({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('inward', 'read');
  const sp = await searchParams;
  const f = { q: one(sp.q), from: isDate(one(sp.from)) ? one(sp.from) : undefined, to: isDate(one(sp.to)) ? one(sp.to) : undefined };
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const d = await getDb().tx(null, async tx => ({ list: await listInward(tx, f, page), skus: (await tx.query<{ sku: string }>(`select display_sku sku from products where active order by sku`)).map(r => r.sku) }));
  const qs = (p: number) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ ...f, page: p })) if (v) u.set(k, String(v)); return '/inward?' + u; };
  return (
    <>
      <PageHeader title="Inward Management" sub="Finished goods received into the factory warehouse" actions={<a className={btnCls()} href="/api/export/inward">Export Excel</a>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="Records (filtered)" value={fmt(d.list.total)} /><Stat label="Units (filtered)" value={fmt(d.list.units)} /></div>
      {can(user, 'inward', 'write') && <InwardForm skus={d.skus} todayStr={today()} />}
      <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
        <input name="q" defaultValue={f.q} placeholder="Search SKU, source, remarks…" className={`${inputCls} w-64`} />
        <label className="flex items-center gap-1 text-xs text-muted">from <input type="date" name="from" defaultValue={f.from} className={inputCls} /></label>
        <label className="flex items-center gap-1 text-xs text-muted">to <input type="date" name="to" defaultValue={f.to} className={inputCls} /></label>
        <button className={btnCls('primary')} type="submit">Filter</button><Link className={btnCls('ghost')} href="/inward">Clear</Link>
      </form>
      <div className="rounded-lg border border-border bg-panel">
        <SimpleTable head={[{ label: 'Date' }, { label: 'SKU' }, { label: 'Qty', num: true }, { label: 'Amount', num: true }, { label: 'Source' }, { label: 'Remarks' }, { label: 'Stock effect' }, { label: 'By' }]} empty={d.list.rows.length ? undefined : 'No inward records match.'}>
          {d.list.rows.map((r: any) => <tr key={r.id}><td className="whitespace-nowrap">{r.date}</td><td className="font-medium">{r.sku}</td><td className="num">{fmt(r.qty)}</td><td className="num">{money(r.amount)}</td><td>{r.source ?? ''}</td><td className="max-w-64 truncate" title={r.remarks ?? ''}>{r.remarks ?? ''}</td>
            <td>{r.posted ? <Badge tone="green">added to stock</Badge> : <Badge tone="gray" >history only</Badge>}</td><td>{r.by ?? ''}</td></tr>)}
        </SimpleTable>
        <Pager page={page} pages={d.list.pages} total={d.list.total} makeHref={qs} />
      </div>
      <p className="mt-2 text-xs text-muted">“History only” records came from the workbook and pre-date the stock snapshot already included in opening stock, so they are shown but not added again.</p>
    </>
  );
}
