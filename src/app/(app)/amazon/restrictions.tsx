'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Badge, Notice, btnCls, inputCls } from '@/components/ui';
import type { ChannelRestrictionRow } from '@/lib/services/restrictions';
import { addRestrictionsAction, restrictionChannelsAction } from './actions';

const CHANNELS = { amazon: { amazon: true, blinkit: false }, blinkit: { amazon: false, blinkit: true }, both: { amazon: true, blinkit: true } } as const;
export type RestrictChannel = keyof typeof CHANNELS;

export function Restrictions({ rows, canAdd, canLift }: { rows: ChannelRestrictionRow[]; canAdd: boolean; canLift: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [skus, setSkus] = useState(''); const [why, setWhy] = useState(''); const [channel, setChannel] = useState<RestrictChannel>('amazon');
  const [q, setQ] = useState(''); const [show, setShow] = useState<'all' | 'amazon' | 'blinkit'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const shown = rows.filter(r => (show === 'all' || r[show]) && (!q || r.sku.toLowerCase().includes(q.toLowerCase()) || (r.name ?? '').toLowerCase().includes(q.toLowerCase())));
  const sel = rows.filter(r => picked.has(r.product_id));
  const allShown = shown.length > 0 && shown.every(r => picked.has(r.product_id));

  const run = (ids: string[], to: { amazon: boolean; blinkit: boolean }, what: string) => {
    const opening = !to.amazon && rows.some(r => ids.includes(r.product_id) && r.amazon);
    const reason = prompt(`${what} — ${ids.length} SKU(s).${opening ? ' Amazon will be open again for them.' : ''}\nReason (recorded in the log):`, to.blinkit && !to.amazon ? 'Restricted on Blinkit only' : '');
    if (reason === null) return;
    if (opening && !reason.trim()) { setErr('Give a reason for lifting an Amazon restriction'); return; }
    start(async () => { const res = await restrictionChannelsAction(ids, to.amazon, to.blinkit, reason); if (res.ok) { setErr(null); setPicked(new Set()); router.refresh(); } else setErr(res.error); });
  };
  const add = () => start(async () => {
    const to = CHANNELS[channel];
    const r = await addRestrictionsAction(skus, to.amazon, to.blinkit, why);
    if (r.ok) { setSkus(''); setWhy(''); setErr(null); router.refresh(); } else setErr(r.error);
  });
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });

  return (
    <div>
      {err && <Notice tone="red">{err}</Notice>}
      {canAdd && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <input className={`${inputCls} w-72 uppercase`} placeholder="SKU(s) to restrict — comma separated" value={skus} onChange={e => setSkus(e.target.value)} />
          <select className={inputCls} value={channel} onChange={e => setChannel(e.target.value as RestrictChannel)} aria-label="Restrict on">
            <option value="amazon">on Amazon</option><option value="blinkit">on Blinkit</option><option value="both">on both</option>
          </select>
          <input className={`${inputCls} w-52`} placeholder="Reason" value={why} onChange={e => setWhy(e.target.value)} />
          <button type="button" className={btnCls('primary')} disabled={pending || !skus.trim()} onClick={add}>Restrict</button>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className={`${inputCls} w-64`} placeholder="Search restricted SKUs…" value={q} onChange={e => setQ(e.target.value)} />
        {(['all', 'amazon', 'blinkit'] as const).map(k => <button key={k} type="button" className={btnCls(show === k ? 'primary' : 'ghost')} onClick={() => setShow(k)}>{k === 'all' ? `All (${rows.length})` : `${k === 'amazon' ? 'Amazon' : 'Blinkit'} (${rows.filter(r => r[k]).length})`}</button>)}
        {canAdd && sel.length > 0 && (
          <span className="ml-auto flex flex-wrap items-center gap-1.5 text-sm">
            <b>{sel.length} selected:</b>
            {canLift && <button type="button" className={btnCls()} disabled={pending} onClick={() => run([...picked], CHANNELS.blinkit, 'Blinkit only (open for Amazon)')}>Blinkit only</button>}
            {canLift && <button type="button" className={btnCls()} disabled={pending} onClick={() => run([...picked], CHANNELS.amazon, 'Amazon only')}>Amazon only</button>}
            <button type="button" className={btnCls()} disabled={pending} onClick={() => run([...picked], CHANNELS.both, 'Restrict on both')}>Both</button>
            {canLift && <button type="button" className={btnCls()} disabled={pending} onClick={() => run([...picked], { amazon: false, blinkit: false }, 'Lift restriction')}>Lift</button>}
          </span>
        )}
      </div>
      <div className="overflow-x-auto rounded-lg border border-border bg-panel">
        <table className="w-full text-sm"><thead><tr className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <th className="w-8 px-3 py-2"><input type="checkbox" aria-label="Select all shown" checked={allShown} onChange={() => setPicked(allShown ? new Set() : new Set(shown.map(r => r.product_id)))} /></th>
          <th className="px-3 py-2">SKU</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Restricted on</th><th className="px-3 py-2">Reason</th><th className="px-3 py-2">Since</th><th className="px-3 py-2">By</th></tr></thead>
          <tbody className="[&_td]:border-t [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5">
            {shown.map(r => <tr key={r.product_id}>
              <td><input type="checkbox" aria-label={`Select ${r.sku}`} checked={picked.has(r.product_id)} onChange={() => toggle(r.product_id)} /></td>
              <td className="font-medium">{r.sku}</td><td className="max-w-64 truncate">{r.name ?? ''}</td>
              <td className="space-x-1 whitespace-nowrap">{r.amazon && <Badge tone="red">Amazon</Badge>}{r.blinkit && <Badge tone="amber">Blinkit</Badge>}</td>
              <td>{r.reason ?? ''}</td><td className="whitespace-nowrap">{r.changed_at ? new Date(r.changed_at).toLocaleDateString('en-IN') : ''}</td><td>{r.by ?? '—'}</td></tr>)}
            {!shown.length && <tr><td colSpan={7} className="py-8 text-center text-muted">No restricted SKUs.</td></tr>}
          </tbody></table>
      </div>
      <p className="mt-2 text-xs text-muted">An <b>Amazon</b> restriction removes the SKU from Amazon requirements and shipments. A <b>Blinkit</b> restriction does not affect Amazon. Lifting an Amazon restriction needs Amazon approval rights. Every change is in the <a className="underline" href="/logs?type=restrictions">Activity Log</a>.</p>
    </div>
  );
}
