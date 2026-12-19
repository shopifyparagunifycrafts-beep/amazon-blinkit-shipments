'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Badge, Notice, btnCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { commitDimensionImportAction, previewDimensionImportAction, type DimensionPreview } from './actions';

const TONE = { create: 'green', fill: 'blue', update: 'amber', same: 'gray', differs: 'violet', skip: 'gray' } as const;
const LABEL = { create: 'New SKU', fill: 'Fills empty', update: 'Changes', same: 'Same', differs: 'Differs (left as is)', skip: 'Not in app' } as const;

/**
 * Takes the carton sizes from the Blinkit workbook's ItemDataBase sheet. Read the file, look at what would happen to every SKU, then apply.
 * "Fill empty" never changes a value that is already in the app; "Overwrite" makes the app match the workbook.
 */
export function DimensionImport() {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<'fill' | 'overwrite'>('fill');
  const [boxQty, setBoxQty] = useState(false); const [create, setCreate] = useState(true);
  const [pv, setPv] = useState<DimensionPreview | null>(null);
  const [err, setErr] = useState<string | null>(null); const [done, setDone] = useState<string | null>(null);
  const [ok, setOk] = useState(false); const [show, setShow] = useState<'changes' | 'all'>('changes');
  const [pending, start] = useTransition();
  const fd = (x: Record<string, string> = {}) => { const f = new FormData(); f.set('file', file!); f.set('mode', mode); if (boxQty) f.set('boxQty', '1'); if (create) f.set('create', '1'); for (const [k, v] of Object.entries(x)) f.set(k, v); return f; };
  const reset = () => { setPv(null); setOk(false); setErr(null); };
  const preview = () => start(async () => { setErr(null); setDone(null); setOk(false); const r = await previewDimensionImportAction(fd()); if (r.ok) setPv(r.data); else { setPv(null); setErr(r.error); } });
  const apply = () => start(async () => {
    if (!pv) return; const r = await commitDimensionImportAction(fd({ confirm: 'yes', expectedSha: pv.sha256 }));
    if (r.ok) { setDone(`Done — ${fmt(r.data.updated)} SKUs updated, ${fmt(r.data.created)} created.`); setPv(null); setFile(null); setOk(false); if (ref.current) ref.current.value = ''; router.refresh(); } else setErr(r.error);
  });
  if (!open) return <div className="mb-3 flex flex-wrap items-center gap-3"><button type="button" className={btnCls()} onClick={() => setOpen(true)}>Import sizes from Excel…</button>{done && <Notice tone="green">{done}</Notice>}</div>;
  const applyCount = pv ? pv.items.filter(i => i.apply).length : 0;
  const rows = pv ? (show === 'all' ? pv.items : pv.items.filter(i => i.action !== 'same')) : [];
  return (
    <div className="mb-4 rounded-lg border border-border bg-panel p-3">
      <div className="mb-2 flex items-center justify-between"><div className="text-sm font-semibold">Import carton sizes from the Blinkit workbook</div><button type="button" className={btnCls('ghost')} onClick={() => setOpen(false)}>Close</button></div>
      <p className="mb-3 text-xs text-muted">Reads the <b>ItemDataBase</b> sheet of your “BLINKIT INVENTORY REQUIRMENT.xlsx”: BOX L / B / H (inches), BOX W (kg) and PKG (pieces per carton) for every SKU. Your Excel file is only read, never changed. Nothing is saved until you press Apply.</p>
      <div className="flex flex-wrap items-center gap-3">
        <input ref={ref} type="file" accept=".xlsx,.xlsm,.xls" className="text-sm" onChange={e => { setFile(e.target.files?.[0] ?? null); reset(); setDone(null); }} />
        <label className="flex items-center gap-1.5 text-sm"><input type="radio" checked={mode === 'fill'} onChange={() => { setMode('fill'); reset(); }} />Fill empty only <span className="text-xs text-muted">(safe: nothing existing changes)</span></label>
        <label className="flex items-center gap-1.5 text-sm"><input type="radio" checked={mode === 'overwrite'} onChange={() => { setMode('overwrite'); reset(); }} />Overwrite with the workbook</label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-muted">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={create} onChange={e => { setCreate(e.target.checked); reset(); }} />Create SKUs that are on the sheet but not in the app</label>
        {mode === 'overwrite' && <label className="flex items-center gap-1.5"><input type="checkbox" checked={boxQty} onChange={e => { setBoxQty(e.target.checked); reset(); }} />Also overwrite pcs per carton <span className="text-amber-700">(shared with Amazon)</span></label>}
        <button type="button" className={btnCls('primary')} disabled={pending || !file} onClick={preview}>{pending && !pv ? 'Reading…' : 'Read & preview'}</button>
      </div>
      {err && <div className="mt-3"><Notice tone="red">{err}</Notice></div>}
      {pv && (
        <div className="mt-3">
          <div className="mb-2 flex flex-wrap gap-2 text-xs">
            <Badge tone="gray">{fmt(pv.sheetSkus)} SKUs on the sheet</Badge>
            {(['create', 'fill', 'update', 'differs', 'same', 'skip'] as const).filter(k => pv.counts[k]).map(k => <Badge key={k} tone={TONE[k]}>{LABEL[k]}: {fmt(pv.counts[k])}</Badge>)}
          </div>
          {pv.issues.length > 0 && <details className="mb-2 text-xs"><summary className="cursor-pointer text-amber-700">{pv.issues.length} notes about the file</summary><ul className="mt-1 list-disc pl-5 text-muted">{pv.issues.slice(0, 50).map((i, k) => <li key={k}>{i.message}</li>)}</ul></details>}
          {mode === 'fill' && pv.counts.differs > 0 && <p className="mb-2 text-xs text-violet-700">{pv.counts.differs} SKUs already have a size in the app that is different from the workbook. “Fill empty only” leaves them alone — choose “Overwrite” if the workbook is right.</p>}
          <div className="mb-1 flex items-center gap-3 text-xs"><button type="button" className={show === 'changes' ? 'font-semibold text-brand' : 'text-muted'} onClick={() => setShow('changes')}>What will change</button><button type="button" className={show === 'all' ? 'font-semibold text-brand' : 'text-muted'} onClick={() => setShow('all')}>All SKUs</button></div>
          <div className="max-h-72 overflow-auto rounded border border-border">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead><tr>{['SKU', 'Result', 'Workbook (L × B × H, kg, pcs)', 'App now', 'Changes'].map(h => <th key={h} className="sticky top-0 border-b border-border bg-slate-50 px-2 py-1.5 text-left font-semibold uppercase tracking-wide text-slate-500">{h}</th>)}</tr></thead>
              <tbody className="[&_td]:border-b [&_td]:border-border/60 [&_td]:px-2 [&_td]:py-1">
                {rows.slice(0, 400).map(i => (
                  <tr key={i.sku}><td className="font-medium">{i.display}</td><td><Badge tone={TONE[i.action]}>{LABEL[i.action]}</Badge></td>
                    <td className="whitespace-nowrap">{i.sheet.l ?? '—'} × {i.sheet.b ?? '—'} × {i.sheet.h ?? '—'}, {i.sheet.w ?? '—'} kg, {i.sheet.boxQty ?? '—'} pcs</td>
                    <td className="whitespace-nowrap">{i.app ? `${i.app.l ?? '—'} × ${i.app.b ?? '—'} × ${i.app.h ?? '—'}, ${i.app.w ?? '—'} kg, ${i.app.boxQty} pcs` : 'not in app'}</td>
                    <td>{i.apply ? i.changes.join(' · ') : ''}</td></tr>))}
                {!rows.length && <tr><td colSpan={5} className="py-4 text-center text-muted">Nothing to change.</td></tr>}
              </tbody>
            </table>
          </div>
          {rows.length > 400 && <p className="mt-1 text-xs text-muted">Showing the first 400 rows.</p>}
          <label className="mt-3 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={ok} onChange={e => setOk(e.target.checked)} /><span>I have looked at the preview. Apply it to <b>{fmt(applyCount)}</b> SKUs{mode === 'overwrite' ? ' (existing sizes are replaced)' : ' (only empty fields are filled)'}.</span></label>
          <div className="mt-2"><button type="button" className={btnCls('primary')} disabled={pending || !ok || applyCount === 0} onClick={apply}>{pending ? 'Applying…' : `Apply to ${fmt(applyCount)} SKUs`}</button></div>
        </div>)}
    </div>
  );
}
