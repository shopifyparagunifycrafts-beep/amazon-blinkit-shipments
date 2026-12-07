'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Card, Notice, btnCls, inputCls } from '@/components/ui';
import { recordInwardAction } from './actions';

export function InwardForm({ skus, todayStr }: { skus: string[]; todayStr: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [v, setV] = useState({ date: todayStr, sku: '', qty: '', amount: '', source: '', remarks: '' }); const [key, setKey] = useState(() => crypto.randomUUID());
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  return (
    <Card title="Record inward (goods into the factory warehouse)" className="mb-4">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <datalist id="inward-skus">{skus.map(s => <option key={s} value={s} />)}</datalist>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted">Date<input type="date" className={`${inputCls} mt-1 block`} value={v.date} max={todayStr} onChange={e => setV({ ...v, date: e.target.value })} /></label>
        <label className="text-xs text-muted">SKU<input list="inward-skus" className={`${inputCls} mt-1 block w-48 uppercase`} value={v.sku} onChange={e => setV({ ...v, sku: e.target.value })} /></label>
        <label className="text-xs text-muted">Quantity<input className={`${inputCls} mt-1 block w-24 text-right`} inputMode="numeric" value={v.qty} onChange={e => setV({ ...v, qty: e.target.value.replace(/[^\d]/g, '') })} /></label>
        <label className="text-xs text-muted">Amount (₹)<input className={`${inputCls} mt-1 block w-28 text-right`} inputMode="decimal" value={v.amount} onChange={e => setV({ ...v, amount: e.target.value.replace(/[^\d.]/g, '') })} /></label>
        <label className="text-xs text-muted">Source / supplier<input className={`${inputCls} mt-1 block w-44`} value={v.source} onChange={e => setV({ ...v, source: e.target.value })} /></label>
        <label className="text-xs text-muted">Remarks<input className={`${inputCls} mt-1 block w-56`} value={v.remarks} onChange={e => setV({ ...v, remarks: e.target.value })} /></label>
        <button type="button" className={btnCls('primary')} disabled={pending || !v.sku.trim() || !v.qty || !v.date}
          onClick={() => start(async () => {
            const r = await recordInwardAction({ date: v.date, sku: v.sku, qty: Number(v.qty), amount: v.amount === '' ? null : Number(v.amount), source: v.source, remarks: v.remarks, idem: key });
            if (r.ok) { setMsg({ tone: 'green', text: r.data.duplicate ? 'Already recorded (duplicate click ignored).' : `${r.data.sku}: ${v.qty} units received.` }); setV({ ...v, sku: '', qty: '', amount: '', remarks: '' }); setKey(crypto.randomUUID()); router.refresh(); } else setMsg({ tone: 'red', text: r.error });
          })}>{pending ? 'Saving…' : 'Record inward'}</button>
      </div>
      <p className="mt-2 text-xs text-muted">Each entry adds to factory stock through the stock ledger. Pressing the button twice never records it twice.</p>
    </Card>
  );
}
