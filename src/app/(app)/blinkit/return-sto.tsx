'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, inputCls } from '@/components/ui';
import { returnStoAction } from './actions';

/** Send every line of one STO number one step back: "Return to STO" (dispatched → required) or "Return to dispatch" (delivered / expired → dispatched). */
export function ReturnSto() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [ro, setRo] = useState('');
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const go = (to: 'planned' | 'dispatched') => {
    const what = to === 'planned' ? 'back to the STO (required). Dispatched lines are un-dispatched and their stock is put back' : 'back to DISPATCHED (delivered and expired lines)';
    if (!confirm(`Send STO ${ro.trim()} ${what}?\n\nLines that are in another state stay exactly as they are.`)) return;
    start(async () => {
      const r = await returnStoAction(ro, to);
      if (r.ok) { setMsg({ tone: 'green', text: `STO ${r.data.ro}: ${r.data.moved} line(s) returned ${to === 'planned' ? 'to the STO (required)' : 'to dispatched'}${r.data.stockBack ? `, ${r.data.stockBack} units of stock put back` : ''}${r.data.untouched ? `; ${r.data.untouched} other line(s) left as they were` : ''}.` }); setRo(''); router.refresh(); }
      else setMsg({ tone: 'red', text: r.error });
    });
  };
  if (!open) return <div className="mb-3 flex flex-wrap items-center gap-3"><button type="button" className={btnCls()} onClick={() => setOpen(true)}>Return an STO…</button>{msg && <Notice tone={msg.tone}>{msg.text}</Notice>}</div>;
  return (
    <div className="mb-4 rounded-lg border border-border bg-panel p-3">
      <div className="mb-2 flex items-center justify-between"><div className="text-sm font-semibold">Return a whole STO one step back</div><button type="button" className={btnCls('ghost')} onClick={() => setOpen(false)}>Close</button></div>
      {msg && <div className="mb-2"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted">STO number<input className={`${inputCls} mt-1 block w-60`} value={ro} onChange={e => setRo(e.target.value)} aria-label="STO number to return" placeholder="e.g. 48287510112824" /></label>
        <button type="button" className={btnCls('primary')} disabled={pending || !ro.trim()} onClick={() => go('planned')}>Return to STO</button>
        <button type="button" className={btnCls('primary')} disabled={pending || !ro.trim()} onClick={() => go('dispatched')}>Return to dispatch</button>
      </div>
      <p className="mt-2 text-xs text-muted"><b>Return to STO</b>: dispatched lines go back to “required / planned” (dispatched quantity and date cleared, stock put back in the factory), and cancelled lines are un-cancelled back to “required / planned”. <b>Return to dispatch</b>: delivered or appointment-expired lines go back to “dispatched” (received quantity and delivery date cleared). Every move is in the status history and audit log.</p>
    </div>
  );
}
