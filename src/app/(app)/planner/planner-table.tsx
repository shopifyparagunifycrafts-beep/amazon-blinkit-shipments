'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DataTable, type Col } from '@/components/data-table';
import { Badge, Notice, btnCls, inputCls } from '@/components/ui';
import Link from 'next/link';
import { fmt } from '@/lib/cn';
import type { Channel, PlannerRow } from '@/lib/services/planner';
import { createShipmentAction } from '../amazon/actions';
import { manualAdjustAction } from './actions';

const TONE: Record<string, 'red' | 'amber' | 'green' | 'blue' | 'gray' | 'violet'> = { 'Out of stock': 'red', 'Send now': 'red', Send: 'amber', OK: 'green', Excess: 'blue', 'No sales': 'gray', Restricted: 'violet' };
const TREND: Record<string, string> = { Rising: '▲ Rising', Falling: '▼ Falling', Steady: '● Steady', 'No sales': '—' };

export function PlannerTable({ rows, canWrite, query, channel }: { rows: PlannerRow[]; canWrite: boolean; query: string; channel: Channel }) {
  const bl = channel === 'blinkit';
  const router = useRouter();
  const [pending, start] = useTransition();
  const [plan, setPlan] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);
  const [ref, setRef] = useState(''); const [appt, setAppt] = useState(''); const [apptTime, setApptTime] = useState('');
  const [edit, setEdit] = useState<PlannerRow | null>(null);
  const [ev, setEv] = useState({ s7: '', s15: '', s30: '', stock: '' });
  const qtyOf = (r: PlannerRow) => (plan[r.id] !== undefined && plan[r.id] !== '' ? Number(plan[r.id]) : r.suggested);
  const byId = new Map(rows.map(r => [r.id, r]));
  const days = (n: number | null) => (n === null ? '—' : n > 999 ? '999+' : fmt(n, 1));

  const cols: Col<PlannerRow>[] = [
    { key: 'sku', label: 'SKU', render: r => <span className="font-medium" title={r.name ?? ''}>{r.sku}</span> },
    { key: 'status', label: 'Status', filter: true, render: r => <Badge tone={TONE[r.status]}>{r.status}</Badge> },
    { key: 'stock', label: 'Stock now', num: true, total: true },
    { key: 'transit', label: 'In transit', num: true, total: true, render: r => <span title={r.ships}>{fmt(r.transit)}</span> },
    { key: 'planned', label: bl ? 'Requested, not sent' : 'Shipment created', num: true, total: true, render: r => <span title={r.ships}>{fmt(r.planned)}</span> },
    { key: 'pipeline', label: bl ? 'Total incl. STOs' : 'Total incl. shipments', num: true, total: true, render: r => <b>{fmt(r.pipeline)}</b> },
    { key: 's7', label: 'Sold 7d', num: true, total: true }, { key: 's15', label: 'Sold 15d', num: true, total: true }, { key: 's30', label: 'Sold 30d', num: true, total: true },
    { key: 'daily', label: 'Per day', num: true, value: r => Math.round(r.daily * 100) / 100, render: r => <span title={`7d: ${fmt(r.d7, 2)}/day · 15d: ${fmt(r.d15, 2)}/day · 30d: ${fmt(r.d30, 2)}/day`}>{fmt(r.daily, 2)}</span> },
    { key: 'trend', label: 'Trend', filter: true, render: r => <span className={r.trend === 'Rising' ? 'text-green-700' : r.trend === 'Falling' ? 'text-red-700' : 'text-muted'}>{TREND[r.trend]}</span> },
    { key: 'coverNow', label: 'Lasts (days)', num: true, value: r => r.coverNow ?? 99999, render: r => days(r.coverNow) },
    { key: 'coverPipe', label: bl ? 'Lasts incl. STOs' : 'Lasts incl. shipments', num: true, value: r => r.coverPipe ?? 99999, render: r => days(r.coverPipe) },
    { key: 'suggested', label: 'Suggested qty', num: true, total: true, render: r => <b>{fmt(r.suggested)}</b> },
    { key: 'boxes', label: 'Boxes', num: true, total: true }, { key: 'boxQty', label: 'Box size', num: true },
    ...(bl ? [] : [{ key: 'plan', label: 'Plan qty', total: true, sortable: false, value: r => qtyOf(r), render: r => r.restricted ? <Badge tone="violet">Restricted</Badge> : canWrite
      ? <input className={`${inputCls} w-24 text-right`} inputMode="numeric" value={plan[r.id] ?? ''} placeholder={String(r.suggested)} onChange={e => setPlan(p => ({ ...p, [r.id]: e.target.value.replace(/[^\d]/g, '') }))} aria-label={`Plan qty ${r.sku}`} />
      : <span className="num">{fmt(qtyOf(r))}</span> } as Col<PlannerRow>]),
    { key: 'act', label: '', sortable: false, render: r => canWrite ? <button type="button" className={btnCls('ghost')} onClick={() => { setEdit(r); setEv({ s7: String(r.s7), s15: String(r.s15), s30: String(r.s30), stock: String(r.stock) }); }}>Edit</button> : null },
  ];

  const create = () => start(async () => {
    const chosen = sel.map(i => byId.get(i)!).filter(Boolean);
    const skipped = chosen.filter(r => r.restricted).map(r => r.sku);
    const items = chosen.filter(r => !r.restricted && qtyOf(r) > 0).map(r => ({ productId: r.id, qty: qtyOf(r) }));
    const res = await createShipmentAction({ ref, appointmentDate: appt || null, appointmentTime: apptTime || null, items });
    if (res.ok) { setMsg({ tone: skipped.length ? 'amber' : 'green', text: `Shipment ${ref} created with ${res.data.lines} SKUs${skipped.length ? `. Restricted SKUs left out: ${skipped.join(', ')}` : ''}.` }); setSel([]); setPlan({}); setRef(''); setApptTime(''); router.refresh(); }
    else setMsg({ tone: 'red', text: res.error });
  });
  const saveEdit = () => start(async () => {
    if (!edit) return;
    const diff: Record<string, string> = {};
    if (ev.s7 !== String(edit.s7)) diff.s7 = ev.s7; if (ev.s15 !== String(edit.s15)) diff.s15 = ev.s15; if (ev.s30 !== String(edit.s30)) diff.s30 = ev.s30; if (ev.stock !== String(edit.stock)) diff.stock = ev.stock;
    if (!Object.keys(diff).length) { setEdit(null); return; }
    const res = await manualAdjustAction(edit.id, diff, channel);
    if (res.ok) { setMsg({ tone: 'green', text: `${edit.sku} updated. The change is recorded in the audit log.` }); setEdit(null); router.refresh(); } else setMsg({ tone: 'red', text: res.error });
  });

  return (
    <>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <DataTable rows={rows} cols={cols} rowKey={r => r.id} selectable={canWrite && !bl} onSelectionChange={setSel} csvName={bl ? 'blinkit-planner' : 'shipment-planner'} viewScope="planner" searchPlaceholder={bl ? 'Search SKU, UPC…' : 'Search SKU, ASIN…'} initialQuery={query}
        initialSort={{ key: 'suggested', dir: 'desc' }} pageSize={50}
        toolbar={bl ? (<Link className={btnCls()} href="/blinkit">Go to Blinkit Management to dispatch →</Link>) : canWrite ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <input className={`${inputCls} w-36`} placeholder="New shipment ID" value={ref} onChange={e => setRef(e.target.value)} aria-label="Shipment ID" />
            <input type="date" className={inputCls} value={appt} onChange={e => setAppt(e.target.value)} aria-label="Appointment date" title="Appointment date (optional)" />
            <input type="time" className={inputCls} value={apptTime} onChange={e => setApptTime(e.target.value)} aria-label="Appointment time" title="Appointment time (optional)" />
            <button type="button" className={btnCls('primary')} disabled={pending || !sel.length || !ref.trim()} onClick={create}>Create shipment ({sel.length})</button>
          </span>) : null} />
      {bl
        ? <p className="mt-2 text-xs text-muted">“Lasts” = stock at Blinkit ÷ per-day sales. Suggested qty = per-day sales × cover days − Blinkit stock − on the way (dispatched, not delivered) − already requested in open STOs, rounded to whole boxes. Dispatch against the STOs in Blinkit Management.</p>
        : <p className="mt-2 text-xs text-muted">“Lasts” = stock ÷ per-day sales. Suggested qty = per-day sales × cover days − stock − in transit − shipments already created, rounded to whole boxes. Tick SKUs, adjust “Plan qty” if you want a different number, then create the shipment. Restricted SKUs can’t be shipped.</p>}

      {edit && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label={`Edit ${edit.sku}`}>
          <div className="w-full max-w-md rounded-lg border border-border bg-panel p-4 shadow-xl">
            <div className="mb-1 text-sm font-semibold">Edit {edit.sku}</div>
            <p className="mb-3 text-xs text-muted">Correct the numbers by hand. Leave a box as it is to keep the current value. Every change is saved to the audit log.</p>
            <div className="grid grid-cols-2 gap-3">
              {([['s7', 'Sold in 7 days'], ['s15', 'Sold in 15 days'], ['s30', 'Sold in 30 days'], ['stock', bl ? 'Stock at Blinkit now' : 'Stock now']] as const).map(([k, label]) => (
                <label key={k} className="text-xs text-muted">{label}<input className={`${inputCls} mt-1 block w-full text-right`} inputMode="decimal" value={ev[k]} onChange={e => setEv({ ...ev, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></label>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className={btnCls('ghost')} onClick={() => setEdit(null)}>Cancel</button>
              <button type="button" className={btnCls('primary')} disabled={pending} onClick={saveEdit}>{pending ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
