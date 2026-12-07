'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Card, Notice, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { KIND_FIELDS, MAPPING_FIELDS, type Mapping, type PlannerKind } from '@/lib/import/planner-kinds';
import type { PreviewOut } from '@/lib/services/planner';
import { commitPlannerAction, previewPlannerAction } from './actions';

export interface LastUpload { file: string; date: string; at: string; skus: number }
const TILES: { kind: PlannerKind; title: string; hint: string }[] = [
  { kind: 'sales7', title: 'Sales — last 7 days', hint: 'SKU and units sold in the last 7 days' },
  { kind: 'sales15', title: 'Sales — last 15 days', hint: 'SKU and units sold in the last 15 days' },
  { kind: 'sales30', title: 'Sales — last 30 days', hint: 'SKU and units sold in the last 30 days' },
  { kind: 'inventory', title: 'Inventory — stock right now', hint: 'SKU and stock on hand (FC column optional)' },
  { kind: 'sales_all', title: 'Sales — all three in one file', hint: 'Optional: one file with 7, 15 and 30-day columns' },
];
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

function Tile({ kind, title, hint, last, canWrite }: { kind: PlannerKind; title: string; hint: string; last?: LastUpload; canWrite: boolean }) {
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

  const form = (o: typeof over, extra: Record<string, string> = {}) => {
    const fd = new FormData(); fd.set('file', file!); fd.set('kind', kind); fd.set('mapping', JSON.stringify(o));
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  };
  const check = (o: typeof over) => start(async () => {
    setErr(null); setDone(null);
    if (!file) { setErr('Choose a file first'); return; }
    const r = await previewPlannerAction(form(o));
    if (r.ok) setPv(r.data); else { setPv(null); setErr(r.error); }
  });
  const run = () => start(async () => {
    if (!pv) return; setErr(null);
    const r = await commitPlannerAction(form(over, { date, replaceMissing: replace ? 'yes' : 'no', expectedSha: pv.sha256 }));
    if (r.ok) {
      setDone(`Imported: ${fmt(r.data.updated)} SKUs updated${r.data.zeroed ? `, ${fmt(r.data.zeroed)} set to 0` : ''}.`);
      setPv(null); setFile(null); setOver({}); if (ref.current) ref.current.value = ''; router.refresh();
    } else setErr(r.error);
  });
  const fields = MAPPING_FIELDS.filter(f => KIND_FIELDS[kind].includes(f.key));

  return (
    <div className="rounded-lg border border-border bg-panel p-3">
      <div className="text-sm font-semibold">{title}</div>
      <div className="mb-2 text-xs text-muted">{hint}</div>
      <div className="mb-2 text-xs">{last ? <span className="text-slate-600">Last: <b>{last.file}</b> · as of {last.date} · {fmt(last.skus)} SKUs</span> : <span className="text-amber-700">No file uploaded here yet — showing the Amazon workbook numbers</span>}</div>
      {canWrite ? (
        <>
          <input ref={ref} type="file" accept=".xlsx,.xls,.xlsm,.csv" className="mb-2 block w-full text-xs" onChange={e => { setFile(e.target.files?.[0] ?? null); setPv(null); setOver({}); setErr(null); setDone(null); }} />
          <button type="button" className={btnCls()} disabled={pending || !file} onClick={() => check({})}>{pending && !pv ? 'Reading…' : 'Check file'}</button>
        </>
      ) : <p className="text-xs text-muted">You can view the planner but not upload.</p>}
      {err && <div className="mt-2"><Notice tone="red">{err}</Notice></div>}
      {done && <div className="mt-2"><Notice tone="green">{done}</Notice></div>}
      {pv && (
        <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs">
          <div className="text-muted">{pv.fileName} · sheet “{pv.sheet}” · headings on row {pv.headerRow}</div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-1">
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
              <div className="rounded bg-slate-50 p-2">
                <b>{fmt(pv.matchedSkus)}</b> SKUs matched
                {pv.unmatchedCount > 0 && <> · <span className="text-amber-700"><b>{fmt(pv.unmatchedCount)}</b> rows not in SKU Master (skipped)</span></>}
                {pv.badCount > 0 && <> · <span className="text-red-700"><b>{fmt(pv.badCount)}</b> rows with bad numbers (skipped)</span></>}
                {pv.combined > 0 && <> · {fmt(pv.combined)} repeated rows added together</>}
                <table className="mt-1 w-full"><tbody>{pv.sample.map(s => <tr key={s.sku}><td className="pr-2 font-medium">{s.sku}</td><td className="text-right">{s.v}</td></tr>)}</tbody></table>
                {pv.matchedSkus > pv.sample.length && <div className="text-muted">…and {fmt(pv.matchedSkus - pv.sample.length)} more</div>}
              </div>
              {(pv.unmatchedCount > 0 || pv.badCount > 0) && (
                <details><summary className="cursor-pointer text-muted">See skipped rows</summary>
                  <ul className="mt-1 max-h-32 overflow-auto pl-4">
                    {pv.unmatched.map(u => <li key={'u' + u.row} className="list-disc">row {u.row}: <b>{u.value}</b> — not in SKU Master</li>)}
                    {pv.bad.map(b => <li key={'b' + b.row} className="list-disc">row {b.row}: {b.reason}</li>)}
                  </ul>
                </details>)}
              <label className="flex items-center gap-2 text-muted">As of <input type="date" className={inputCls} value={date} max={todayIST()} onChange={e => setDate(e.target.value)} /></label>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={replace} onChange={e => setReplace(e.target.checked)} />
                <span>{kind === 'inventory' ? 'SKUs not in this file have 0 stock' : 'SKUs not in this file sold 0'}{pv.missing > 0 && <span className="text-muted"> — {fmt(pv.missing)} SKUs {kind === 'inventory' ? 'currently have stock and' : ''} would be set to 0. Untick to leave them as they are.</span>}</span>
              </label>
              <button type="button" className={btnCls('primary')} disabled={pending || !date} onClick={run}>{pending ? 'Importing…' : `Import ${fmt(pv.matchedSkus)} SKUs`}</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function UploadPanel({ last, canWrite }: { last: Record<string, LastUpload>; canWrite: boolean }) {
  return (
    <Card title="1 · Upload your files" actions={<span className="flex gap-3 text-xs"><a className="text-brand" href="/api/export/planner-template-sales">Sales template</a><a className="text-brand" href="/api/export/planner-template-inventory">Inventory template</a></span>}>
      <p className="mb-3 text-sm text-muted">Upload any of these, in any order — each is optional and can be repeated whenever you have fresh numbers. Excel or CSV, one row per SKU. Check the file first; nothing is saved until you press Import.</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {TILES.map(t => <Tile key={t.kind} {...t} last={last[t.kind]} canWrite={canWrite} />)}
      </div>
    </Card>
  );
}
