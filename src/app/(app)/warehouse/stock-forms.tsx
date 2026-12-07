'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Card, Notice, btnCls, inputCls } from '@/components/ui';
import { adjustStockAction, reserveStockAction } from './actions';

const newKey = () => crypto.randomUUID();
export function StockForms({ skus }: { skus: string[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [a, setA] = useState({ sku: '', mode: 'delta' as 'delta' | 'count', qty: '', reason: '' }); const [ka, setKa] = useState(newKey);
  const [r, setR] = useState({ sku: '', qty: '', reason: '' }); const [kr, setKr] = useState(newKey);
  const int = (s: string) => (/^-?\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);
  return (
    <Card title="Adjust stock" className="mb-4">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <datalist id="sku-list">{skus.map(s => <option key={s} value={s} />)}</datalist>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div>
          <div className="mb-1 text-xs font-medium text-muted">Correct factory finished-goods stock (recorded in the ledger with your reason)</div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input list="sku-list" className={`${inputCls} w-44 uppercase`} placeholder="SKU" value={a.sku} onChange={e => setA({ ...a, sku: e.target.value })} aria-label="SKU" />
            <select className={inputCls} value={a.mode} onChange={e => setA({ ...a, mode: e.target.value as any })}><option value="delta">Add / remove</option><option value="count">Set to counted qty</option></select>
            <input className={`${inputCls} w-24 text-right`} inputMode="numeric" placeholder={a.mode === 'delta' ? '+10 / -5' : 'Count'} value={a.qty} onChange={e => setA({ ...a, qty: e.target.value })} aria-label="Quantity" />
            <input className={`${inputCls} w-56`} placeholder="Reason (required)" value={a.reason} onChange={e => setA({ ...a, reason: e.target.value })} aria-label="Reason" />
            <button type="button" className={btnCls('primary')} disabled={pending || !a.sku.trim() || Number.isNaN(int(a.qty)) || !a.reason.trim()}
              onClick={() => start(async () => { const x = await adjustStockAction({ sku: a.sku, mode: a.mode, qty: int(a.qty), reason: a.reason, idem: ka }); if (x.ok) { setMsg({ tone: 'green', text: `${x.data.sku}: stock changed by ${x.data.delta > 0 ? '+' : ''}${x.data.delta}` }); setA({ sku: '', mode: a.mode, qty: '', reason: '' }); setKa(newKey()); router.refresh(); } else setMsg({ tone: 'red', text: x.error }); })}>Post adjustment</button>
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-muted">Reserve stock for something else (positive reserves, negative releases)</div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input list="sku-list" className={`${inputCls} w-44 uppercase`} placeholder="SKU" value={r.sku} onChange={e => setR({ ...r, sku: e.target.value })} aria-label="SKU to reserve" />
            <input className={`${inputCls} w-24 text-right`} inputMode="numeric" placeholder="+20 / -20" value={r.qty} onChange={e => setR({ ...r, qty: e.target.value })} aria-label="Reserve quantity" />
            <input className={`${inputCls} w-56`} placeholder="Reason (required)" value={r.reason} onChange={e => setR({ ...r, reason: e.target.value })} aria-label="Reserve reason" />
            <button type="button" className={btnCls()} disabled={pending || !r.sku.trim() || Number.isNaN(int(r.qty)) || !r.reason.trim()}
              onClick={() => start(async () => { const x = await reserveStockAction({ sku: r.sku, qty: int(r.qty), reason: r.reason, idem: kr }); if (x.ok) { setMsg({ tone: 'green', text: `${x.data.sku}: reservation updated` }); setR({ sku: '', qty: '', reason: '' }); setKr(newKey()); router.refresh(); } else setMsg({ tone: 'red', text: x.error }); })}>Update reservation</button>
          </div>
        </div>
      </div>
    </Card>
  );
}
