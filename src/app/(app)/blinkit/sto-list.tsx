'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, useTransition } from 'react';
import { Badge, Notice, StatusBadge, btnCls, inputCls } from '@/components/ui';
import { cn, fmt, today } from '@/lib/cn';
import { boxesFor, dmPerUnit, hasSize, vmPerUnit } from '@/lib/engine/dimensions';
import type { StoLineDetail, StoRow } from '@/lib/services/blinkit';
import { addStoLineAction, cancelStoAction, deleteStoAction, listSkusAction, moveStoLinesAction, returnStoAction, stoDetailAction } from './actions';
import { LineActions } from './line-actions';
import { GodownSelect } from '@/components/godown-select';
import { godownLabel, type Godown } from '@/lib/godowns';

type Detail = NonNullable<Awaited<ReturnType<typeof stoDetailAction>> extends infer R ? R extends { ok: true; data: infer D } ? D : never : never>;
const digits = (s: string) => s.replace(/[^\d]/g, '');
const STATUS_ORDER = ['planned', 'dispatched', 'delivered', 'expired', 'needs_review', 'cancelled'] as const;

/** What an STO is, in one badge: all its lines in the same state → that state, otherwise a chip per state. */
function StoStatus({ by }: { by: StoRow['by'] }) {
  const on = STATUS_ORDER.filter(s => by[s] > 0);
  if (on.length === 1) return <StatusBadge s={on[0]} />;
  return <span className="flex flex-wrap gap-1">{on.map(s => <span key={s} className="inline-flex items-center gap-0.5"><StatusBadge s={s} /><span className="text-xs text-muted">×{by[s]}</span></span>)}</span>;
}

/** One row per STO. Click a row to open it: all its lines, with dispatch / deliver / cancel / edit / delete / short quantity. */
export function StoList({ rows, canWrite, openRo }: { rows: StoRow[]; canWrite: boolean; openRo?: string }) {
  const [open, setOpen] = useState<string | null>(openRo ?? null);
  const th = 'sticky top-0 whitespace-nowrap border-b border-border bg-slate-50 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';
  return (
    <>
      <div className="max-h-[70vh] overflow-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead><tr>{['STO no.', 'Warehouse', 'Created', 'Expected', 'Lines', 'Required', 'Dispatched', 'Received', 'Short', 'Status', 'Priority', 'Appt. expiry'].map((h, i) => <th key={h} className={cn(th, i >= 4 && i <= 8 && 'text-right')}>{h}</th>)}</tr></thead>
          <tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5 [&_tr:hover]:bg-slate-50">
            {rows.map(r => (
              <tr key={r.ro} className="cursor-pointer bg-white" onClick={() => setOpen(r.ro)}>
                <td className="whitespace-nowrap font-medium"><button type="button" className="text-brand hover:underline" onClick={e => { e.stopPropagation(); setOpen(r.ro); }}>{r.ro}</button></td>
                <td className="whitespace-nowrap">{r.warehouse ?? '—'}</td><td className="whitespace-nowrap">{r.created ?? ''}</td><td className="whitespace-nowrap">{r.expected ?? ''}</td>
                <td className="text-right tabular-nums">{fmt(r.lines)}</td><td className="text-right tabular-nums">{fmt(r.required)}</td><td className="text-right tabular-nums">{fmt(r.dispatched)}</td><td className="text-right tabular-nums">{fmt(r.received)}</td>
                <td className="text-right tabular-nums">{r.shortDispatch + r.shortReceipt ? <span className="text-amber-700" title={`Short on dispatch ${r.shortDispatch} · short on delivery ${r.shortReceipt}`}>{fmt(r.shortDispatch + r.shortReceipt)}</span> : '—'}</td>
                <td><StoStatus by={r.by} /></td><td>{r.priority ?? ''}</td><td className="whitespace-nowrap">{r.expiry ?? ''}</td>
              </tr>))}
          </tbody>
        </table>
        {!rows.length && <div className="px-4 py-8 text-center text-sm text-muted">No STOs match these filters.</div>}
      </div>
      {open && <StoDialog ro={open} canWrite={canWrite} onClose={() => setOpen(null)} />}
    </>
  );
}

