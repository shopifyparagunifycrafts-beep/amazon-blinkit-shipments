'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, inputCls } from '@/components/ui';
import { today } from '@/lib/cn';
import { addStoLineAction, blinkitLineAction, deleteStoLineAction, editBlinkitLineAction, listSkusAction, returnLineAction } from './actions';

export interface LineInfo {
  id: string; ro: string; sku: string; status: string; required: number; dispatched: number; received: number;
  created?: string | null; expected?: string | null; expiry?: string | null; dispatchDate?: string | null; deliveredDate?: string | null; cancelledDate?: string | null;
}
type Mode = null | 'dispatch' | 'deliver' | 'cancel' | 'edit' | 'add';
const digits = (s: string) => s.replace(/[^\d]/g, '');

/**
 * Inline workflow buttons for one STO line. Dispatch / deliver / cancel ask for the quantity (where it applies) and the date the thing really happened,
 * and say how many are short as you type. "Edit" opens every date and quantity of the line for correction.
 */
export function LineActions({ line, onDone }: { line: LineInfo; onDone?: () => void }) {
  const { id, status, required, dispatched, received } = line;
  const router = useRouter();
  const done = () => { router.refresh(); onDone?.(); };
  const [mode, setMode] = useState<Mode>(null);
  const [val, setVal] = useState('');
  const [on, setOn] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [ev, setEv] = useState({ qty: '', disp: '', recv: '', created: '', expected: '', expiry: '', dDate: '', vDate: '', cDate: '' });
  const [addSku, setAddSku] = useState(''); const [addQty, setAddQty] = useState(''); const [skus, setSkus] = useState<string[]>([]);
  const deletable = ['planned', 'needs_review'].includes(status) && dispatched === 0;

  const openAdd = () => { setMode('add'); setErr(null); setAddSku(''); setAddQty(''); if (!skus.length) listSkusAction().then(r => { if (r.ok) setSkus(r.data); }); };
  const addLine = () => start(async () => {
    const r = await addStoLineAction(line.ro, addSku, Number(addQty));
    if (r.ok) { setMode(null); setErr(null); done(); } else setErr(r.error);
  });
  const back = (to: 'planned' | 'dispatched') => {
    const msg = to === 'planned'
      ? `Return ${line.sku} (STO ${line.ro}) to the STO as REQUIRED?\n\nIts dispatched quantity (${dispatched}) and dispatch date are cleared, and the stock that left the factory for it is put back.`
      : `Return ${line.sku} (STO ${line.ro}) to DISPATCHED?\n\nIts ${status === 'delivered' ? 'received quantity and delivery date are' : 'expired status is'} cleared. Stock is not touched.`;
    if (!confirm(msg)) return;
    start(async () => { const r = await returnLineAction(id, to); if (r.ok) { setErr(null); done(); } else setErr(r.error); });
  };
  const del = () => {
    if (!confirm(`Delete ${line.sku} (${required} units) from STO ${line.ro}?\n\nThis removes the line completely. It is kept in the audit log. If it is the last line, the whole STO is deleted.`)) return;
    start(async () => { const r = await deleteStoLineAction(id); if (r.ok) { setErr(null); done(); } else setErr(r.error); });
  };

  const go = (to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null; date?: string | null } = {}) => start(async () => {
    const r = await blinkitLineAction(id, to, o);
    if (r.ok) { setMode(null); setErr(null); done(); } else setErr(r.error);
  });
  const open = (m: 'dispatch' | 'deliver' | 'cancel') => { setMode(m); setErr(null); setOn(today()); setVal(m === 'dispatch' ? String(required) : m === 'deliver' ? String(dispatched) : ''); };
  const openEdit = () => {
    setMode('edit'); setErr(null);
    setEv({ qty: String(required), disp: String(dispatched), recv: String(received), created: line.created ?? '', expected: line.expected ?? '', expiry: line.expiry ?? '',
      dDate: line.dispatchDate ?? '', vDate: line.deliveredDate ?? '', cDate: line.cancelledDate ?? '' });
  };

  if (mode === 'add') {
    return (
      <>
        <button type="button" className={btnCls('ghost')} disabled>Adding…</button>
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Add SKU to STO">
          <div className="w-full max-w-md rounded-lg border border-border bg-panel p-4 text-left shadow-xl">
            <div className="mb-1 text-sm font-semibold">Add a SKU to STO {line.ro}</div>
            <p className="mb-3 text-xs text-muted">The SKU is added as a <b>required / planned</b> line. Dispatch it afterwards like any other line. A SKU can be on an STO only once.</p>
            <datalist id="add-line-skus">{skus.map(s => <option key={s} value={s} />)}</datalist>
            <div className="flex items-end gap-2">
              <label className="flex-1 text-xs text-muted">SKU (or UPC)<input className={`${inputCls} mt-1 block w-full uppercase`} list="add-line-skus" value={addSku} autoFocus onChange={e => setAddSku(e.target.value)} aria-label="SKU to add to the STO" onKeyDown={e => { if (e.key === 'Enter' && addSku.trim() && addQty) addLine(); }} /></label>
              <label className="text-xs text-muted">Qty<input className={`${inputCls} mt-1 block w-24 text-right`} inputMode="numeric" value={addQty} onChange={e => setAddQty(digits(e.target.value))} aria-label="Quantity to add to the STO" onKeyDown={e => { if (e.key === 'Enter' && addSku.trim() && addQty) addLine(); }} /></label>
            </div>
            {err && <div className="mt-3"><Notice tone="red">{err}</Notice></div>}
            <div className="mt-4 flex justify-end gap-2"><button type="button" className={btnCls('ghost')} onClick={() => setMode(null)}>Cancel</button><button type="button" className={btnCls('primary')} disabled={pending || !addSku.trim() || !addQty} onClick={addLine}>{pending ? 'Adding…' : 'Add to STO'}</button></div>
          </div>
        </div>
      </>
    );
  }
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
      if (r.ok) { setMode(null); setErr(null); done(); } else setErr(r.error);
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
      <button type="button" className={btnCls('ghost')} disabled={pending} onClick={openAdd} title={`Add another SKU to STO ${line.ro}`}>+ SKU</button>
      {(status === 'planned' || status === 'needs_review') && <button type="button" className={btnCls()} disabled={pending} onClick={() => open('dispatch')}>Dispatch</button>}
      {(status === 'dispatched' || status === 'needs_review') && <button type="button" className={btnCls()} disabled={pending} onClick={() => open('deliver')}>Delivered</button>}
      {status === 'dispatched' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => go('expired')} title="Appointment expired before delivery">Expired</button>}
      {['planned', 'dispatched', 'expired', 'needs_review'].includes(status) && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => open('cancel')}>Cancel</button>}
      {status === 'needs_review' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => go('planned')}>Set planned</button>}
      {status === 'dispatched' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => back('planned')} title="Undo the dispatch: back to required / planned, stock put back">Return to STO</button>}
      {(status === 'delivered' || status === 'expired') && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => back('dispatched')} title="Undo: back to dispatched">Return to dispatch</button>}
      {deletable && <button type="button" className={`${btnCls('ghost')} text-red-600 hover:bg-red-50`} disabled={pending} onClick={del} title="Delete this line (only possible before it is dispatched)">Delete</button>}
      {err && <span className="max-w-56 whitespace-normal text-xs text-red-600">{err}</span>}
    </span>
  );
}
