'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { markDeliveredAction, previewDeliveredAction } from '@/app/(app)/delivered-actions';
import type { DeliveredChannel, DeliveredPreview } from '@/lib/services/bulk-delivered';

/** Mark every dispatched line sent before a chosen date as delivered: pick date → check the count → confirm. */
export function BulkDelivered({ channel }: { channel: DeliveredChannel }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [date, setDate] = useState('');
  const [pv, setPv] = useState<DeliveredPreview | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const what = channel === 'blinkit' ? 'STOs' : 'shipments';

  const check = () => start(async () => {
    setMsg(null);
    const r = await previewDeliveredAction(channel, date);
    if (r.ok) setPv(r.data); else { setPv(null); setMsg({ ok: false, text: r.error }); }
  });
  const apply = () => start(async () => {
    if (!pv) return;
    const undo = channel === 'amazon' ? ' Amazon lines cannot be moved back afterwards.' : '';
    if (!confirm(`Mark ${pv.lines} dispatched lines (${pv.units} units, ${pv.shipments} ${what}) as delivered?${undo}`)) return;
    const r = await markDeliveredAction(channel, date, pv.lines);
    setPv(null);
    if (r.ok) { setMsg({ ok: true, text: `${fmt(r.data.lines)} lines marked delivered.` }); router.refresh(); } else setMsg({ ok: false, text: r.error });
  });

  return (
    <details className="mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Mark old {what} delivered</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5">Dispatched before <input type="date" className={inputCls} value={date} onChange={e => { setDate(e.target.value); setPv(null); setMsg(null); }} /></label>
        <button type="button" className={btnCls('primary')} disabled={pending || !date} onClick={check}>Check</button>
        {pv && pv.lines > 0 && <button type="button" className={btnCls('danger')} disabled={pending} onClick={apply}>Mark {fmt(pv.lines)} lines delivered</button>}
      </div>
      {pv && (
        <p className="mt-2">
          {pv.lines ? <><b>{fmt(pv.lines)}</b> dispatched lines · <b>{fmt(pv.units)}</b> units · <b>{fmt(pv.shipments)}</b> {what} · dispatched {pv.from} to {pv.to}.</> : 'No dispatched lines before that date.'}
          {pv.stillPlanned > 0 && <span className="text-muted"> {fmt(pv.stillPlanned)} older lines were never dispatched and will not be touched.</span>}
        </p>
      )}
      {msg && <p className={`mt-2 ${msg.ok ? 'text-green-700' : 'text-red-600'}`}>{msg.text}</p>}
      <p className="mt-1 text-xs text-muted">The date itself is not included. The dispatch date is recorded as the delivery date, with the full quantity received. Factory stock does not change.</p>
    </details>
  );
}
