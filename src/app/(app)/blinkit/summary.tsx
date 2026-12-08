'use client';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Card, Notice, Stat, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import type { SummaryLine } from '@/lib/services/blinkit';

export interface StoOption { ro: string; warehouse: string | null; created: string | null; lines: number; units: number }

/**
 * The "Took a SS" sheet: pick an STO and see what is going out — quantity, carton size, number of boxes, and the
 * volume (VM) and dead weight (DM) of the load — laid out so it can be screenshotted or copied and sent.
 *   units per box  = the SKU's box quantity            boxes = qty ÷ units per box, rounded up (or the number you type)
 *   VM per unit    = L × B × H × 6 ÷ (1728 × units per box)       DM per unit = carton weight ÷ units per box
 */
export function StoSummary({ options, selected, data }: { options: StoOption[]; selected: string; data: { ro: string; warehouse: string | null; lines: SummaryLine[] } | null }) {
  const router = useRouter();
  const [boxes, setBoxes] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState(false);
  const calc = useMemo(() => (data?.lines ?? []).map(l => {
    const dims = l.l != null && l.b != null && l.h != null && l.l > 0 && l.b > 0 && l.h > 0;
    const vwUnit = dims ? (l.l! * l.b! * l.h! * 6) / (1728 * l.boxQty) : null;
    const dwUnit = l.w != null && l.w > 0 ? l.w / l.boxQty : null;
    const auto = l.boxQty > 0 ? Math.ceil(l.qty / l.boxQty) : 0;
    const typed = boxes[l.sku]; const nb = typed !== undefined && typed !== '' ? Number(typed) : auto;
    return { ...l, auto, boxes: nb, vm: vwUnit == null ? null : vwUnit * l.qty, dm: dwUnit == null ? null : dwUnit * l.qty, dims };
  }), [data, boxes]);
  const tot = calc.reduce((a, r) => ({ qty: a.qty + r.qty, boxes: a.boxes + r.boxes, vm: a.vm + (r.vm ?? 0), dm: a.dm + (r.dm ?? 0), missing: a.missing + (r.vm == null || r.dm == null ? 1 : 0) }), { qty: 0, boxes: 0, vm: 0, dm: 0, missing: 0 });
  const n2 = (v: number | null, d = 2) => (v == null ? '—' : fmt(v, d));
  const copy = async () => {
    if (!data) return;
    const rows = [['STO', data.ro, 'Warehouse', data.warehouse ?? ''], ['SKU', 'Qty', 'Short', 'L', 'B', 'H', 'Boxes', 'VM', 'DM'],
      ...calc.map(r => [r.sku, r.qty, r.short, r.l ?? '', r.b ?? '', r.h ?? '', r.boxes, r.vm == null ? '' : r.vm.toFixed(2), r.dm == null ? '' : r.dm.toFixed(2)]), ['Total', tot.qty, '', '', '', '', tot.boxes, tot.vm.toFixed(2), tot.dm.toFixed(2)]];
    await navigator.clipboard.writeText(rows.map(r => r.join('\t')).join('\n')); setCopied(true); setTimeout(() => setCopied(false), 2000);
  };
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted">Select STO
          <select className={`${inputCls} mt-1 block w-96`} value={selected} onChange={e => { setBoxes({}); router.push(e.target.value ? `/blinkit?tab=summary&sto=${encodeURIComponent(e.target.value)}` : '/blinkit?tab=summary'); }}>
            <option value="">Choose an STO with dispatched lines…</option>
            {options.map(o => <option key={o.ro} value={o.ro}>{o.ro} · {o.warehouse ?? '—'} · {o.created ?? ''} · {fmt(o.units)} units</option>)}
          </select></label>
        {data && <button type="button" className={btnCls()} onClick={copy}>{copied ? 'Copied ✓' : 'Copy table'}</button>}
      </div>
      {!data && <Notice tone="blue">Choose an STO above. Only lines that are <b>dispatched</b> are listed, as in your sheet.</Notice>}
      {data && (
        <Card title={<span>STO <b>{data.ro}</b> · {data.warehouse ?? 'no warehouse'}</span>}>
          <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Units" value={fmt(tot.qty)} sub={`${calc.length} SKUs`} />
            <Stat label="Boxes" value={fmt(tot.boxes)} />
            <Stat label="Total VM" value={fmt(tot.vm, 2)} tone={tot.missing ? 'amber' : undefined} sub={tot.missing ? `${tot.missing} SKUs without carton size` : undefined} />
            <Stat label="Total DM" value={fmt(tot.dm, 2)} tone={tot.missing ? 'amber' : undefined} />
          </div>
          {tot.missing > 0 && <div className="mb-3"><Notice tone="amber">{tot.missing} SKUs have no carton size or weight, so VM / DM are short. Add Carton length / breadth / height / weight on the SKU in SKU Master.</Notice></div>}
          <div className="overflow-auto rounded border border-border">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead><tr>{['SKU', 'Qty', 'Short', 'L', 'B', 'H', 'Boxes', 'VM', 'DM'].map((h, i) => <th key={h} className={`border-b border-border bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
              <tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5">
                {calc.map(r => (
                  <tr key={r.sku}>
                    <td className="font-medium">{r.sku}</td><td className="num">{fmt(r.qty)}</td><td className="num">{r.short ? <span className="text-amber-700">{fmt(r.short)}</span> : 0}</td>
                    <td className="num">{n2(r.l, 1)}</td><td className="num">{n2(r.b, 1)}</td><td className="num">{n2(r.h, 1)}</td>
                    <td className="num"><input className={`${inputCls} w-20 text-right`} inputMode="numeric" value={boxes[r.sku] ?? ''} placeholder={String(r.auto)} onChange={e => setBoxes(b => ({ ...b, [r.sku]: e.target.value.replace(/[^\d]/g, '') }))} aria-label={`Boxes for ${r.sku}`} title="Leave blank to use qty ÷ units per box. Type a number to change the boxes (not saved)." /></td>
                    <td className="num">{n2(r.vm)}</td><td className="num">{n2(r.dm)}</td>
                  </tr>))}
                <tr className="font-semibold [&_td]:border-t-2 [&_td]:bg-slate-100"><td>Total</td><td className="num">{fmt(tot.qty)}</td><td /><td /><td /><td /><td className="num">{fmt(tot.boxes)}</td><td className="num">{fmt(tot.vm, 2)}</td><td className="num">{fmt(tot.dm, 2)}</td></tr>
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">Boxes = quantity ÷ units per box, rounded up; type a number in “Boxes” to change it here (not saved). VM per unit = L × B × H × 6 ÷ (1728 × units per box); DM per unit = carton weight ÷ units per box; both × quantity. Carton sizes are in inches, weight in kg, from SKU Master.</p>
        </Card>)}
    </>
  );
}
