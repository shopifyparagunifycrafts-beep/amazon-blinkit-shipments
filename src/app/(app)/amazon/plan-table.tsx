'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DataTable, type Col } from '@/components/data-table';
import { Badge, Notice, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { createShipmentAction, savePlanAction } from './actions';

export interface PlanRow {
  id: string; sku: string; asin: string | null; name: string | null; boxQty: number; hsn: string | null; declared: number | null; fbaTotal: number; fbaSellable: number;
  s7: number; s15: number; s30: number; velocity: number; planned: number; transit: number; required: number; rec: number; recBoxes: number; restricted: boolean;
}

export function PlanTable({ rows, canWrite, initialQuery }: { rows: PlanRow[]; canWrite: boolean; initialQuery?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [adj, setAdj] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);
  const [ref, setRef] = useState(''); const [appt, setAppt] = useState(''); const [apptTime, setApptTime] = useState(''); const [name, setName] = useState('');
  const qtyOf = (r: PlanRow) => (adj[r.id] !== undefined && adj[r.id] !== '' ? Number(adj[r.id]) : r.rec);
  const byId = new Map(rows.map(r => [r.id, r]));

  const cols: Col<PlanRow>[] = [
    { key: 'sku', label: 'SKU', render: r => <span className="font-medium">{r.sku}</span> },
    { key: 'asin', label: 'ASIN' },
    { key: 'fbaTotal', label: 'FBA stock', num: true, total: true },
    { key: 'fbaSellable', label: 'Sellable*', num: true, total: true },
    { key: 's7', label: '7d', num: true, total: true }, { key: 's15', label: '15d', num: true, total: true }, { key: 's30', label: '30d', num: true, total: true },
    { key: 'velocity', label: 'Daily', num: true, render: r => fmt(r.velocity, 2) },
    { key: 'planned', label: 'Recent shipment', num: true, total: true },
    { key: 'transit', label: 'In transit', num: true, total: true },
    { key: 'required', label: 'Required', num: true, total: true, render: r => fmt(r.required, 1) },
    { key: 'rec', label: 'System qty', num: true, total: true, render: r => <b>{fmt(r.rec)}</b> },
    { key: 'recBoxes', label: 'Boxes', num: true, total: true },
    { key: 'boxQty', label: 'Box size', num: true },
    { key: 'adj', label: 'Adjusted qty', sortable: false, total: true, value: r => qtyOf(r), render: r => r.restricted ? <Badge tone="red">Restricted</Badge> : canWrite
      ? <input className={`${inputCls} w-24 text-right`} inputMode="numeric" value={adj[r.id] ?? ''} placeholder={String(r.rec)} onChange={e => setAdj(a => ({ ...a, [r.id]: e.target.value.replace(/[^\d]/g, '') }))} aria-label={`Adjusted qty ${r.sku}`} />
      : <span className="num">{fmt(qtyOf(r))}</span> },
    { key: 'adjBoxes', label: 'Adj. boxes', num: true, total: true, value: r => (r.boxQty > 0 ? Math.ceil(qtyOf(r) / r.boxQty) : 0) },
    { key: 'hsn', label: 'HSN' },
    { key: 'restricted', label: 'Restricted', value: r => (r.restricted ? 'Yes' : 'No'), filter: true },
    { key: 'needs', label: 'Needs shipment', value: r => (r.rec > 0 ? 'Yes' : 'No'), filter: true },
  ];

  const create = () => start(async () => {
    const chosen = sel.map(i => byId.get(i)!).filter(Boolean);
    const skipped = chosen.filter(r => r.restricted).map(r => r.sku);
    const items = chosen.filter(r => !r.restricted && qtyOf(r) > 0).map(r => ({ productId: r.id, qty: qtyOf(r) }));
    const res = await createShipmentAction({ ref, appointmentDate: appt || null, appointmentTime: apptTime || null, items });
    if (res.ok) { setMsg({ tone: skipped.length ? 'amber' : 'green', text: `Shipment ${ref} created with ${res.data.lines} lines${skipped.length ? `. Restricted SKUs left out: ${skipped.join(', ')}` : ''}.` }); setSel([]); setAdj({}); setApptTime(''); router.refresh(); }
    else setMsg({ tone: 'red', text: res.error });
  });
  const save = () => start(async () => {
    const adjust = Object.fromEntries(Object.entries(adj).filter(([, v]) => v !== '').map(([k, v]) => [k, { qty: Number(v) }]));
    const res = await savePlanAction(name, adjust);
    if (res.ok) { setMsg({ tone: 'green', text: 'Plan saved. You can export it from “Saved plans” below.' }); router.refresh(); } else setMsg({ tone: 'red', text: res.error });
  });

  return (
    <>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <DataTable rows={rows} cols={cols} rowKey={r => r.id} selectable={canWrite} onSelectionChange={setSel} csvName="amazon-plan" viewScope="amazon-plan" searchPlaceholder="Search SKU, ASIN…" initialQuery={initialQuery}
        initialFilters={{ needs: 'Yes' }} initialSort={{ key: 'rec', dir: 'desc' }}
        toolbar={canWrite ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <input className={`${inputCls} w-36`} placeholder="Shipment ID" value={ref} onChange={e => setRef(e.target.value)} aria-label="Shipment ID" />
            <input type="date" className={inputCls} value={appt} onChange={e => setAppt(e.target.value)} aria-label="Appointment date" title="Appointment date" />
            <input type="time" className={inputCls} value={apptTime} onChange={e => setApptTime(e.target.value)} aria-label="Appointment time" title="Appointment time" />
            <button type="button" className={btnCls('primary')} disabled={pending || !sel.length || !ref.trim()} onClick={create}>Create shipment ({sel.length})</button>
            <input className={`${inputCls} w-32`} placeholder="Plan name" value={name} onChange={e => setName(e.target.value)} aria-label="Plan name" />
            <button type="button" className={btnCls()} disabled={pending} onClick={save}>Save plan</button>
          </span>) : null} />
      <p className="mt-2 text-xs text-muted">*Sellable excludes FC codes set aside in Settings. “System qty” follows the Excel replenishment rule; your adjustments are stored beside it, never over it. Restricted SKUs are never recommended and cannot be shipped.</p>
    </>
  );
}
