'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Badge, Card, Notice, StatusBadge, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import type { OrderView } from '@/lib/services/warehouse';
import { cancelOrderAction, receiveAction } from './actions';

export function OrderCard({ o, kind, canReceive, canCancel }: { o: OrderView; kind: 'mo' | 'po'; canReceive: boolean; canCancel: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [qty, setQty] = useState<Record<string, string>>({});
  // One idempotency key per line, reused when a click is retried and replaced after a successful receipt (a ref: it never affects what is drawn).
  const keys = useRef<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const open = ['approved', 'in_progress'].includes(o.status);
  const totalO = o.items.reduce((a, i) => a + i.ordered, 0), totalR = o.items.reduce((a, i) => a + i.received, 0);
  const key = (id: string) => (keys.current[id] ??= crypto.randomUUID());
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">{o.number} <StatusBadge s={o.status} />{o.supplier && <Badge>{o.supplier}</Badge>}</span>}
      actions={<span className="flex items-center gap-3 text-xs text-muted">{o.expected && <span>Expected {o.expected}</span>}<span>{fmt(totalR)} / {fmt(totalO)} units received</span><span>Created {String(o.created).slice(0, 10)}{o.by ? ` by ${o.by}` : ''}</span>
        {canCancel && ['approved', 'in_progress', 'draft'].includes(o.status) && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => { if (confirm(`Cancel ${o.number}?`)) start(async () => { const r = await cancelOrderAction(kind, o.id); if (r.ok) router.refresh(); else setMsg({ tone: 'red', text: r.error }); }); }}>Cancel order</button>}</span>}>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {o.notes && <p className="mb-2 text-sm text-muted">{o.notes}</p>}
      <table className="w-full text-sm"><thead><tr className="text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-1">SKU</th><th>Name</th><th className="text-right">System rec.</th><th className="text-right">Ordered</th><th className="text-right">Received</th><th className="text-right">Outstanding</th>{open && canReceive && <th className="pl-4">Receive</th>}</tr></thead>
        <tbody className="[&_td]:border-t [&_td]:border-border/70 [&_td]:py-1.5">
          {o.items.map(i => { const left = i.ordered - i.received; return (
            <tr key={i.id}><td className="font-medium">{i.sku}</td><td className="max-w-56 truncate">{i.name ?? ''}</td><td className="num">{i.recommended != null ? fmt(i.recommended) : '—'}</td><td className="num">{fmt(i.ordered)}</td><td className="num">{fmt(i.received)}</td><td className="num">{fmt(left)}</td>
              {open && canReceive && <td className="pl-4">{left > 0 ? <span className="flex items-center gap-1"><input className={`${inputCls} w-24 text-right`} inputMode="numeric" placeholder={String(left)} value={qty[i.id] ?? ''} onChange={e => setQty({ ...qty, [i.id]: e.target.value.replace(/[^\d]/g, '') })} aria-label={`Receive ${i.sku}`} />
                <button type="button" className={btnCls()} disabled={pending} onClick={() => start(async () => { const n = qty[i.id] ? Number(qty[i.id]) : left; const r = await receiveAction(kind, i.id, n, key(i.id)); if (r.ok) { setMsg({ tone: 'green', text: `${i.sku}: ${n} received into factory stock` }); setQty({ ...qty, [i.id]: '' }); keys.current[i.id] = crypto.randomUUID(); router.refresh(); } else setMsg({ tone: 'red', text: r.error }); })}>Receive</button></span> : <span className="text-xs text-emerald-700">complete</span>}</td>}
            </tr>); })}
        </tbody></table>
    </Card>
  );
}
