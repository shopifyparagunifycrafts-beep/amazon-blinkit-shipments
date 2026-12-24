'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DataTable, type Col } from '@/components/data-table';
import { Badge, Notice, StatusBadge, btnCls, inputCls } from '@/components/ui';
import { today } from '@/lib/cn';
import { GodownSelect } from '@/components/godown-select';
import { godownLabel, type Godown } from '@/lib/godowns';
import type { AmazonLineRow } from '@/lib/services/amazon';
import { bulkLineStatusAction, editShipmentLineAction, lineStatusAction } from './actions';

export function LinesTable({ rows, canWrite, initialStatus, initialQuery }: { rows: AmazonLineRow[]; canWrite: boolean; initialStatus?: string; initialQuery?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [edit, setEdit] = useState<AmazonLineRow | null>(null);
  const [ev, setEv] = useState({ ref: '', qty: '', appt: '', time: '', disp: '', deliv: '' });
  const [editErr, setEditErr] = useState<string | null>(null);
  const openEdit = (r: AmazonLineRow) => { setEdit(r); setEditErr(null); setEv({ ref: r.ref, qty: String(r.qty), appt: r.apptDate ?? '', time: r.apptTime ?? '', disp: r.dispatchDate ?? '', deliv: r.deliveredDate ?? '' }); };
  const saveEdit = () => start(async () => {
    if (!edit) return;
    const e: { qty?: number; apptDate?: string | null; apptTime?: string | null; dispatchDate?: string | null; deliveredDate?: string | null; shipmentRef?: string } = {};
    if (ev.ref.trim() !== edit.ref) e.shipmentRef = ev.ref;
    if (ev.qty !== String(edit.qty)) e.qty = Number(ev.qty);
    if (ev.appt !== (edit.apptDate ?? '')) e.apptDate = ev.appt || null;
    if (ev.time !== (edit.apptTime ?? '')) e.apptTime = ev.time || null;
    if (ev.disp !== (edit.dispatchDate ?? '')) e.dispatchDate = ev.disp || null;
    if (ev.deliv !== (edit.deliveredDate ?? '')) e.deliveredDate = ev.deliv || null;
    if (!Object.keys(e).length) { setEdit(null); return; }
    const r = await editShipmentLineAction(edit.id, e);
    if (r.ok) { setEdit(null); setMsg({ tone: 'green', text: `${e.shipmentRef !== undefined ? `${edit.ref} renamed to ${ev.ref.trim()}` : `${edit.ref} · ${edit.sku} updated`}.` }); router.refresh(); } else setEditErr(r.error);
  });
  const [on, setOn] = useState(() => today());
  const [from, setFrom] = useState<Godown>('A16');
  const act = (id: string, to: 'dispatched' | 'delivered' | 'cancelled' | 'planned') => start(async () => {
    const r = await lineStatusAction(id, to, on, from); if (r.ok) { setMsg(null); router.refresh(); } else setMsg({ tone: 'red', text: r.error });
  });
  const bulk = (to: 'dispatched' | 'delivered' | 'cancelled') => {
    if (!confirm(`Mark ${sel.length} selected lines as ${to}?${to === 'dispatched' ? ` They leave from godown ${godownLabel(from)}.` : ''}`)) return;
    start(async () => { const r = await bulkLineStatusAction(sel, to, on, from); if (r.ok) { setMsg({ tone: r.data.failed ? 'amber' : 'green', text: `${r.data.ok} updated${r.data.failed ? `, ${r.data.failed} not allowed (${r.data.firstError})` : ''}` }); router.refresh(); } else setMsg({ tone: 'red', text: r.error }); });
  };
  const cols: Col<AmazonLineRow>[] = [
    { key: 'ref', label: 'Shipment', render: r => <span className="font-medium">{r.ref}</span> },
    { key: 'apptDate', label: 'Appointment date' }, { key: 'apptTime', label: 'Time' },
    { key: 'sku', label: 'SKU', render: r => <span>{r.sku}{r.restricted && <span className="ml-1"><Badge tone="red">restricted</Badge></span>}</span> },
    { key: 'qty', label: 'Qty', num: true, total: true }, { key: 'boxes', label: 'Boxes', num: true, total: true },
    { key: 'status', label: 'Status', filter: true, render: r => <span title={r.note ?? ''}><StatusBadge s={r.status} />{r.note && <span className="ml-1 text-xs text-violet-600">⚑</span>}</span> },
    { key: 'dispatchDate', label: 'Dispatched' }, { key: 'godown', label: 'Godown', filter: true }, { key: 'deliveredDate', label: 'Delivered' },
    { key: 'act', label: '', sortable: false, render: r => canWrite ? (
      <span className="flex gap-1">
        <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => openEdit(r)}>Edit</button>
        {r.status === 'planned' && <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'dispatched')} title={`Dispatch from ${godownLabel(from)} (change it above the table)`}>Dispatch · {godownLabel(from)}</button>}
        {r.status === 'dispatched' && <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'delivered')}>Delivered</button>}
        {(r.status === 'planned' || r.status === 'dispatched') && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => act(r.id, 'cancelled')}>Cancel</button>}
        {r.status === 'needs_review' && <>
          <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'planned')}>Planned</button>
          <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'dispatched')}>Dispatched</button>
          <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => act(r.id, 'cancelled')}>Cancelled</button></>}
      </span>) : null },
  ];
  return (
    <>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <DataTable rows={rows} cols={cols} rowKey={r => r.id} selectable={canWrite} onSelectionChange={setSel} csvName="amazon-shipments" viewScope="amazon-shipments" searchPlaceholder="Search shipment ID or SKU…" initialQuery={initialQuery}
        initialFilters={initialStatus ? { status: initialStatus } : undefined} pageSize={100}
        toolbar={canWrite ? (
          <span className="flex items-center gap-1.5">
            <input type="date" className={inputCls} value={on} max={today()} onChange={e => setOn(e.target.value)} aria-label="Action date" title="Date recorded for dispatch / delivery" />
            <GodownSelect value={from} onChange={setFrom} />
            <button type="button" className={btnCls()} disabled={pending || !sel.length} onClick={() => bulk('dispatched')}>Dispatch</button>
            <button type="button" className={btnCls()} disabled={pending || !sel.length} onClick={() => bulk('delivered')}>Delivered</button>
            <button type="button" className={btnCls('ghost')} disabled={pending || !sel.length} onClick={() => bulk('cancelled')}>Cancel</button>
          </span>) : null} />
      {edit && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label={`Edit ${edit.sku}`}>
          <div className="w-full max-w-md rounded-lg border border-border bg-panel p-4 shadow-xl">
            <div className="mb-1 text-sm font-semibold">Edit {edit.sku} · {edit.ref}</div>
            <p className="mb-3 text-xs text-muted">Quantity can change only while the line is still planned. The shipment ID and appointment date apply to the whole shipment. Every change is recorded in the audit log.</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="col-span-2 text-xs text-muted">Shipment ID (whole shipment)<input className={`${inputCls} mt-1 block w-full`} value={ev.ref} onChange={e => setEv({ ...ev, ref: e.target.value })} /></label>
              <label className="text-xs text-muted">Quantity<input className={`${inputCls} mt-1 block w-full text-right`} inputMode="numeric" disabled={edit.status !== 'planned'} value={ev.qty} onChange={e => setEv({ ...ev, qty: e.target.value.replace(/[^\d]/g, '') })} /></label>
              <label className="text-xs text-muted">Appointment date (whole shipment)<input type="date" className={`${inputCls} mt-1 block w-full`} value={ev.appt} onChange={e => setEv({ ...ev, appt: e.target.value })} /></label>
              <label className="text-xs text-muted">Appointment time (whole shipment)<input type="time" className={`${inputCls} mt-1 block w-full`} value={ev.time} onChange={e => setEv({ ...ev, time: e.target.value })} /></label>
              {['dispatched', 'delivered'].includes(edit.status) && <label className="text-xs text-muted">Dispatched on<input type="date" className={`${inputCls} mt-1 block w-full`} value={ev.disp} onChange={e => setEv({ ...ev, disp: e.target.value })} /></label>}
              {edit.status === 'delivered' && <label className="text-xs text-muted">Delivered on<input type="date" className={`${inputCls} mt-1 block w-full`} value={ev.deliv} onChange={e => setEv({ ...ev, deliv: e.target.value })} /></label>}
            </div>
            {editErr && <div className="mt-3"><Notice tone="red">{editErr}</Notice></div>}
            <div className="mt-4 flex justify-end gap-2"><button type="button" className={btnCls('ghost')} onClick={() => setEdit(null)}>Cancel</button><button type="button" className={btnCls('primary')} disabled={pending || !ev.qty} onClick={saveEdit}>{pending ? 'Saving…' : 'Save'}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
