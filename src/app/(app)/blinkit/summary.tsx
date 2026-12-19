'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Card, Notice, Stat, btnCls, inputCls } from '@/components/ui';
import { cn, fmt } from '@/lib/cn';
import { boxesFor, dmPerUnit, hasSize, vmPerUnit } from '@/lib/engine/dimensions';
import type { SummaryBasis, SummaryLine } from '@/lib/services/blinkit';

export interface StoOption { ro: string; warehouse: string | null; created: string | null; lines: number; units: number }
export interface SizeRow { sku: string; boxQty: number; l: number | null; b: number | null; h: number | null; w: number | null }

/**
 * The "Took a SS" sheet: pick an STO and see what is going out — quantity, carton size, number of boxes, and the
 * volume (VM) and dead weight (DM) of the load — laid out so it can be screenshotted or copied and sent.
 *   boxes = qty ÷ pieces per carton, rounded up        VM = qty × L × B × H × 6 ÷ (1728 × pieces per carton)        DM = qty × carton weight ÷ pieces per carton
 * The table is a working copy: change a quantity or the boxes, remove a SKU, or add one to see the effect on VM / DM. Nothing here changes the STO;
 * carton sizes themselves are saved on the "Carton sizes" tab.
 */
export function StoSummary({ options, selected, basis, data, sizes }: { options: StoOption[]; selected: string; basis: SummaryBasis; data: { ro: string; warehouse: string | null; lines: SummaryLine[] } | null; sizes: SizeRow[] }) {
  const router = useRouter();
  const [qtyEdit, setQtyEdit] = useState<Record<string, string>>({});
  const [boxEdit, setBoxEdit] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState<SummaryLine[]>([]);
  const [addSku, setAddSku] = useState(''); const [addQty, setAddQty] = useState(''); const [addErr, setAddErr] = useState('');
  const [copied, setCopied] = useState(false);
  const planned = basis === 'planned';
  const sizeBy = useMemo(() => new Map(sizes.map(s => [s.sku.toUpperCase(), s])), [sizes]);

  const calc = useMemo(() => [...(data?.lines ?? []), ...added].filter(l => !removed.includes(l.sku)).map(l => {
    const typedQty = qtyEdit[l.sku]; const qty = typedQty !== undefined && typedQty !== '' ? Number(typedQty) : l.qty;
    const vu = vmPerUnit(l.l, l.b, l.h, l.boxQty), du = dmPerUnit(l.w, l.boxQty);
    const auto = boxesFor(qty, l.boxQty); const typedBox = boxEdit[l.sku]; const boxes = typedBox !== undefined && typedBox !== '' ? Number(typedBox) : auto;
    const isAdded = added.some(a => a.sku === l.sku);
    return { ...l, qty, auto, boxes, vm: vu == null ? null : vu * qty, dm: du == null ? null : du * qty, sized: hasSize(l.l, l.b, l.h), edited: isAdded || qty !== l.qty || (typedBox !== undefined && typedBox !== '' && boxes !== auto), isAdded };
  }), [data, added, removed, qtyEdit, boxEdit]);
  const tot = calc.reduce((a, r) => ({ qty: a.qty + r.qty, boxes: a.boxes + r.boxes, vm: a.vm + (r.vm ?? 0), dm: a.dm + (r.dm ?? 0), missing: a.missing + (r.vm == null || r.dm == null ? 1 : 0) }), { qty: 0, boxes: 0, vm: 0, dm: 0, missing: 0 });
  const touched = removed.length > 0 || added.length > 0 || calc.some(r => r.edited);
  const n2 = (v: number | null, d = 2) => (v == null ? '—' : fmt(v, d));
  const go = (p: Record<string, string>) => router.push('/blinkit?' + new URLSearchParams({ tab: 'summary', ...p }).toString());
  const reset = () => { setQtyEdit({}); setBoxEdit({}); setRemoved([]); setAdded([]); setAddErr(''); };

  const sheet = () => data ? [['STO', data.ro, 'Warehouse', data.warehouse ?? ''], ['SKU', 'Qty', 'Short', 'L', 'B', 'H', 'Boxes', 'VM', 'DM'],
    ...calc.map(r => [r.sku, r.qty, r.short, r.l ?? '', r.b ?? '', r.h ?? '', r.boxes, r.vm == null ? '' : r.vm.toFixed(2), r.dm == null ? '' : r.dm.toFixed(2)]), ['Total', tot.qty, '', '', '', '', tot.boxes, tot.vm.toFixed(2), tot.dm.toFixed(2)]] : [];
  const copy = async () => { await navigator.clipboard.writeText(sheet().map(r => r.join('\t')).join('\n')); setCopied(true); setTimeout(() => setCopied(false), 2000); };
  const csv = () => {
    const esc = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + sheet().map(r => r.map(esc).join(',')).join('\n')], { type: 'text/csv' })); a.download = `sto-${data?.ro ?? 'summary'}-vm-dm.csv`; a.click();
  };
  const addRow = () => {
    const key = addSku.trim().toUpperCase(); const qty = Math.round(Number(addQty));
    if (!key) return setAddErr('Enter a SKU');
    const s = sizeBy.get(key); if (!s) return setAddErr(`${key} is not a Blinkit SKU yet — add it on the “Carton sizes” tab first`);
    if (!(qty > 0)) return setAddErr('Enter a quantity above zero');
    if (calc.some(r => r.sku.toUpperCase() === key)) return setAddErr(`${s.sku} is already in the table — change its Qty instead`);
    setRemoved(rs => rs.filter(x => x.toUpperCase() !== key));
    setAdded(a => [...a, { sku: s.sku, qty, short: 0, boxQty: s.boxQty, l: s.l, b: s.b, h: s.h, w: s.w }]); setAddSku(''); setAddQty(''); setAddErr('');
  };
  const th = (h: string, i: number) => <th key={h} className={cn('border-b border-border bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500', i && h !== '' ? 'text-right' : 'text-left')}>{h}</th>;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div className="flex overflow-hidden rounded-md border border-border text-sm" role="group" aria-label="Which lines to count">
          {([['dispatched', 'Dispatched'], ['planned', 'Required / planned']] as const).map(([b, label]) => (
            <button key={b} type="button" onClick={() => b !== basis && go({ basis: b })} className={cn('h-8 px-3', b === basis ? 'bg-brand text-white' : 'bg-white hover:bg-slate-50')}>{label}</button>))}
        </div>
        <label className="text-xs text-muted">Select STO
          <select className={`${inputCls} mt-1 block w-96`} value={selected} onChange={e => go(e.target.value ? { basis, sto: e.target.value } : { basis })}>
            <option value="">{planned ? 'Choose an STO with planned lines…' : 'Choose an STO with dispatched lines…'}</option>
            {options.map(o => <option key={o.ro} value={o.ro}>{o.ro} · {o.warehouse ?? '—'} · {o.created ?? ''} · {fmt(o.units)} units</option>)}
          </select></label>
        {data && <><button type="button" className={btnCls()} onClick={copy}>{copied ? 'Copied ✓' : 'Copy table'}</button><button type="button" className={btnCls()} onClick={csv}>Download CSV</button></>}
        {data && touched && <button type="button" className={btnCls('ghost')} onClick={reset}>Reset to the STO</button>}
      </div>
      {!data && <Notice tone="blue">{options.length ? <>Choose an STO above. {planned ? <>Only lines still <b>required / planned</b> are listed — to see the load before it is dispatched.</> : <>Only lines that are <b>dispatched</b> are listed, as in your sheet.</>}</> : <>No STO has {planned ? 'planned' : 'dispatched'} lines right now.</>}</Notice>}
      {data && (
        <Card title={<span>STO <b>{data.ro}</b> · {data.warehouse ?? 'no warehouse'}{planned && <span className="ml-2 text-xs font-normal text-muted">(required quantities)</span>}</span>}>
          <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Units" value={fmt(tot.qty)} sub={`${calc.length} SKUs`} />
            <Stat label="Boxes" value={fmt(tot.boxes)} />
            <Stat label="Total VM" value={fmt(tot.vm, 2)} tone={tot.missing ? 'amber' : undefined} sub={tot.missing ? `${tot.missing} SKUs without carton size` : undefined} />
            <Stat label="Total DM" value={fmt(tot.dm, 2)} tone={tot.missing ? 'amber' : undefined} />
          </div>
          {tot.missing > 0 && <div className="mb-3"><Notice tone="amber">{tot.missing} SKUs have no carton size or weight, so VM / DM are short. Use “Add size” on the row, or the “Carton sizes” tab.</Notice></div>}
          {touched && <div className="mb-3"><Notice tone="blue">This is a working copy — your changes below are not saved to the STO. Use “Reset to the STO” to go back.</Notice></div>}
          <div className="overflow-auto rounded border border-border">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead><tr>{['SKU', 'Qty', 'Short', 'L', 'B', 'H', 'Pcs / box', 'Boxes', 'VM', 'DM', ''].map(th)}</tr></thead>
              <tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5">
                {calc.map(r => (
                  <tr key={r.sku} className={cn(r.isAdded && 'bg-blue-50/60')}>
                    <td className="font-medium">{r.sku}{r.isAdded && <span className="ml-1.5 rounded bg-blue-100 px-1 text-[10px] font-semibold uppercase text-blue-700">added</span>}</td>
                    <td className="num"><input className={`${inputCls} w-24 text-right ${qtyEdit[r.sku] ? 'border-amber-400' : ''}`} inputMode="numeric" value={r.isAdded ? String(r.qty || '') : qtyEdit[r.sku] ?? ''} placeholder={String(r.isAdded ? r.qty : (data.lines.find(x => x.sku === r.sku)?.qty ?? r.qty))}
                      onChange={e => { const v = e.target.value.replace(/[^\d]/g, ''); if (r.isAdded) setAdded(a => a.map(x => (x.sku === r.sku ? { ...x, qty: Number(v) || 0 } : x))); else setQtyEdit(q => ({ ...q, [r.sku]: v })); }}
                      aria-label={`Quantity for ${r.sku}`} title="Type a different quantity to see its VM / DM (not saved)" /></td>
                    <td className="num">{r.short ? <span className="text-amber-700">{fmt(r.short)}</span> : 0}</td>
                    <td className="num">{n2(r.l, 1)}</td><td className="num">{n2(r.b, 1)}</td><td className="num">{n2(r.h, 1)}</td>
                    <td className="num">{fmt(r.boxQty)}</td>
                    <td className="num"><input className={`${inputCls} w-20 text-right ${boxEdit[r.sku] ? 'border-amber-400' : ''}`} inputMode="numeric" value={boxEdit[r.sku] ?? ''} placeholder={String(r.auto)} onChange={e => setBoxEdit(b => ({ ...b, [r.sku]: e.target.value.replace(/[^\d]/g, '') }))} aria-label={`Boxes for ${r.sku}`} title="Leave blank to use qty ÷ pcs per box. Type a number to change the boxes (not saved)." /></td>
                    <td className="num">{n2(r.vm)}</td><td className="num">{n2(r.dm)}</td>
                    <td className="whitespace-nowrap text-right">
                      {(!r.sized || r.w == null) && <Link href={`/blinkit?tab=dimensions&sku=${encodeURIComponent(r.sku)}`} className="mr-2 text-xs text-brand underline">Add size</Link>}
                      <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => { if (r.isAdded) setAdded(a => a.filter(x => x.sku !== r.sku)); else setRemoved(x => [...x, r.sku]); }} aria-label={`Remove ${r.sku}`} title="Take this SKU out of the table (not saved)">✕</button>
                    </td>
                  </tr>))}
                {!calc.length && <tr><td colSpan={11} className="py-6 text-center text-muted">No SKUs left in the table.</td></tr>}
                <tr className="font-semibold [&_td]:border-t-2 [&_td]:bg-slate-100"><td>Total</td><td className="num">{fmt(tot.qty)}</td><td /><td /><td /><td /><td /><td className="num">{fmt(tot.boxes)}</td><td className="num">{fmt(tot.vm, 2)}</td><td className="num">{fmt(tot.dm, 2)}</td><td /></tr>
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <datalist id="sum-skus">{sizes.map(s => <option key={s.sku} value={s.sku} />)}</datalist>
            <input className={`${inputCls} w-60 uppercase`} list="sum-skus" placeholder="Add a SKU to this table…" value={addSku} onChange={e => { setAddSku(e.target.value); setAddErr(''); }} onKeyDown={e => { if (e.key === 'Enter') addRow(); }} aria-label="SKU to add" />
            <input className={`${inputCls} w-24 text-right`} inputMode="numeric" placeholder="Qty" value={addQty} onChange={e => { setAddQty(e.target.value.replace(/[^\d]/g, '')); setAddErr(''); }} onKeyDown={e => { if (e.key === 'Enter') addRow(); }} aria-label="Quantity to add" />
            <button type="button" className={btnCls()} onClick={addRow}>+ Add row</button>
            {removed.length > 0 && <button type="button" className={btnCls('ghost')} onClick={() => setRemoved([])}>Bring back {removed.length} removed</button>}
            {addErr && <span className="text-xs text-red-600">{addErr}</span>}
          </div>
          <p className="mt-2 text-xs text-muted">Boxes = quantity ÷ pcs per box, rounded up; type a number in “Boxes” to change it. VM per unit = L × B × H × 6 ÷ (1728 × pcs per box); DM per unit = carton weight ÷ pcs per box; both × quantity. Carton sizes are in inches, weight in kg — add, correct or remove them on the “Carton sizes” tab.</p>
        </Card>)}
    </>
  );
}
