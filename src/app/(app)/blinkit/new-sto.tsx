'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, inputCls } from '@/components/ui';

type Line = { sku: string; qty: string };
const blank = (n: number): Line[] => Array.from({ length: n }, () => ({ sku: '', qty: '' }));
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
import { createStoAction, listSkusAction } from './actions';
import { AddWarehouse } from './add-warehouse';

/** Enter a new STO by hand: the STO number, the Blinkit warehouse, the dates and the SKUs Blinkit asked for. */
export function NewSto({ warehouses, priorities }: { warehouses: { id: string; name: string }[]; priorities: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // the SKU suggestions are fetched when the box is first opened, not sent with every page view
  const [skus, setSkus] = useState<string[]>([]);
  const openBox = () => { setOpen(true); if (!skus.length) listSkusAction().then(r => { if (r.ok) setSkus(r.data); }); };
  const [pending, start] = useTransition();
  const [ro, setRo] = useState(''); const [wh, setWh] = useState(''); const [created, setCreated] = useState(todayIST()); const [expected, setExpected] = useState(''); const [expiry, setExpiry] = useState(''); const [priority, setPriority] = useState('');
  const [lines, setLines] = useState<Line[]>(blank(3));
  const [paste, setPaste] = useState('');
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  // a warehouse just added from this form is picked automatically once the list has refreshed
  const [justAdded, setJustAdded] = useState('');
  const whId = wh || (justAdded ? warehouses.find(w => w.name.toLowerCase() === justAdded.toLowerCase())?.id ?? '' : '');
  const filled = lines.filter(l => l.sku.trim() && l.qty);
  const set = (i: number, p: Partial<Line>) => setLines(ls => ls.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const addPasted = () => {
    const got = paste.split(/\r?\n/).map(r => r.split(/\t|,|;/).map(c => c.trim())).filter(r => r[0]).map(r => ({ sku: r[0], qty: (r[1] ?? '').replace(/[^\d]/g, '') })).filter(l => !/^(sku|item)$/i.test(l.sku));
    if (got.length) setLines(ls => [...ls.filter(l => l.sku || l.qty), ...got]);
    setPaste('');
  };
  const create = () => start(async () => {
    const r = await createStoAction({ ro, warehouseId: whId, createdDate: created, expectedDate: expected || null, apptExpiry: expiry || null, priority: priority || null, items: filled.map(l => ({ sku: l.sku, qty: Number(l.qty) })) });
    if (r.ok) { setMsg({ tone: 'green', text: `STO ${ro} created with ${r.data.lines} SKUs. It shows below as “planned” — dispatch each line when it goes out.` }); setRo(''); setExpected(''); setExpiry(''); setLines(blank(3)); router.refresh(); } else setMsg({ tone: 'red', text: r.error });
  });
  const whNames = warehouses.map(w => w.name);
  if (!open) return <div className="mb-3 flex flex-wrap items-center gap-3"><button type="button" className={btnCls('primary')} onClick={openBox}>+ New STO</button><AddWarehouse compact existing={whNames} onAdded={a => setJustAdded(a[0])} />{msg && <Notice tone={msg.tone}>{msg.text}</Notice>}</div>;
  return (
    <div className="mb-4 rounded-lg border border-border bg-panel p-3">
      <div className="mb-2 flex items-center justify-between"><div className="text-sm font-semibold">New STO</div><button type="button" className={btnCls('ghost')} onClick={() => setOpen(false)}>Close</button></div>
      {msg && <div className="mb-2"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      <datalist id="sto-skus">{skus.map(s => <option key={s} value={s} />)}</datalist>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted">STO number<input className={`${inputCls} mt-1 block w-44`} value={ro} onChange={e => setRo(e.target.value)} /></label>
        <label className="text-xs text-muted">Blinkit warehouse<select className={`${inputCls} mt-1 block w-52`} value={whId} onChange={e => setWh(e.target.value)}><option value="">{warehouses.length ? 'Choose…' : 'None yet — use “+ Add warehouse” below'}</option>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        <label className="text-xs text-muted">STO date<input type="date" className={`${inputCls} mt-1 block`} value={created} max={todayIST()} onChange={e => setCreated(e.target.value)} /></label>
        <label className="text-xs text-muted">Expected date<input type="date" className={`${inputCls} mt-1 block`} value={expected} onChange={e => setExpected(e.target.value)} /></label>
        <label className="text-xs text-muted">Appointment expiry<input type="date" className={`${inputCls} mt-1 block`} value={expiry} title="The date Blinkit's appointment expires — type it here, it is not filled in for you" onChange={e => setExpiry(e.target.value)} /></label>
        <label className="text-xs text-muted">Priority<input className={`${inputCls} mt-1 block w-28`} list="sto-priorities" value={priority} onChange={e => setPriority(e.target.value)} /><datalist id="sto-priorities">{priorities.map(p => <option key={p} value={p} />)}</datalist></label>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">Warehouse not in the list? <AddWarehouse compact existing={whNames} onAdded={a => setJustAdded(a[0])} /></div>
      <div className="space-y-1.5">
        {lines.map((l, i) => (
          <div key={i} className="flex items-center gap-2">
            <input list="sto-skus" className={`${inputCls} w-64 uppercase`} placeholder="SKU (or UPC)" value={l.sku} onChange={e => set(i, { sku: e.target.value })} aria-label={`SKU ${i + 1}`} />
            <input className={`${inputCls} w-24 text-right`} inputMode="numeric" placeholder="Qty" value={l.qty} onChange={e => set(i, { qty: e.target.value.replace(/[^\d]/g, '') })} aria-label={`Quantity ${i + 1}`} />
            {lines.length > 1 && <button type="button" className={btnCls('ghost')} onClick={() => setLines(ls => ls.filter((_, k) => k !== i))} aria-label="Remove line">×</button>}
          </div>))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={btnCls()} onClick={() => setLines(ls => [...ls, ...blank(3)])}>+ Add rows</button>
        <button type="button" className={btnCls('primary')} disabled={pending || !ro.trim() || !whId || !filled.length} onClick={create}>{pending ? 'Creating…' : `Create STO (${filled.length} SKUs)`}</button>
      </div>
      <details className="mt-3 text-xs"><summary className="cursor-pointer text-muted">Paste many lines from Excel</summary>
        <textarea className="mt-2 h-24 w-full rounded-md border border-border p-2 font-mono text-xs" placeholder={'SKU\tQty\nABC-1\t60\nABC-2\t120'} value={paste} onChange={e => setPaste(e.target.value)} />
        <button type="button" className={`${btnCls()} mt-1`} disabled={!paste.trim()} onClick={addPasted}>Add pasted lines</button></details>
    </div>
  );
}
