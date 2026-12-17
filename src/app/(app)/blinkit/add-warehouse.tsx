'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, inputCls } from '@/components/ui';
import { addWarehousesAction } from './actions';

/** Add Blinkit warehouses by name, one per line. Names that already exist are left untouched. */
export function AddWarehouse({ existing, compact = false, onAdded }: { existing: string[]; /** sits inside another row/form: no outer margin, the open panel takes the full row */ compact?: boolean; /** called with the names that were really added */ onAdded?: (added: string[]) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);
  const names = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const add = () => start(async () => {
    const r = await addWarehousesAction(names);
    if (!r.ok) { setMsg({ tone: 'red', text: r.error }); return; }
    const { added, existing: had } = r.data;
    setMsg({ tone: added.length ? 'green' : 'amber', text: `${added.length ? `Added: ${added.join(', ')}. ` : ''}${had.length ? `Already there (not changed): ${had.join(', ')}.` : ''}` });
    setText(''); router.refresh();
    if (added.length) onAdded?.(added);
  });
  if (!open) return <div className={`${compact ? '' : 'mb-3 '}flex items-center gap-3`}><button type="button" className={btnCls()} onClick={() => setOpen(true)}>+ Add warehouse</button>{msg && <Notice tone={msg.tone}>{msg.text}</Notice>}</div>;
  return (
    <div className={`${compact ? 'basis-full ' : 'mb-3 '}rounded-lg border border-border bg-panel p-3`}>
      <div className="mb-2 flex items-center justify-between"><div className="text-sm font-semibold">Add Blinkit warehouses</div><button type="button" className={btnCls('ghost')} onClick={() => setOpen(false)}>Close</button></div>
      {msg && <div className="mb-2"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      <label className="text-xs text-muted">Warehouse name — one per line, written exactly as Blinkit writes it (so Excel imports match it)
        <textarea className={`${inputCls} mt-1 block h-24 w-full max-w-md`} value={text} onChange={e => setText(e.target.value)} placeholder={'Ahmedabad A3 - Feeder Warehouse\nLucknow L6 - Feeder Warehouse'} /></label>
      <div className="mt-2 flex items-center gap-3">
        <button type="button" className={btnCls('primary')} disabled={pending || !names.length} onClick={add}>{pending ? 'Adding…' : `Add ${names.length || ''} warehouse${names.length === 1 ? '' : 's'}`}</button>
        <span className="text-xs text-muted">{existing.length ? `Already added: ${existing.length}` : 'No Blinkit warehouse added yet'}</span>
      </div>
    </div>
  );
}
