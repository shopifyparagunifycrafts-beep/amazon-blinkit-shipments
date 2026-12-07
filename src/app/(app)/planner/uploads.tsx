'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Card, Notice, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { KIND_FIELDS, MAPPING_FIELDS, type Mapping, type PlannerKind } from '@/lib/import/planner-kinds';
import type { Channel, PreviewOut } from '@/lib/services/planner';
import { commitPlannerAction, previewPlannerAction } from './actions';

export interface LastUpload { file: string; date: string; at: string; skus: number }
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

interface Slot { kind: PlannerKind; step: string; title: string; need: string; empty: string; template: string }
const slots = (ch: Channel): Slot[] => {
  const sfx = ch === 'blinkit' ? '-blinkit' : '';
  return [
    { kind: 'sales_all', step: 'A', title: 'Sales file', need: 'One file · columns: SKU, Sales 7 days, Sales 15 days, Sales 30 days',
      empty: ch === 'blinkit' ? 'No sales file yet — until you upload one, sales are taken from what was dispatched to Blinkit.' : 'No sales file yet — showing the Amazon workbook numbers.',
      template: `/api/export/planner-template-sales${sfx}` },
    { kind: 'inventory', step: 'B', title: 'Inventory file', need: ch === 'blinkit' ? 'Stock right now · columns: SKU, Stock (Warehouse optional)' : 'Stock right now · columns: SKU, Stock (In transit and FC optional)',
      empty: ch === 'blinkit' ? 'No stock file yet — Blinkit stock counts as 0, so suggested quantities will be too high.' : 'No inventory file yet — showing the Amazon workbook stock.',
      template: `/api/export/planner-template-inventory${sfx}` },
  ];
};

