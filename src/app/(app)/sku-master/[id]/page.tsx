import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { productDetail } from '@/lib/services/sku-master';
import { Badge, Card, Notice, PageHeader, SimpleTable, Stat, StatusBadge } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { ProductForm } from '../product-form';
import { Identifiers } from '../identifiers';

export default async function SkuDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAccess('sku_master', 'read');
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await getDb().tx(null, tx => productDetail(tx, id));
  if (!d) notFound();
  const canWrite = can(user, 'sku_master', 'write');
  const p = d.p;
  const changed = (a: any) => { const keys = Object.keys(a.after ?? {}).filter(k => k !== 'updated_at' && JSON.stringify(a.after[k]) !== JSON.stringify(a.before?.[k])); return keys.map(k => `${k}: ${a.before?.[k] ?? '—'} → ${a.after[k] ?? '—'}`).join('; '); };
  return (
    <>
      <PageHeader title={p.display_sku} sub={<>{p.name ?? 'No name'} · <Link className="text-brand" href="/sku-master">← all SKUs</Link></>} />
      {!p.active && <Notice tone="amber">This SKU is inactive and is left out of planning.</Notice>}
      {d.restricted && <Notice tone="red">Restricted on Amazon{d.restricted.reason ? `: ${d.restricted.reason}` : ''}. It is excluded from replenishment until an authorised user lifts the restriction.</Notice>}
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Factory stock" value={fmt(d.stock.onHand)} sub={d.stock.recorded ? `${fmt(d.stock.reserved)} reserved` : 'No stock record yet — treated as 0'} />
        <Stat label="Amazon lines" value={fmt(d.az.reduce((a: number, r: any) => a + r.n, 0))} sub={d.az.map((r: any) => `${r.n} ${r.status}`).join(' · ') || 'none'} />
        <Stat label="Blinkit lines" value={fmt(d.bl.reduce((a: number, r: any) => a + r.n, 0))} sub={d.bl.map((r: any) => `${r.n} ${r.status}`).join(' · ') || 'none'} />
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card title="Details"><ProductForm id={id} canWrite={canWrite} initial={{ ...p, display_sku: p.display_sku }} /></Card>
          <Card title="Recent stock movements">
            <SimpleTable head={[{ label: 'When' }, { label: 'Type' }, { label: 'Change', num: true }, { label: 'Reserved', num: true }, { label: 'Note' }, { label: 'By' }]} empty={d.moves.length ? undefined : 'No movements yet.'}>
              {d.moves.map((m: any) => <tr key={m.id}><td className="whitespace-nowrap">{String(m.at).slice(0, 16)}</td><td>{m.type.replace('_', ' ')}</td><td className={`num ${m.qty_delta < 0 ? 'text-red-600' : ''}`}>{m.qty_delta > 0 ? '+' : ''}{fmt(m.qty_delta)}</td><td className="num">{m.reserved_delta ? fmt(m.reserved_delta) : ''}</td><td className="max-w-64 truncate" title={m.remarks ?? ''}>{m.remarks ?? ''}</td><td>{m.by ?? ''}</td></tr>)}
            </SimpleTable>
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Identifiers"><Identifiers productId={id} items={d.identifiers} canWrite={canWrite} /></Card>
          <Card title="Change history">
            {d.audit.length === 0 ? <p className="text-sm text-muted">No changes recorded.</p> : (
              <ul className="space-y-2 text-xs">{d.audit.map((a: any, i: number) => <li key={i}><Badge tone={a.action === 'insert' ? 'green' : 'blue'}>{a.action}</Badge> <span className="text-muted">{String(a.at).slice(0, 16)} · {a.who}</span>{a.action === 'update' && <div className="mt-0.5 text-slate-600">{changed(a) || 'no visible change'}</div>}</li>)}</ul>)}
          </Card>
          {d.az.length + d.bl.length > 0 && <Card title="Shipment & STO lines by status"><div className="flex flex-wrap gap-1.5">{[...d.az.map((r: any) => ['Amazon', r]), ...d.bl.map((r: any) => ['Blinkit', r])].map(([ch, r]: any, i) => <span key={i} className="text-xs">{ch} <StatusBadge s={r.status} /> {r.n}</span>)}</div></Card>}
        </div>
      </div>
    </>
  );
}
