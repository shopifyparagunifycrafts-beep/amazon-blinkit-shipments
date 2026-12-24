'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Card, Notice, btnCls, inputCls, DownloadLink } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { KIND_FIELDS, MAPPING_FIELDS, type Mapping } from '@/lib/import/planner-kinds';
import type { ShipPreview } from '@/lib/services/shipments';
import { commitShipmentFileAction, createShipmentBySkuAction, previewShipmentFileAction } from './actions';

type Line = { sku: string; qty: string };
const blank = (n: number): Line[] => Array.from({ length: n }, () => ({ sku: '', qty: '' }));

function NewShipment({ skus }: { skus: string[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ref, setRef] = useState(''); const [appt, setAppt] = useState(''); const [apptTime, setApptTime] = useState('');
  const [lines, setLines] = useState<Line[]>(blank(3));
  const [paste, setPaste] = useState('');
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const filled = lines.filter(l => l.sku.trim() && l.qty);
  const set = (i: number, p: Partial<Line>) => setLines(ls => ls.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const addPasted = () => {
    const got = paste.split(/\r?\n/).map(r => r.split(/\t|,|;/).map(c => c.trim())).filter(r => r[0]).map(r => ({ sku: r[0], qty: (r[1] ?? '').replace(/[^\d]/g, '') }))
      .filter(l => !/^(sku|seller sku)$/i.test(l.sku));
    if (got.length) setLines(ls => [...ls.filter(l => l.sku || l.qty), ...got]);
    setPaste('');
  };
  const create = () => start(async () => {
    const r = await createShipmentBySkuAction({ ref, appointmentDate: appt || null, appointmentTime: apptTime || null, items: filled.map(l => ({ sku: l.sku, qty: Number(l.qty) })) });
    if (r.ok) { setMsg({ tone: 'green', text: `Shipment ${ref} created with ${r.data.lines} SKUs.` }); setRef(''); setAppt(''); setApptTime(''); setLines(blank(3)); router.refresh(); } else setMsg({ tone: 'red', text: r.error });
  });
  return (
    <Card title="New shipment">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <datalist id="ship-skus">{skus.map(s => <option key={s} value={s} />)}</datalist>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted">Shipment ID<input className={`${inputCls} mt-1 block w-44`} value={ref} onChange={e => setRef(e.target.value)} placeholder="FBA15…" /></label>
        <label className="text-xs text-muted">Appointment date<input type="date" className={`${inputCls} mt-1 block`} value={appt} onChange={e => setAppt(e.target.value)} /></label>
        <label className="text-xs text-muted">Appointment time<input type="time" className={`${inputCls} mt-1 block`} value={apptTime} onChange={e => setApptTime(e.target.value)} /></label>
      </div>
      <div className="space-y-1.5">
        {lines.map((l, i) => (
          <div key={i} className="flex items-center gap-2">
            <input list="ship-skus" className={`${inputCls} w-64 uppercase`} placeholder="SKU or ASIN" value={l.sku} onChange={e => set(i, { sku: e.target.value })} aria-label={`SKU ${i + 1}`} />
            <input className={`${inputCls} w-24 text-right`} inputMode="numeric" placeholder="Qty" value={l.qty} onChange={e => set(i, { qty: e.target.value.replace(/[^\d]/g, '') })} aria-label={`Quantity ${i + 1}`} />
            {lines.length > 1 && <button type="button" className={btnCls('ghost')} onClick={() => setLines(ls => ls.filter((_, k) => k !== i))} aria-label="Remove line">×</button>}
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={btnCls()} onClick={() => setLines(ls => [...ls, ...blank(3)])}>+ Add rows</button>
        <button type="button" className={btnCls('primary')} disabled={pending || !ref.trim() || !filled.length} onClick={create}>{pending ? 'Creating…' : `Create shipment (${filled.length} SKUs)`}</button>
      </div>
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-muted">Paste many lines from Excel</summary>
        <textarea className="mt-2 h-24 w-full rounded-md border border-border p-2 font-mono text-xs" placeholder={'SKU\tQty\nABC-1\t60\nABC-2\t120'} value={paste} onChange={e => setPaste(e.target.value)} />
        <button type="button" className={`${btnCls()} mt-1`} disabled={!paste.trim()} onClick={addPasted}>Add pasted lines</button>
      </details>
      <p className="mt-2 text-xs text-muted">Shipments start as “planned”. Dispatching one takes the stock out of the godown you choose (A-16 or A-88). Restricted SKUs are refused.</p>
    </Card>
  );
}

function UploadShipments() {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [pv, setPv] = useState<ShipPreview | null>(null);
  const [over, setOver] = useState<Partial<Record<keyof Mapping, number | null>>>({});
  const [defRef, setDefRef] = useState('');
  const [err, setErr] = useState<string | null>(null); const [done, setDone] = useState<string | null>(null);
  const form = (o: typeof over, x: Record<string, string> = {}) => { const fd = new FormData(); fd.set('file', file!); fd.set('mapping', JSON.stringify(o)); fd.set('defaultRef', defRef); for (const [k, v] of Object.entries(x)) fd.set(k, v); return fd; };
  const check = (o: typeof over) => start(async () => { setErr(null); setDone(null); const r = await previewShipmentFileAction(form(o)); if (r.ok) setPv(r.data); else { setPv(null); setErr(r.error); } });
  const run = () => start(async () => {
    if (!pv) return; const r = await commitShipmentFileAction(form(over, { expectedSha: pv.sha256 }));
    if (r.ok) { setDone(`Created ${r.data.shipments} shipment(s) with ${r.data.lines} lines.`); setPv(null); setFile(null); setOver({}); if (ref.current) ref.current.value = ''; router.refresh(); } else setErr(r.error);
  });
  const fields = MAPPING_FIELDS.filter(f => KIND_FIELDS.shipments.includes(f.key));
  return (
    <Card title="Upload shipment file" actions={<DownloadLink className="text-xs text-brand" href="/api/export/shipment-template">Download template</DownloadLink>}>
      <p className="mb-2 text-xs text-muted">Excel or CSV with a Shipment ID, SKU and Qty on each row (appointment date optional). One file can hold many shipments. Nothing is created until you check the file and press Create.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={ref} type="file" accept=".xlsx,.xls,.xlsm,.csv" className="text-xs" onChange={e => { setFile(e.target.files?.[0] ?? null); setPv(null); setOver({}); setErr(null); setDone(null); }} />
        <input className={`${inputCls} w-44`} placeholder="Shipment ID (if file has none)" value={defRef} onChange={e => setDefRef(e.target.value)} aria-label="Shipment ID for every row" />
        <button type="button" className={btnCls()} disabled={pending || !file} onClick={() => check(over)}>{pending && !pv ? 'Reading…' : 'Check file'}</button>
      </div>
      {err && <div className="mt-2"><Notice tone="red">{err}</Notice></div>}
      {done && <div className="mt-2"><Notice tone="green">{done}</Notice></div>}
      {pv && (
        <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs">
          <div className="grid grid-cols-2 gap-x-2 gap-y-1 md:grid-cols-3">
            {fields.map(f => (
              <label key={f.key} className="flex flex-col text-muted">{f.label}
                <select className={`${inputCls} text-slate-900`} value={pv.mapping[f.key] ?? ''} onChange={e => { const o = { ...over, [f.key]: e.target.value === '' ? null : Number(e.target.value) }; setOver(o); check(o); }}>
                  <option value="">— none —</option>{pv.columns.map(c => <option key={c.index} value={c.index}>{c.name}</option>)}
                </select>
              </label>
            ))}
          </div>
          {pv.problems.map(p => <Notice key={p} tone="red">{p}</Notice>)}
          {!pv.problems.length && (
            <>
              <table className="w-full"><thead><tr className="text-left text-muted"><th>Shipment</th><th>Appointment</th><th className="text-right">SKUs</th><th className="text-right">Units</th><th /></tr></thead>
                <tbody>{pv.groups.map(g => <tr key={g.ref} className="border-t border-border/60"><td className="py-1 font-medium">{g.ref}</td><td>{g.appt ?? '—'}{g.apptTime ? ' ' + g.apptTime : ''}</td><td className="text-right">{fmt(g.items.length)}</td><td className="text-right">{fmt(g.units)}</td><td className="text-right text-red-700">{g.exists ? 'already exists' : g.items.some(i => i.restricted) ? 'restricted SKU' : ''}</td></tr>)}</tbody></table>
              {pv.blocking.map(b => <Notice key={b} tone="red">{b}</Notice>)}
              {(pv.unknown.length > 0 || pv.bad.length > 0) && (
                <details open><summary className="cursor-pointer text-muted">Rows to fix</summary>
                  <ul className="mt-1 max-h-32 overflow-auto pl-4">
                    {pv.unknown.map(u => <li key={'u' + u.row} className="list-disc">row {u.row}: <b>{u.value}</b> — not in SKU Master</li>)}
                    {pv.bad.map(b => <li key={'b' + b.row} className="list-disc">row {b.row}: {b.reason}</li>)}
                  </ul>
                </details>)}
              <button type="button" className={btnCls('primary')} disabled={pending || pv.blocking.length > 0} onClick={run}>{pending ? 'Creating…' : `Create ${pv.groups.length} shipment(s) · ${fmt(pv.lines)} lines · ${fmt(pv.units)} units`}</button>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

export function ShipmentTools({ skus }: { skus: string[] }) {
  const [open, setOpen] = useState<'new' | 'file' | null>(null);
  return (
    <div className="mb-4">
      <div className="mb-2 flex gap-2">
        <button type="button" className={btnCls(open === 'new' ? 'primary' : 'outline')} onClick={() => setOpen(open === 'new' ? null : 'new')}>+ New shipment</button>
        <button type="button" className={btnCls(open === 'file' ? 'primary' : 'outline')} onClick={() => setOpen(open === 'file' ? null : 'file')}>Upload shipment file</button>
      </div>
      {open === 'new' && <NewShipment skus={skus} />}
      {open === 'file' && <UploadShipments />}
    </div>
  );
}
