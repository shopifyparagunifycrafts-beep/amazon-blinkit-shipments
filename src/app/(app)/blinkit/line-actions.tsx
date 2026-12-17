'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, inputCls } from '@/components/ui';
import { today } from '@/lib/cn';
import { blinkitLineAction, editBlinkitLineAction } from './actions';

export interface LineInfo {
  id: string; status: string; required: number; dispatched: number; received: number;
  created?: string | null; expected?: string | null; expiry?: string | null; dispatchDate?: string | null; deliveredDate?: string | null; cancelledDate?: string | null;
}
type Mode = null | 'dispatch' | 'deliver' | 'cancel' | 'edit';
const digits = (s: string) => s.replace(/[^\d]/g, '');

/**
 * Inline workflow buttons for one STO line. Dispatch / deliver / cancel ask for the quantity (where it applies) and the date the thing really happened,
 * and say how many are short as you type. "Edit" opens every date and quantity of the line for correction.
 */
export function LineActions({ line }: { line: LineInfo }) {
  const { id, status, required, dispatched, received } = line;
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(null);
  const [val, setVal] = useState('');
  const [on, setOn] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [ev, setEv] = useState({ qty: '', disp: '', recv: '', created: '', expected: '', expiry: '', dDate: '', vDate: '', cDate: '' });

  const go = (to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null; date?: string | null } = {}) => start(async () => {
    const r = await blinkitLineAction(id, to, o);
    if (r.ok) { setMode(null); setErr(null); router.refresh(); } else setErr(r.error);
  });
  const open = (m: 'dispatch' | 'deliver' | 'cancel') => { setMode(m); setErr(null); setOn(today()); setVal(m === 'dispatch' ? String(required) : m === 'deliver' ? String(dispatched) : ''); };
  const openEdit = () => {
    setMode('edit'); setErr(null);
    setEv({ qty: String(required), disp: String(dispatched), recv: String(received), created: line.created ?? '', expected: line.expected ?? '', expiry: line.expiry ?? '',
      dDate: line.dispatchDate ?? '', vDate: line.deliveredDate ?? '', cDate: line.cancelledDate ?? '' });
  };

  if (mode === 'edit') {
    const hasDispatch = ['dispatched', 'delivered', 'expired'].includes(status);
    const save = () => start(async () => {
      const o: Record<string, string | number | null> = {};
      if (status === 'planned' && ev.qty !== String(required)) o.qty = Number(ev.qty);
      if (hasDispatch && ev.disp !== String(dispatched)) o.qtyDispatched = Number(ev.disp);
      if (status === 'delivered' && ev.recv !== String(received)) o.qtyReceived = Number(ev.recv);
      if (ev.created !== (line.created ?? '')) o.createdDate = ev.created || null;
      if (ev.expected !== (line.expected ?? '')) o.expectedDate = ev.expected || null;
      if (ev.expiry !== (line.expiry ?? '')) o.apptExpiry = ev.expiry || null;
      if (hasDispatch && ev.dDate !== (line.dispatchDate ?? '')) o.dispatchDate = ev.dDate || null;
      if (status === 'delivered' && ev.vDate !== (line.deliveredDate ?? '')) o.deliveredDate = ev.vDate || null;
      if (status === 'cancelled' && ev.cDate !== (line.cancelledDate ?? '')) o.cancelledDate = ev.cDate || null;
      if (!Object.keys(o).length) { setMode(null); return; }
      const r = await editBlinkitLineAction(id, o);
      if (r.ok) { setMode(null); setErr(null); router.refresh(); } else setErr(r.error);
    });
    const nd = Number(ev.disp || 0);
    const shortDispatch = Math.max(0, required - (hasDispatch ? nd : 0));
    const shortReceipt = Math.max(0, nd - Number(ev.recv || 0));
    const field = (label: string, node: React.ReactNode) => <label className="text-xs text-muted">{label}{node}</label>;
    const dateInput = (k: keyof typeof ev, max?: string) => <input type="date" className={`${inputCls} mt-1 block w-full`} value={ev[k]} max={max} onChange={e => setEv({ ...ev, [k]: e.target.value })} />;
    const numInput = (k: keyof typeof ev, disabled = false) => <input className={`${inputCls} mt-1 block w-full text-right`} inputMode="numeric" disabled={disabled} value={ev[k]} onChange={e => setEv({ ...ev, [k]: digits(e.target.value) })} />;
    return (
      <>
        <button type="button" className={btnCls('ghost')} disabled>Editing…</button>
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Edit STO line">
          <div className="max-h-full w-full max-w-lg overflow-y-auto rounded-lg border border-border bg-panel p-4 text-left shadow-xl">
            <div className="mb-1 text-sm font-semibold">Edit STO line</div>
            <p className="mb-3 text-xs text-muted">Dates marked “whole STO” apply to every line of this STO. Change only what is wrong — every change is recorded in the audit log. Short quantities are worked out from the quantities.</p>
            <div className="grid grid-cols-2 gap-3">
              {status === 'planned' && field('Quantity required', numInput('qty'))}
              {hasDispatch && field('Dispatched quantity', numInput('disp'))}
              {status === 'delivered' && field('Received quantity', numInput('recv'))}
              {hasDispatch && <div className="col-span-2 text-xs text-amber-700">Short on dispatch: <b>{shortDispatch}</b>{status === 'delivered' && <> · Short on delivery: <b>{shortReceipt}</b></>}</div>}
              {field('STO date (whole STO)', dateInput('created', today()))}
              {field('Expected date (whole STO)', dateInput('expected'))}
              {field('Appointment expiry (whole STO)', dateInput('expiry'))}
              {hasDispatch && field('Dispatched on', dateInput('dDate', today()))}
              {status === 'delivered' && field('Delivered on', dateInput('vDate', today()))}
              {status === 'cancelled' && field('Cancelled on', dateInput('cDate', today()))}
            </div>
            {hasDispatch && <p className="mt-2 text-xs text-muted">If this line’s stock already left the factory ledger, correcting the dispatched quantity adds the difference back (or takes it out) so stock stays true.</p>}
            {err && <div className="mt-3"><Notice tone="red">{err}</Notice></div>}
            <div className="mt-4 flex justify-end gap-2"><button type="button" className={btnCls('ghost')} onClick={() => setMode(null)}>Cancel</button><button type="button" className={btnCls('primary')} disabled={pending} onClick={save}>{pending ? 'Saving…' : 'Save'}</button></div>
          </div>
        </div>
      </>
    );
  }
  if (mode) {
    const base = mode === 'dispatch' ? required : mode === 'deliver' ? dispatched : 0;
    const short = mode === 'cancel' || val === '' ? null : Math.max(0, base - Number(val));
    const bad = mode !== 'cancel' && (val === '' || Number(val) > base);
    return (
      <span className="flex flex-wrap items-center gap-1">
        <input className={`${inputCls} ${mode === 'cancel' ? 'w-40' : 'w-20 text-right'}`} value={val} autoFocus placeholder={mode === 'cancel' ? 'Reason' : mode === 'dispatch' ? 'Dispatch qty' : 'Received qty'} aria-label={mode === 'cancel' ? 'Cancel reason' : mode === 'dispatch' ? 'Dispatched quantity' : 'Received quantity'}
          onChange={e => setVal(mode === 'cancel' ? e.target.value : digits(e.target.value))} />
        <input type="date" className={inputCls} value={on} max={today()} aria-label={mode === 'dispatch' ? 'Dispatch date' : mode === 'deliver' ? 'Delivery date' : 'Cancellation date'} title={mode === 'dispatch' ? 'Dispatch date' : mode === 'deliver' ? 'Delivery date' : 'Cancellation date'} onChange={e => setOn(e.target.value)} />
        {short != null && <span className={`text-xs ${short ? 'text-amber-700' : 'text-muted'}`} title={mode === 'dispatch' ? 'Required minus dispatched' : 'Dispatched minus received'}>short {short}</span>}
        <button type="button" className={btnCls('primary')} disabled={pending || bad || !on}
          onClick={() => mode === 'dispatch' ? go('dispatched', { qty: Number(val), date: on }) : mode === 'deliver' ? go('delivered', { qty: Number(val), date: on }) : go('cancelled', { reason: val, date: on })}>OK</button>
        <button type="button" className={btnCls('ghost')} onClick={() => setMode(null)}>×</button>
        {err && <span className="max-w-56 whitespace-normal text-xs text-red-600">{err}</span>}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <button type="button" className={btnCls('ghost')} disabled={pending} onClick={openEdit}>Edit</button>
      {(status === 'planned' || status === 'needs_review') && <button type="button" className={btnCls()} disabled={pending} onClick={() => open('dispatch')}>Dispatch</button>}
      {(status === 'dispatched' || status === 'needs_review') && <button type="button" className={btnCls()} disabled={pending} onClick={() => open('deliver')}>Delivered</button>}
      {status === 'dispatched' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => go('expired')} title="Appointment expired before delivery">Expired</button>}
      {['planned', 'dispatched', 'expired', 'needs_review'].includes(status) && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => open('cancel')}>Cancel</button>}
      {status === 'needs_review' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => go('planned')}>Set planned</button>}
      {err && <span className="max-w-56 whitespace-normal text-xs text-red-600">{err}</span>}
    </span>
  );
}
