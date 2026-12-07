import Link from 'next/link';
import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can, type Module } from '@/lib/auth/permissions';
import { Badge, Card, PageHeader, Pager, SimpleTable, btnCls, inputCls } from '@/components/ui';

const REPORTS: { kind: string; module: Module; title: string; desc: string }[] = [
  { kind: 'planning-live', module: 'planning', title: 'Main purchase plan (live)', desc: 'Every SKU with stock, requirement, projected demand, safety stock, recommended quantity and priority — plus the settings used.' },
  { kind: 'planning-decisions', module: 'planning', title: 'Purchase decisions (latest frozen run)', desc: 'System recommendation next to the approved quantity, decision, remarks and who decided.' },
  { kind: 'amazon-plan', module: 'amazon', title: 'Amazon shipment plan', desc: 'FBA stock, sales, required and recommended quantities and boxes per SKU, restricted SKUs flagged.' },
  { kind: 'amazon-shipments', module: 'amazon', title: 'Amazon shipments register', desc: 'All shipment lines with appointment, status and dispatch / delivery dates.' },
  { kind: 'blinkit-sto', module: 'blinkit', title: 'Blinkit STO register', desc: 'Every STO line with quantities, status, priority and appointment expiry.' },
  { kind: 'blinkit-alerts', module: 'blinkit', title: 'Blinkit alerts', desc: 'Low stock, unfulfilled, overdue, expired, short-dispatch and cancelled lines.' },
  { kind: 'stock-report', module: 'warehouse', title: 'Factory stock & valuation', desc: 'On hand, reserved and available per SKU, valued on the basis chosen in Settings.' },
  { kind: 'inward', module: 'inward', title: 'Inward register', desc: 'All goods-in records, including whether each one changed stock.' },
  { kind: 'manufacturing-orders', module: 'manufacturing', title: 'Manufacturing & purchase orders', desc: 'Ordered, received and outstanding quantities per order line.' },
  { kind: 'sku-master', module: 'sku_master', title: 'SKU Master', desc: 'All SKUs with identifiers, packing, lead times, costs and stock — can be edited and re-imported.' },
  { kind: 'import-history', module: 'import', title: 'Import history', desc: 'Every file imported, its fingerprint, who imported it and what changed.' },
  { kind: 'audit-log', module: 'users', title: 'Audit log (Super Admin)', desc: 'Every change to SKUs, settings, users, decisions, orders and shipment lines, with before and after values.' },
];
const one = (v: string | string[] | undefined) => { const x = Array.isArray(v) ? v[0] : v; return x && x.trim() ? x.trim() : undefined; };

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('reports', 'read');
  const sp = await searchParams;
  const showAudit = can(user, 'users', 'read');
  const entity = one(sp.entity); const page = Math.max(1, Number(one(sp.page)) || 1);
  const audit = showAudit ? await getDb().tx(null, async tx => {
    const p: unknown[] = []; const c = ['true']; if (entity) { p.push(entity); c.push(`a.entity = $${p.length}`); }
    const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int n from audit_logs a where ${c.join(' and ')}`, p);
    const rows = await tx.query<any>(`select a.id, a.at::text at, coalesce(u.full_name, a.actor_email, 'system') who, a.action, a.entity, a.entity_id, a.before, a.after from audit_logs a left join profiles u on u.id = a.actor where ${c.join(' and ')} order by a.id desc limit 40 offset ${(page - 1) * 40}`, p);
    const ents = await tx.query<{ entity: string }>(`select distinct entity from audit_logs order by 1`);
    return { n, rows, pages: Math.max(1, Math.ceil(n / 40)), ents: ents.map(e => e.entity) };
  }) : null;
  const diff = (a: any) => { if (a.action === 'delete') return 'deleted'; if (a.action === 'insert') return 'created'; const ks = Object.keys(a.after ?? {}).filter(k => !['updated_at', 'created_at'].includes(k) && JSON.stringify(a.after[k]) !== JSON.stringify(a.before?.[k])); return ks.slice(0, 4).map(k => `${k}: ${JSON.stringify(a.before?.[k]) ?? '—'} → ${JSON.stringify(a.after[k])}`).join('; ') + (ks.length > 4 ? ` (+${ks.length - 4})` : ''); };
  return (
    <>
      <PageHeader title="Reports" sub="Excel downloads — figures are recalculated on the server at the moment you download" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {REPORTS.filter(r => can(user, r.module, 'read')).map(r => (
          <Card key={r.kind}><div className="flex h-full flex-col justify-between gap-3"><div><div className="font-medium">{r.title}</div><p className="mt-1 text-sm text-muted">{r.desc}</p></div><div><a className={btnCls()} href={`/api/export/${r.kind}`}>Download Excel</a></div></div></Card>
        ))}
      </div>
      {audit && (
        <Card className="mt-6" title={`Audit log (${audit.n.toLocaleString('en-IN')} entries)`} actions={
          <form method="get" className="flex items-center gap-1.5"><select name="entity" defaultValue={entity ?? ''} className={inputCls}><option value="">All records</option>{audit.ents.map(e => <option key={e}>{e}</option>)}</select><button className={btnCls()} type="submit">Filter</button></form>}>
          <SimpleTable head={[{ label: 'When' }, { label: 'Who' }, { label: 'Action' }, { label: 'Record' }, { label: 'Change' }]} empty={audit.rows.length ? undefined : 'Nothing recorded yet.'}>
            {audit.rows.map((a: any) => <tr key={a.id}><td className="whitespace-nowrap">{String(a.at).slice(0, 16)}</td><td>{a.who}</td><td><Badge tone={a.action === 'delete' ? 'red' : a.action === 'insert' ? 'green' : 'blue'}>{a.action}</Badge></td><td className="whitespace-nowrap">{a.entity}</td><td className="max-w-xl truncate text-xs" title={diff(a)}>{diff(a)}</td></tr>)}
          </SimpleTable>
          <Pager page={page} pages={audit.pages} total={audit.n} makeHref={p => `/reports?${new URLSearchParams({ ...(entity ? { entity } : {}), page: String(p) })}`} />
        </Card>
      )}
      <p className="mt-4 text-xs text-muted">Looking for a screen-level export? Every table also has an <b>Export CSV</b> button, and the Amazon, Blinkit, planning and SKU screens have <Link className="text-brand" href="/planning">Excel export</Link> buttons that respect your current filters where noted.</p>
    </>
  );
}