function UploadCard({ slot, channel, last, canWrite }: { slot: Slot; channel: Channel; last?: LastUpload; canWrite: boolean }) {
  const { kind } = slot;
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [pv, setPv] = useState<PreviewOut | null>(null);
  const [over, setOver] = useState<Partial<Record<keyof Mapping, number | null>>>({});
  const [date, setDate] = useState(todayIST());
  const [replace, setReplace] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);

  const form = (f: File, o: typeof over, extra: Record<string, string> = {}) => {
    const fd = new FormData(); fd.set('file', f); fd.set('kind', kind); fd.set('channel', channel); fd.set('mapping', JSON.stringify(o));
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  };
  const check = (f: File, o: typeof over) => start(async () => {
    setErr(null); setDone(null);
    const r = await previewPlannerAction(form(f, o));
    if (r.ok) setPv(r.data); else { setPv(null); setErr(r.error); }
  });
  const pick = (f: File | null) => {
    setPv(null); setOver({}); setErr(null); setDone(null); setFile(f);
    if (f) check(f, {});
  };
  const run = () => start(async () => {
    if (!pv || !file) return; setErr(null);
    const r = await commitPlannerAction(form(file, over, { date, replaceMissing: replace ? 'yes' : 'no', expectedSha: pv.sha256 }));
    if (r.ok) {
      setDone(`Imported: ${fmt(r.data.updated)} SKUs updated${r.data.zeroed ? `, ${fmt(r.data.zeroed)} set to 0` : ''}. The plan below is now updated.`);
      setPv(null); setFile(null); setOver({}); if (ref.current) ref.current.value = ''; router.refresh();
    } else setErr(r.error);
  });
  const fields = MAPPING_FIELDS.filter(f => KIND_FIELDS[kind].includes(f.key) && !(channel === 'blinkit' && f.key === 'transit'));
  const noun = kind === 'inventory' ? 'stock' : 'sales';

  return (
    <div className="flex flex-col rounded-xl border-2 border-border bg-panel p-4">
      <div className="mb-1 flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-sm font-bold text-white">{slot.step}</span>
          <span className="text-base font-semibold">{slot.title}</span>
        </div>
        <a className="shrink-0 text-xs text-brand underline" href={slot.template}>Download template</a>
      </div>
      <div className="mb-2 text-xs text-muted">{slot.need}</div>
      <div className="mb-3 text-xs">{last ? <span className="text-slate-600">Last upload: <b>{last.file}</b> · as of {last.date} · {fmt(last.skus)} SKUs</span> : <span className="text-amber-700">{slot.empty}</span>}</div>

      {canWrite ? (
        <>
          <input ref={ref} id={`file-${channel}-${kind}`} type="file" accept=".xlsx,.xls,.xlsm,.csv" className="sr-only" onChange={e => pick(e.target.files?.[0] ?? null)} />
          <label htmlFor={`file-${channel}-${kind}`}
            onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) { if (ref.current) ref.current.value = ''; pick(f); } }}
            className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-3 py-6 text-center transition ${drag ? 'border-brand bg-blue-50' : 'border-slate-300 bg-slate-50 hover:border-brand hover:bg-blue-50'}`}>
            <span className="rounded-md bg-brand px-5 py-2.5 text-sm font-semibold text-white shadow-sm">{file ? 'Choose a different file' : `Choose ${noun} file (Excel or CSV)`}</span>
            <span className="text-xs text-muted">{file ? <>Selected: <b>{file.name}</b></> : 'or drag the file here'}</span>
          </label>
          {pending && !pv && <div className="mt-2 text-xs text-muted">Reading the file…</div>}
        </>
      ) : <p className="text-xs text-muted">You can view the planner but not upload.</p>}

      {err && <div className="mt-3"><Notice tone="red">{err}</Notice></div>}
      {done && <div className="mt-3"><Notice tone="green">{done}</Notice></div>}

      {pv && file && (
        <div className="mt-3 space-y-3 border-t border-border pt-3 text-xs">
          <div className="text-muted">{pv.fileName} · sheet “{pv.sheet}” · headings on row {pv.headerRow}</div>
          {pv.problems.map(p => <Notice key={p} tone="red">{p}</Notice>)}
          <details open={pv.problems.length > 0}>
            <summary className="cursor-pointer text-brand">Columns picked automatically — change if wrong</summary>
            <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1">
              {fields.map(f => (
                <label key={f.key} className="flex flex-col text-muted">{f.label}
                  <select className={`${inputCls} text-slate-900`} value={pv.mapping[f.key] ?? ''} onChange={e => { const o = { ...over, [f.key]: e.target.value === '' ? null : Number(e.target.value) }; setOver(o); check(file, o); }}>
                    <option value="">— none —</option>{pv.columns.map(c => <option key={c.index} value={c.index}>{c.name}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </details>
          {!pv.problems.length && (
            <>
              <div className="rounded bg-slate-50 p-2">
                <b>{fmt(pv.matchedSkus)}</b> SKUs matched
                {pv.unmatchedCount > 0 && <> · <span className="text-amber-700"><b>{fmt(pv.unmatchedCount)}</b> rows not in SKU Master (skipped)</span></>}
                {pv.badCount > 0 && <> · <span className="text-red-700"><b>{fmt(pv.badCount)}</b> rows with bad numbers (skipped)</span></>}
                {pv.combined > 0 && <> · {fmt(pv.combined)} repeated rows added together</>}
                <table className="mt-1 w-full">
                  {kind === 'sales_all' && <thead><tr className="text-muted"><th className="text-left font-normal">SKU</th><th className="text-right font-normal">7d / 15d / 30d</th></tr></thead>}
                  <tbody>{pv.sample.map(s => <tr key={s.sku}><td className="pr-2 font-medium">{s.sku}</td><td className="text-right">{s.v}</td></tr>)}</tbody>
                </table>
                {pv.matchedSkus > pv.sample.length && <div className="text-muted">…and {fmt(pv.matchedSkus - pv.sample.length)} more</div>}
              </div>
              {(pv.unmatchedCount > 0 || pv.badCount > 0) && (
                <details><summary className="cursor-pointer text-muted">See skipped rows</summary>
                  <ul className="mt-1 max-h-32 overflow-auto pl-4">
                    {pv.unmatched.map(u => <li key={'u' + u.row} className="list-disc">row {u.row}: <b>{u.value}</b> — not in SKU Master</li>)}
                    {pv.bad.map(b => <li key={'b' + b.row} className="list-disc">row {b.row}: {b.reason}</li>)}
                  </ul>
                </details>)}
              <label className="flex items-center gap-2 text-muted">Numbers are as of <input type="date" className={inputCls} value={date} max={todayIST()} onChange={e => setDate(e.target.value)} /></label>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={replace} onChange={e => setReplace(e.target.checked)} />
                <span>{kind === 'inventory' ? 'SKUs not in this file have 0 stock' : 'SKUs not in this file sold 0'}{pv.missing > 0 && <span className="text-muted"> — {fmt(pv.missing)} SKUs {kind === 'inventory' ? 'currently have stock and ' : ''}would be set to 0. Untick to leave them as they are.</span>}</span>
              </label>
              <button type="button" className={`${btnCls('primary')} w-full justify-center text-sm font-semibold h-10!`} disabled={pending || !date} onClick={run}>{pending ? 'Importing…' : `Import ${fmt(pv.matchedSkus)} SKUs`}</button>
              <p className="text-center text-muted">Nothing is saved until you press Import.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function UploadPanel({ channel, last, canWrite }: { channel: Channel; last: Record<string, LastUpload>; canWrite: boolean }) {
  return (
    <Card title={`1 · Upload your 2 files (${channel === 'blinkit' ? 'Blinkit' : 'Amazon'})`}>
      <p className="mb-3 text-sm text-muted">Choose a file in each box — Excel or CSV, one row per SKU. The file is checked as soon as you select it, and nothing is saved until you press <b>Import</b>. You can upload either file on its own, and repeat whenever you have fresh numbers.</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {slots(channel).map(s => <UploadCard key={`${channel}-${s.kind}`} slot={s} channel={channel} last={last[s.kind]} canWrite={canWrite} />)}
      </div>
    </Card>
  );
}