type Mode = null | 'dispatch' | 'deliver' | 'cancel';

/** One "+ SKU" for the whole STO: adds the SKU as a required / planned line. */
function AddSkuDialog({ ro, onClose, onAdded }: { ro: string; onClose: () => void; onAdded: () => void }) {
  const [sku, setSku] = useState(''); const [qty, setQty] = useState(''); const [skus, setSkus] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null); const [pending, start] = useTransition();
  useEffect(() => { listSkusAction().then(r => { if (r.ok) setSkus(r.data); }); }, []);
  const add = () => start(async () => { const r = await addStoLineAction(ro, sku, Number(qty)); if (r.ok) { onAdded(); onClose(); } else setErr(r.error); });
  const ready = !!sku.trim() && !!qty && Number(qty) > 0;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Add SKU to STO">
      <div className="w-full max-w-md rounded-lg border border-border bg-panel p-4 text-left shadow-xl">
        <div className="mb-1 text-sm font-semibold">Add a SKU to STO {ro}</div>
        <p className="mb-3 text-xs text-muted">The SKU is added as a <b>required / planned</b> line. Dispatch it afterwards like any other line. A SKU can be on an STO only once.</p>
        <datalist id="add-line-skus">{skus.map(s => <option key={s} value={s} />)}</datalist>
        <div className="flex items-end gap-2">
          <label className="flex-1 text-xs text-muted">SKU (or UPC)<input className={`${inputCls} mt-1 block w-full uppercase`} list="add-line-skus" value={sku} autoFocus onChange={e => setSku(e.target.value)} aria-label="SKU to add to the STO" onKeyDown={e => { if (e.key === 'Enter' && ready) add(); }} /></label>
          <label className="text-xs text-muted">Qty<input className={`${inputCls} mt-1 block w-24 text-right`} inputMode="numeric" value={qty} onChange={e => setQty(digits(e.target.value))} aria-label="Quantity to add to the STO" onKeyDown={e => { if (e.key === 'Enter' && ready) add(); }} /></label>
        </div>
        {err && <div className="mt-3"><Notice tone="red">{err}</Notice></div>}
        <div className="mt-4 flex justify-end gap-2"><button type="button" className={btnCls('ghost')} onClick={onClose}>Cancel</button><button type="button" className={btnCls('primary')} disabled={pending || !ready} onClick={add}>{pending ? 'Adding…' : 'Add to STO'}</button></div>
      </div>
    </div>
  );
}

