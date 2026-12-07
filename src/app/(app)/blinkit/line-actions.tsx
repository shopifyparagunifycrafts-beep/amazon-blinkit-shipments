'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { btnCls, inputCls } from '@/components/ui';
import { blinkitLineAction, editBlinkitLineAction } from './actions';

/** Inline workflow buttons for one STO line. Dispatch / deliver ask for the quantity so short shipments can be recorded. */
export function LineActions({ id, status, required, dispatched, expected }: { id: string; status: string; required: number; dispatched: number; expected?: string | null }) {
  const router = useRouter();
  const [mode, setMode] = useState<null | 'dispatch' | 'deliver' | 'cancel' | 'edit'>(null);
  const [exp, setExp] = useState('');
  const [val, setVal] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const go = (to: 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired', o: { qty?: number | null; reason?: string | null } = {}) => start(async () => {
    const r = await blinkitLineAction(id, to, o);
    if (r.ok) { setMode(null); setErr(null); router.refresh(); } else setErr(r.error);
  });
  const open = (m: 'dispatch' | 'deliver' | 'cancel') => { setMode(m); setErr(null); setVal(m === 'dispatch' ? String(required) : m === 'deliver' ? String(dispatched) : ''); };

  if (mode === 'edit') {
    const save = () => start(async () => {
      const o: { qty?: number | null; expectedDate?: string | null } = {};
      if (status === 'planned' && val !== String(required)) o.qty = Number(val);
      if (exp !== (expected ?? '')) o.expectedDate = exp || null;
      if (!Object.keys(o).length) { setMode(null); return; }
      const r = await editBlinkitLineAction(id, o);
      if (r.ok) { setMode(null); setErr(null); router.refresh(); } else setErr(r.error);
    });
    return (
      <span className="flex flex-wrap items-center gap-1">
        {status === 'planned' && <input className={`${inputCls} w-20 text-right`} value={val} autoFocus aria-label="Required quantity" title="Required quantity" onChange={e => setVal(e.target.value.replace(/[^\d]/g, ''))} />}
        <input type="date" className={inputCls} value={exp} aria-label="Expected date (whole STO)" title="Expected date (applies to the whole STO)" onChange={e => setExp(e.target.value)} />
        <button type="button" className={btnCls('primary')} disabled={pending || (status === 'planned' && val === '')} onClick={save}>Save</button>
        <button type="button" className={btnCls('ghost')} onClick={() => setMode(null)}>×</button>
        {err && <span className="max-w-56 whitespace-normal text-xs text-red-600">{err}</span>}
      </span>
    );
  }
  if (mode) {
    return (
      <span className="flex items-center gap-1">
        <input className={`${inputCls} ${mode === 'cancel' ? 'w-40' : 'w-20 text-right'}`} value={val} autoFocus placeholder={mode === 'cancel' ? 'Reason' : 'Qty'} aria-label={mode === 'cancel' ? 'Cancel reason' : 'Quantity'}
          onChange={e => setVal(mode === 'cancel' ? e.target.value : e.target.value.replace(/[^\d]/g, ''))} />
        <button type="button" className={btnCls('primary')} disabled={pending || (mode !== 'cancel' && val === '')} onClick={() => mode === 'dispatch' ? go('dispatched', { qty: Number(val) }) : mode === 'deliver' ? go('delivered', { qty: Number(val) }) : go('cancelled', { reason: val })}>OK</button>
        <button type="button" className={btnCls('ghost')} onClick={() => setMode(null)}>×</button>
        {err && <span className="max-w-56 whitespace-normal text-xs text-red-600">{err}</span>}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => { setMode('edit'); setErr(null); setVal(String(required)); setExp(expected ? String(expected).slice(0, 10) : ''); }}>Edit</button>
      {(status === 'planned' || status === 'needs_review') && <button type="button" className={btnCls()} disabled={pending} onClick={() => open('dispatch')}>Dispatch</button>}
      {(status === 'dispatched' || status === 'needs_review') && <button type="button" className={btnCls()} disabled={pending} onClick={() => open('deliver')}>Delivered</button>}
      {status === 'dispatched' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => go('expired')} title="Appointment expired before delivery">Expired</button>}
      {['planned', 'dispatched', 'expired', 'needs_review'].includes(status) && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => open('cancel')}>Cancel</button>}
      {status === 'needs_review' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => go('planned')}>Set planned</button>}
      {err && <span className="max-w-56 whitespace-normal text-xs text-red-600">{err}</span>}
    </span>
  );
}
