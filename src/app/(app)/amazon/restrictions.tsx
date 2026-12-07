'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, inputCls } from '@/components/ui';
import { addRestrictionAction, restrictionAction } from './actions';

export type RestrictionRow = { product_id: string; sku: string; name: string | null; reason: string | null; changed_at: string; by: string | null };

export function Restrictions({ rows, canAdd, canLift }: { rows: RestrictionRow[]; canAdd: boolean; canLift: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [sku, setSku] = useState(''); const [why, setWhy] = useState('');
  const [q, setQ] = useState('');
  const shown = rows.filter(r => !q || r.sku.toLowerCase().includes(q.toLowerCase()) || (r.name ?? '').toLowerCase().includes(q.toLowerCase()));
  const lift = (r: RestrictionRow) => {
    const reason = prompt(`Lift the restriction on ${r.sku}? Enter the reason (recorded in the audit log):`);
    if (!reason) return;
    start(async () => { const res = await restrictionAction(r.product_id, false, reason); if (res.ok) { setErr(null); router.refresh(); } else setErr(res.error); });
  };
  return (
    <div>
      {err && <Notice tone="red">{err}</Notice>}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className={`${inputCls} w-64`} placeholder="Search restricted SKUs…" value={q} onChange={e => setQ(e.target.value)} />
        {canAdd && <span className="ml-auto flex items-center gap-1.5">
          <input className={`${inputCls} w-48 uppercase`} placeholder="SKU to restrict" value={sku} onChange={e => setSku(e.target.value)} />
          <input className={`${inputCls} w-52`} placeholder="Reason" value={why} onChange={e => setWhy(e.target.value)} />
          <button type="button" className={btnCls('primary')} disabled={pending || !sku.trim()} onClick={() => start(async () => { const r = await addRestrictionAction(sku, why); if (r.ok) { setSku(''); setWhy(''); setErr(null); router.refresh(); } else setErr(r.error); })}>Restrict</button>
        </span>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-border bg-panel">
        <table className="w-full text-sm"><thead><tr className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><th className="px-3 py-2">SKU</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Reason</th><th className="px-3 py-2">Since</th><th className="px-3 py-2">By</th><th /></tr></thead>
          <tbody className="[&_td]:border-t [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5">
            {shown.map(r => <tr key={r.product_id}><td className="font-medium">{r.sku}</td><td className="max-w-64 truncate">{r.name ?? ''}</td><td>{r.reason ?? ''}</td><td className="whitespace-nowrap">{new Date(r.changed_at).toLocaleDateString('en-IN')}</td><td>{r.by ?? '—'}</td>
              <td>{canLift ? <button type="button" className={btnCls()} disabled={pending} onClick={() => lift(r)}>Lift restriction</button> : <span className="text-xs text-muted" title="Needs Amazon approve right">locked</span>}</td></tr>)}
            {!shown.length && <tr><td colSpan={6} className="py-8 text-center text-muted">No restricted SKUs.</td></tr>}
          </tbody></table>
      </div>
      <p className="mt-2 text-xs text-muted">Restricted SKUs are excluded from every recommendation and cannot be put on a shipment. Only a user with Amazon approval rights can lift a restriction.</p>
    </div>
  );
}
