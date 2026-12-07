'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Badge, Notice, btnCls, inputCls } from '@/components/ui';
import { addIdentifierAction, removeIdentifierAction } from './actions';

export function Identifiers({ productId, items, canWrite }: { productId: string; items: { id: string; kind: string; value: string; channel: string | null }[]; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [kind, setKind] = useState<'upc' | 'asin' | 'item_code' | 'alias'>('upc'); const [value, setValue] = useState(''); const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      {err && <Notice tone="red">{err}</Notice>}
      <div className="mb-3 flex flex-wrap gap-2">
        {items.map(i => <span key={i.id} className="inline-flex items-center gap-1.5 rounded border border-border bg-white px-2 py-1 text-sm"><Badge tone="blue">{i.kind}</Badge>{i.value}
          {canWrite && <button type="button" className="text-muted hover:text-red-600" title="Remove" disabled={pending} onClick={() => { if (confirm(`Remove ${i.kind} ${i.value} from this SKU?`)) start(async () => { const r = await removeIdentifierAction(productId, i.id); if (r.ok) router.refresh(); else setErr(r.error); }); }}>×</button>}</span>)}
        {!items.length && <span className="text-sm text-muted">No identifiers yet.</span>}
      </div>
      {canWrite && <div className="flex items-center gap-1.5">
        <select className={inputCls} value={kind} onChange={e => setKind(e.target.value as any)}><option value="upc">UPC</option><option value="asin">ASIN</option><option value="item_code">Item code</option><option value="alias">Alias</option></select>
        <input className={`${inputCls} w-56`} value={value} onChange={e => setValue(e.target.value)} placeholder="Value" />
        <button type="button" className={btnCls()} disabled={pending || !value.trim()} onClick={() => start(async () => { const r = await addIdentifierAction(productId, kind, value); if (r.ok) { setValue(''); setErr(null); router.refresh(); } else setErr(r.error); })}>Add</button>
      </div>}
    </div>
  );
}
