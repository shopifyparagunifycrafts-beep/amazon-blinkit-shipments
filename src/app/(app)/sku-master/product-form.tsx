'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, inputCls } from '@/components/ui';
import { createSkuAction, updateSkuAction } from './actions';

/** A schema validation failure from the server: "field_name: message" (older servers sent the raw JSON list). */
const VALIDATION_ERROR = /^(\[[\s\S]*\]|[a-z][a-z0-9_.]*: [\s\S]*)$/;

type P = Record<string, any>;
const NUM = ['gst_percent', 'box_qty', 'moq', 'safety_stock_qty', 'min_stock_level', 'mfg_lead_time_days', 'supplier_lead_time_days', 'landing_rate', 'box_l', 'box_b', 'box_h', 'box_weight'];
const FIELDS: { k: string; label: string; hint?: string; type?: 'text' | 'num' | 'select' | 'bool'; opts?: string[] }[] = [
  { k: 'name', label: 'Name' }, { k: 'category', label: 'Category' }, { k: 'hsn_code', label: 'HSN code' }, { k: 'gst_percent', label: 'GST %', type: 'num' },
  { k: 'box_qty', label: 'Box quantity (pcs per carton)', type: 'num', hint: 'Recommendations are rounded up to whole boxes' },
  { k: 'sourcing', label: 'Sourcing', type: 'select', opts: ['manufacture', 'purchase', 'both'], hint: 'Manufacture → manufacturing order, purchase → purchase order' },
  { k: 'moq', label: 'Minimum order qty (MOQ)', type: 'num' }, { k: 'safety_stock_qty', label: 'Safety stock (units)', type: 'num', hint: 'Leave blank to use safety days from Settings' },
  { k: 'min_stock_level', label: 'Minimum stock level', type: 'num' }, { k: 'mfg_lead_time_days', label: 'Manufacturing lead time (days)', type: 'num', hint: 'Blank = default from Settings' },
  { k: 'supplier_lead_time_days', label: 'Supplier lead time (days)', type: 'num' },
  { k: 'landing_rate', label: 'Landing rate', type: 'num' },
  { k: 'box_l', label: 'Carton length (in)', type: 'num', hint: 'With breadth, height and weight: used for the Blinkit dispatch summary' }, { k: 'box_b', label: 'Carton breadth (in)', type: 'num' },
  { k: 'box_h', label: 'Carton height (in)', type: 'num' }, { k: 'box_weight', label: 'Carton weight (kg)', type: 'num' },
  { k: 'sold_on_amazon', label: 'Sold on Amazon', type: 'bool' }, { k: 'sold_on_blinkit', label: 'Sold on Blinkit', type: 'bool' }, { k: 'active', label: 'Active', type: 'bool' },
];

export function ProductForm({ initial, id, canWrite }: { initial: P; id?: string; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [v, setV] = useState<P>(() => ({ sku: initial.display_sku ?? '', box_qty: 1, sourcing: 'manufacture', active: true, sold_on_amazon: false, sold_on_blinkit: false, ...Object.fromEntries(Object.entries(initial).map(([k, x]) => [k, x ?? ''])) }));
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const save = () => start(async () => {
    const body: P = {}; for (const f of FIELDS) { const x = v[f.k]; body[f.k] = f.type === 'bool' ? !!x : x === '' || x == null ? null : f.type === 'num' ? Number(x) : x; } // untouched fields on a new SKU are undefined, not '': both mean "blank" (Number(undefined) is NaN)
    if (body.box_qty == null) body.box_qty = 1;
    const r = id ? await updateSkuAction(id, body) : await createSkuAction({ ...body, sku: v.sku });
    if (!r.ok) { setMsg({ tone: 'red', text: r.error.replace(VALIDATION_ERROR, 'Please check the values: numbers must be zero or more and the box quantity at least 1.') }); return; }
    if (!id) router.push(`/sku-master/${(r as any).data.id}`); else { setMsg({ tone: 'green', text: 'Saved.' }); router.refresh(); }
  });
  return (
    <div>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <label className="text-sm"><span className="mb-1 block text-xs font-medium text-muted">SKU {id ? '(cannot be changed)' : '*'}</span><input className={`${inputCls} w-full`} value={v.sku} disabled={!!id || !canWrite} onChange={e => setV({ ...v, sku: e.target.value })} /></label>
        {FIELDS.map(f => f.type === 'bool' ? (
          <label key={f.k} className="flex items-center gap-2 pt-5 text-sm"><input type="checkbox" checked={!!v[f.k]} disabled={!canWrite} onChange={e => setV({ ...v, [f.k]: e.target.checked })} />{f.label}</label>
        ) : (
          <label key={f.k} className="text-sm"><span className="mb-1 block text-xs font-medium text-muted">{f.label}</span>
            {f.type === 'select'
              ? <select className={`${inputCls} w-full`} value={v[f.k]} disabled={!canWrite} onChange={e => setV({ ...v, [f.k]: e.target.value })}>{f.opts!.map(o => <option key={o}>{o}</option>)}</select>
              : <input className={`${inputCls} w-full`} inputMode={f.type === 'num' ? 'decimal' : undefined} value={v[f.k] ?? ''} disabled={!canWrite} onChange={e => setV({ ...v, [f.k]: NUM.includes(f.k) ? e.target.value.replace(/[^\d.]/g, '') : e.target.value })} />}
            {f.hint && <span className="mt-0.5 block text-xs text-muted">{f.hint}</span>}</label>
        ))}
      </div>
      {canWrite && <div className="mt-4"><button type="button" className={btnCls('primary')} disabled={pending || (!id && !String(v.sku).trim())} onClick={save}>{pending ? 'Saving…' : id ? 'Save changes' : 'Create SKU'}</button></div>}
    </div>
  );
}