function StoDialog({ ro, canWrite, onClose }: { ro: string; canWrite: boolean; onClose: () => void }) {
  const router = useRouter();
  const [d, setD] = useState<Detail | null | undefined>(undefined);   // undefined = loading, null = not found
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(null); const [adding, setAdding] = useState(false);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [on, setOn] = useState(today()); const [reason, setReason] = useState('');
  const [from, setFrom] = useState<Godown>('A16');
  const [pending, start] = useTransition();

  const load = useCallback(() => { stoDetailAction(ro).then(r => { if (r.ok) setD(r.data as Detail | null); else { setErr(r.error); setD(null); } }); }, [ro]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const changed = () => { router.refresh(); load(); };

  const lines: StoLineDetail[] = d?.lines ?? [];
  const planned = lines.filter(l => l.status === 'planned');
  const dispatched = lines.filter(l => l.status === 'dispatched');
  const open = (m: 'dispatch' | 'deliver' | 'cancel') => {
    setErr(null); setMsg(null); setMode(m); setOn(today()); setReason('');
    setQty(Object.fromEntries((m === 'dispatch' ? planned : dispatched).map(l => [l.id, String(m === 'dispatch' ? l.required : l.dispatched)])));
  };
  const target = mode === 'dispatch' ? planned : mode === 'deliver' ? dispatched : [];
  const bad = target.some(l => qty[l.id] === undefined || qty[l.id] === '' || Number(qty[l.id]) > (mode === 'dispatch' ? l.required : l.dispatched));
  const shorts = target.reduce((s, l) => s + Math.max(0, (mode === 'dispatch' ? l.required : l.dispatched) - Number(qty[l.id] || 0)), 0);

  const run = (f: () => Promise<{ ok: true; data?: unknown } | { ok: false; error: string }>, ok: string, closeAfter = false) => start(async () => {
    const r = await f();
    if (r.ok) { setErr(null); setMode(null); setMsg(ok); router.refresh(); if (closeAfter) onClose(); else load(); } else { setErr(r.error); setMsg(null); }
  });
  const apply = () => {
    if (mode === 'cancel') return run(() => cancelStoAction(ro, reason || null, on), `STO ${ro} cancelled.`);
    const to = mode === 'dispatch' ? 'dispatched' as const : 'delivered' as const;
    run(() => moveStoLinesAction(ro, to, target.map(l => ({ id: l.id, qty: Number(qty[l.id]) })), on, from), `${target.length} line${target.length === 1 ? '' : 's'} marked ${to}${to === 'dispatched' ? ` from ${godownLabel(from)}` : ''}.`);
  };
  const remove = () => {
    if (!confirm(`Delete STO ${ro} completely (${lines.length} lines)?\n\nOnly possible while nothing has been dispatched. It is kept in the audit log.`)) return;
    run(() => deleteStoAction(ro), `STO ${ro} deleted.`, true);
  };
  const back = (to: 'planned' | 'dispatched') => {
    const t = to === 'planned' ? 'REQUIRED (dispatched stock goes back to the godown it left from; cancelled lines are un-cancelled)' : 'DISPATCHED (received quantity and delivery date are cleared)';
    if (confirm(`Send the eligible lines of STO ${ro} back to ${t}?`)) run(() => returnStoAction(ro, to), `STO ${ro} moved back.`);
  };

  // "Took a SS" figures for what has gone out of this STO
  const out = lines.filter(l => l.status === 'dispatched');
  const tot = out.reduce((a, l) => { const bx = boxesFor(l.dispatched, l.boxQty); const ok = hasSize(l.l, l.b, l.h); return { boxes: a.boxes + bx, vm: a.vm + (vmPerUnit(l.l, l.b, l.h, l.boxQty) ?? 0) * l.dispatched, dm: a.dm + (dmPerUnit(l.w, l.boxQty) ?? 0) * l.dispatched, missing: a.missing + (ok && l.w ? 0 : 1) }; }, { boxes: 0, vm: 0, dm: 0, missing: 0 });
  const canCancel = lines.some(l => ['planned', 'dispatched', 'expired', 'needs_review'].includes(l.status));
  const canDelete = lines.length > 0 && lines.every(l => l.deletable);
  const th = 'sticky top-0 z-10 whitespace-nowrap border-b border-border bg-slate-50 px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/40 p-3" role="dialog" aria-modal="true" aria-label={`STO ${ro}`} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      {adding && <AddSkuDialog ro={ro} onClose={() => setAdding(false)} onAdded={changed} />}
      <div className="flex max-h-full w-full max-w-6xl flex-col rounded-lg border border-border bg-panel shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <div className="text-base font-semibold">STO {ro}{d && <span className="ml-2 text-sm font-normal text-muted">{d.warehouse ?? ''}</span>}</div>
            {d && <div className="mt-0.5 text-xs text-muted">Created {d.created ?? '—'} · Expected {d.expected ?? '—'} · Appointment expiry {d.expiry ?? '—'}{d.priority ? ` · ${d.priority}` : ''} · {lines.length} lines</div>}
          </div>
          <button type="button" className={btnCls('ghost')} onClick={onClose} aria-label="Close">Close ✕</button>
        </div>

        <div className="overflow-auto px-4 py-3">
          {d === undefined && <div className="py-10 text-center text-sm text-muted">Loading…</div>}
          {d === null && <Notice tone="red">{err ?? `STO ${ro} was not found — it may have been deleted.`}</Notice>}
          {d && (
            <>
              {canWrite && (
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <button type="button" className={btnCls('outline')} onClick={() => { setMode(null); setAdding(true); }} title={`Add another SKU to STO ${ro}`}>+ SKU</button>
                  {planned.length > 0 && <button type="button" className={btnCls(mode === 'dispatch' ? 'primary' : 'outline')} onClick={() => open('dispatch')}>Dispatch ({planned.length})</button>}
                  {dispatched.length > 0 && <button type="button" className={btnCls(mode === 'deliver' ? 'primary' : 'outline')} onClick={() => open('deliver')}>Delivered ({dispatched.length})</button>}
                  {canCancel && <button type="button" className={btnCls(mode === 'cancel' ? 'primary' : 'ghost')} onClick={() => open('cancel')}>Cancel STO…</button>}
                  {lines.some(l => l.status === 'dispatched' || l.status === 'cancelled') && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => back('planned')}>Return to STO</button>}
                  {lines.some(l => l.status === 'delivered' || l.status === 'expired') && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => back('dispatched')}>Return to dispatch</button>}
                  {canDelete && <button type="button" className={`${btnCls('ghost')} text-red-600 hover:bg-red-50`} disabled={pending} onClick={remove}>Delete STO</button>}
                  <span className="ml-auto text-xs text-muted">Edit, delete and short quantity: use the buttons on each line.</span>
                </div>)}

              {mode && (
                <div className="mb-3 rounded-md border border-border bg-white p-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="text-xs text-muted">{mode === 'dispatch' ? 'Dispatch date' : mode === 'deliver' ? 'Delivery date' : 'Cancellation date'}<input type="date" className={`${inputCls} mt-1 block`} value={on} max={today()} onChange={e => setOn(e.target.value)} /></label>
                    {mode === 'dispatch' && <label className="text-xs text-muted">Godown<GodownSelect value={from} onChange={setFrom} className="mt-1 block" /></label>}
                    {mode === 'cancel' && <label className="flex-1 text-xs text-muted">Reason (optional)<input className={`${inputCls} mt-1 block w-full`} value={reason} onChange={e => setReason(e.target.value)} placeholder="Why is this STO cancelled?" /></label>}
                    {mode !== 'cancel' && <p className="flex-1 text-xs text-muted">{mode === 'dispatch' ? 'Type the quantity that really went out for each line. A smaller number than required is saved as short. The stock leaves the godown chosen here.' : 'Type the quantity Blinkit really received for each line. A smaller number than dispatched is saved as short on delivery.'}</p>}
                    {mode === 'cancel' && <p className="text-xs text-muted">Cancels every open line of this STO. Dispatched lines put their stock back. Delivered lines stay as they are.</p>}
                    <button type="button" className={btnCls('primary')} disabled={pending || !on || (mode !== 'cancel' && (bad || !target.length))} onClick={apply}>
                      {pending ? 'Saving…' : mode === 'dispatch' ? `Dispatch ${target.length} line${target.length === 1 ? '' : 's'} from ${godownLabel(from)}` : mode === 'deliver' ? `Mark ${target.length} delivered` : 'Cancel the STO'}
                    </button>
                    <button type="button" className={btnCls('ghost')} onClick={() => setMode(null)}>Close</button>
                  </div>
                  {mode !== 'cancel' && shorts > 0 && <div className="mt-2 text-xs text-amber-700">Short in total: <b>{fmt(shorts)}</b> units</div>}
                </div>)}

              {err && <div className="mb-3"><Notice tone="red">{err}</Notice></div>}
              {msg && <div className="mb-3"><Notice tone="green">{msg}</Notice></div>}

              <div className="overflow-auto rounded-md border border-border">
                <table className="w-full border-separate border-spacing-0 text-sm">
                  <thead><tr>{['SKU', 'Item code', 'Required', mode === 'dispatch' ? 'Dispatch now' : 'Dispatched', mode === 'deliver' ? 'Receive now' : 'Received', 'Short', 'Status', 'Dispatched on', 'Godown', 'Delivered on', ''].map((h, i) => <th key={h + i} className={cn(th, i >= 2 && i <= 5 && 'text-right')}>{h}</th>)}</tr></thead>
                  <tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:px-2 [&_td]:py-1.5 [&_tr]:bg-white">
                    {lines.map(l => {
                      const inDispatch = mode === 'dispatch' && l.status === 'planned'; const inDeliver = mode === 'deliver' && l.status === 'dispatched';
                      const lineShort = inDispatch ? Math.max(0, l.required - Number(qty[l.id] || 0)) : inDeliver ? Math.max(0, l.dispatched - Number(qty[l.id] || 0)) : l.shortDispatch + l.shortReceipt;
                      const over = (inDispatch && Number(qty[l.id]) > l.required) || (inDeliver && Number(qty[l.id]) > l.dispatched);
                      const qIn = (max: number) => <input className={cn(inputCls, 'w-20 text-right', over && 'border-red-400')} inputMode="numeric" value={qty[l.id] ?? ''} max={max} aria-label={`${inDispatch ? 'Dispatch' : 'Receive'} quantity for ${l.sku}`} onChange={e => setQty({ ...qty, [l.id]: digits(e.target.value) })} />;
                      return (
                        <tr key={l.id}>
                          <td className="whitespace-nowrap font-medium" title={l.description ?? ''}>{l.sku}</td><td>{l.itemCode ?? ''}</td>
                          <td className="text-right tabular-nums">{fmt(l.required)}</td>
                          <td className="text-right tabular-nums">{inDispatch ? qIn(l.required) : fmt(l.dispatched)}</td>
                          <td className="text-right tabular-nums">{inDeliver ? qIn(l.dispatched) : fmt(l.received)}</td>
                          <td className="text-right tabular-nums">{lineShort ? <span className="text-amber-700" title={inDispatch || inDeliver ? '' : `Short on dispatch ${l.shortDispatch} · on delivery ${l.shortReceipt}`}>{fmt(lineShort)}</span> : '—'}</td>
                          <td className="whitespace-nowrap"><StatusBadge s={l.status} /></td>
                          <td className="whitespace-nowrap">{l.dispatchDate ?? ''}</td><td className="whitespace-nowrap">{l.godown ?? ''}</td><td className="whitespace-nowrap">{l.deliveredDate ?? ''}</td>
                          <td>{canWrite && <LineActions onDone={changed} line={{ id: l.id, ro, sku: l.sku, status: l.status, required: l.required, dispatched: l.dispatched, received: l.received, created: l.created, expected: l.expected, expiry: l.expiry, dispatchDate: l.dispatchDate, deliveredDate: l.deliveredDate, cancelledDate: l.cancelledDate }} />}</td>
                        </tr>);
                    })}
                  </tbody>
                </table>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-slate-50 px-3 py-2 text-xs">
                <b>Took SS (dispatched lines)</b>
                {out.length ? <><span>Boxes <b>{fmt(tot.boxes)}</b></span><span>VM <b>{fmt(tot.vm, 2)}</b></span><span>DM <b>{fmt(tot.dm, 2)}</b></span>{tot.missing > 0 && <Badge tone="amber">{tot.missing} SKU without a carton size</Badge>}</> : <span className="text-muted">nothing dispatched yet</span>}
                <Link href={`/blinkit?tab=summary&sto=${encodeURIComponent(ro)}`} className="ml-auto text-brand hover:underline">Open the full VM / DM sheet →</Link>
              </div>
            </>)}
        </div>
      </div>
    </div>
  );
}
