import Link from 'next/link';
import { readTx } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { LOG_TYPES, listLogs, type LogType } from '@/lib/services/logs';
import { Badge, PageHeader, SimpleTable, Tabs, btnCls, inputCls } from '@/components/ui';

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const TONE: Record<string, 'green' | 'amber' | 'red' | 'blue'> = { insert: 'green', create: 'green', update: 'amber', delete: 'red' };

export default async function LogsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireAccess('reports', 'read');
  const sp = await searchParams;
  const raw = one(sp.type);
  const type = raw && Object.hasOwn(LOG_TYPES, raw) ? (raw as LogType) : undefined;
  const q = (one(sp.q) ?? '').slice(0, 60);
  const page = Math.min(1000, Math.max(1, Math.floor(Number(one(sp.page))) || 1));
  const { rows, more } = await listLogs(readTx(), { type, q, page, superAdmin: user.role === 'super_admin' });
  const href = (o: { type?: string; page?: number }) => {
    const u = new URLSearchParams();
    if (o.type) u.set('type', o.type);
    if (q) u.set('q', q);
    if (o.page && o.page > 1) u.set('page', String(o.page));
    const s = u.toString();
    return s ? `/logs?${s}` : '/logs';
  };
  return (
    <>
      <PageHeader title="Activity Log" sub="Who changed what, and when. Newest first." />
      <Tabs active={type ?? 'all'} tabs={[{ id: 'all', label: 'All', href: href({}) }, ...Object.entries(LOG_TYPES).map(([id, t]) => ({ id, label: t.label, href: href({ type: id }) }))]} />
      <form className="mb-3 flex gap-2" action="/logs">
        {type && <input type="hidden" name="type" value={type} />}
        <input name="q" defaultValue={q} className={`${inputCls} w-72`} placeholder="Search SKU, STO number or person…" />
        <button className={btnCls('primary')}>Search</button>
      </form>
      <SimpleTable head={[{ label: 'When' }, { label: 'Who' }, { label: 'Action' }, { label: 'What' }, { label: 'Record' }, { label: 'Change' }]} empty={rows.length ? undefined : 'Nothing found.'}>
        {rows.map(r => (
          <tr key={r.id}>
            <td className="whitespace-nowrap">{new Date(r.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
            <td className="max-w-40 truncate" title={r.who}>{r.who}</td>
            <td><Badge tone={TONE[r.action] ?? 'blue'}>{r.action}</Badge></td>
            <td className="whitespace-nowrap">{r.what}</td>
            <td className="whitespace-nowrap font-medium">{r.record}</td>
            <td className="text-xs text-slate-600">{r.change}</td>
          </tr>
        ))}
      </SimpleTable>
      <div className="mt-3 flex items-center gap-3 text-sm">
        {page > 1 && <Link className={btnCls()} href={href({ type, page: page - 1 })}>← Newer</Link>}
        <span className="text-muted">Page {page}</span>
        {more && <Link className={btnCls()} href={href({ type, page: page + 1 })}>Older →</Link>}
      </div>
    </>
  );
}
