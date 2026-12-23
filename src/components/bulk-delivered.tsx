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
  const [planned, setPlanned] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const what = channel === 'blinkit' ? 'STOs' : 'shipments';

  const check = () => start(async () => {
    setMsg(null); setPlanned(false);
    const r = await previewDeliveredAction(channel, date);
    if (r.ok) setPv(r.data); else { setPv(null); setMsg({ ok: false, text: r.error }); }
  });
  const total = pv ? pv.lines + (planned ? pv.stillPlanned : 0) : 0;
  const apply = () => start(async () => {
    if (!pv) return;
    const undo = channel === 'amazon' ? ' Amazon lines cannot be moved back afterwards.' : '';
    const units = pv.units + (planned ? pv.plannedUnits : 0);
    if (!confirm(`Mark ${total} lines (${units} units) as delivered?${planned ? ` ${pv.stillPlanned} of them are still Planned.` : ''}${undo}`)) return;
    const r = await markDeliveredAction(channel, date, total, planned);
    setPv(null);
    if (r.ok) { setMsg({ ok: true, text: `${fmt(r.data.lines)} lines marked delivered.` }); router.refresh(); } else setMsg({ ok: false, text: r.error });
  });

  return (
    <details className="mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Mark old {what} delivered</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5">Dispatched before <input type="date" className={inputCls} value={date} onChange={e => { setDate(e.target.value); setPv(null); setMsg(null); }} /></label>
        <button type="button" className={btnCls('primary')} disabled={pending || !date} onClick={check}>Check</button>
        {pv && total > 0 && <button type="button" className={btnCls('danger')} disabled={pending} onClick={apply}>Mark {fmt(total)} lines delivered</button>}
      </div>
      {pv && (
        <p className="mt-2">
          {pv.lines ? <><b>{fmt(pv.lines)}</b> dispatched lines · <b>{fmt(pv.units)}</b> units · <b>{fmt(pv.shipments)}</b> {what} · dispatched {pv.from} to {pv.to}.</> : 'No dispatched lines before that date.'}
          {pv.noDate > 0 && <span className="text-muted"> {fmt(pv.noDate)} open lines have no date at all and are left as they are.</span>}
        </p>
      )}
      {pv && pv.stillPlanned > 0 && (
        <label className="mt-2 flex items-start gap-2"><input type="checkbox" className="mt-1" checked={planned} onChange={e => setPlanned(e.target.checked)} />
          <span>Also mark <b>{fmt(pv.stillPlanned)}</b> older lines that are still <b>Planned</b> ({fmt(pv.plannedUnits)} units). Tick only if they were really sent. Factory stock is not reduced for them.</span></label>
      )}
      {msg && <p className={`mt-2 ${msg.ok ? 'text-green-700' : 'text-red-600'}`}>{msg.text}</p>}
      <p className="mt-1 text-xs text-muted">The date itself is not included. The dispatch date (else the STO / appointment date) is recorded as the delivery date, with the full quantity received. Factory stock does not change.</p>
    </details>
  );
}
