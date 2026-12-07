'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Badge, Card, Notice, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import type { MappingOverrides, PreviewResult } from '@/lib/services/import-preview';
import { commitImportAction, previewImportAction } from './actions';

const STAT_LABEL: Record<string, string> = {
  products: 'Products', restricted: 'Restricted SKUs', sales: 'Sales rows', fba_rows: 'FBA stock rows', shipments: 'Shipments', shipment_lines: 'Shipment lines', main_skus: 'SKUs in MAIN.1',
  sto_lines: 'STO lines', sto_count: 'STOs', warehouses: 'Warehouses', inward_rows: 'Inward rows', inward_units: 'Inward units', fg_rows: 'FG stock rows', merged_across_sheets: 'Lines merged across sheets',
  lines_planned: 'Required / planned', lines_dispatched: 'Dispatched', lines_delivered: 'Delivered', lines_cancelled: 'Cancelled', lines_expired: 'Appointment expired', lines_needs_review: 'Needs review',
};
const TONE = { error: 'red', warning: 'amber', info: 'blue' } as const;

export function Importer() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [pv, setPv] = useState<PreviewResult | null>(null);
  const [over, setOver] = useState<MappingOverrides>({});
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ kind: string; summary: Record<string, number>; batchId: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [date, setDate] = useState(() => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10));
  const [fgOpening, setFgOpening] = useState(false);

  const form = (extra: Record<string, string> = {}) => {
    const fd = new FormData(); fd.set('file', file!); fd.set('mappings', JSON.stringify(over));
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  };
  const preview = () => start(async () => {
    setErr(null); setDone(null); setConfirm(false);
    if (!file) { setErr('Choose an Excel file first'); return; }
    const r = await previewImportAction(form());
    if (r.ok) setPv(r.data); else { setPv(null); setErr(r.error); }
  });
  const commit = () => start(async () => {
    if (!pv) return; setErr(null);
    const r = await commitImportAction(form({ confirm: 'yes', expectedSha: pv.sha256, snapshotDate: date, fgOpening: fgOpening ? 'yes' : 'no' }));
    if (r.ok) { setDone(r.data); setPv(null); setFile(null); if (fileRef.current) fileRef.current.value = ''; router.refresh(); } else setErr(r.error);
  });
  const reset = () => { setPv(null); setFile(null); setOver({}); setDone(null); setErr(null); if (fileRef.current) fileRef.current.value = ''; };

  return (
    <div className="space-y-4">
      <Card title="1 · Choose a workbook">
        <p className="mb-3 text-sm text-muted">Upload the Amazon shipment workbook or the Blinkit inventory workbook. Nothing is saved until you review the preview and confirm. Excel formulas are never imported — only the values Excel last calculated. Your original file is never modified.</p>
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls" className="text-sm" onChange={e => { setFile(e.target.files?.[0] ?? null); setPv(null); setDone(null); setErr(null); }} />
          <button type="button" className={btnCls('primary')} disabled={pending || !file} onClick={preview}>{pending && !pv ? 'Reading…' : pv ? 'Re-run preview' : 'Read & preview'}</button>
          {(pv || done) && <button type="button" className={btnCls('ghost')} onClick={reset}>Start over</button>}
        </div>
      </Card>

      {err && <Notice tone="red">{err}</Notice>}
      {done && (
        <Notice tone="green">
          <b>Import complete.</b> {done.kind === 'amazon' ? 'Amazon' : 'Blinkit'} workbook saved as batch <code className="text-xs">{done.batchId.slice(0, 8)}</code>.
          <ul className="mt-1 grid list-disc grid-cols-2 gap-x-6 pl-5 md:grid-cols-3">{Object.entries(done.summary).map(([k, v]) => <li key={k}>{k.replace(/_/g, ' ')}: <b>{fmt(v)}</b></li>)}</ul>
        </Notice>
      )}

      {pv && (
        <>
          <Card title={`2 · Preview — ${pv.kind === 'amazon' ? 'Amazon shipment workbook' : 'Blinkit inventory workbook'}`} actions={<span className="text-xs text-muted">{pv.fileName} · {(pv.size / 1024).toFixed(0)} KB · sha256 {pv.sha256.slice(0, 10)}…</span>}>
            {pv.previous.length > 0 && <Notice tone="blue">This exact file was already imported on {new Date(pv.previous[0].at).toLocaleString('en-IN')}. Importing it again is safe — existing records are matched, not duplicated.</Notice>}
            {pv.blocking.length > 0 && <Notice tone="red"><b>Cannot import:</b> {pv.blocking.join('; ')}</Notice>}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
              {Object.entries(pv.stats).map(([k, v]) => <div key={k} className="rounded border border-border p-2"><div className="text-xs text-muted">{STAT_LABEL[k] ?? k.replace(/_/g, ' ')}</div><div className="num !text-left text-lg font-semibold">{fmt(v)}</div></div>)}
              <div className="rounded border border-border p-2"><div className="text-xs text-muted">New SKUs</div><div className="num !text-left text-lg font-semibold">{fmt(pv.newSkus)}</div></div>
              <div className="rounded border border-border p-2"><div className="text-xs text-muted">SKUs already in master</div><div className="num !text-left text-lg font-semibold">{fmt(pv.existingSkus)}</div></div>
              {pv.kind === 'blinkit' && <div className="rounded border border-border p-2"><div className="text-xs text-muted">Lines with no SKU mapping</div><div className="num !text-left text-lg font-semibold">{fmt(pv.unmappedLines)}</div></div>}
            </div>
            <h3 className="mb-1 mt-4 text-sm font-semibold">Sheets in the workbook</h3>
            <div className="flex flex-wrap gap-1.5">{pv.sheets.map(s => <Badge key={s.name} tone={s.hidden ? 'gray' : 'blue'}>{s.name} · {fmt(s.rows)} rows{s.hidden ? ' · hidden' : ''}</Badge>)}</div>
          </Card>

          <Card title="Data checks" actions={<span className="text-xs text-muted">{pv.issues.reduce((a, i) => a + i.count, 0)} findings</span>}>
            {pv.issues.length === 0 ? <p className="text-sm text-muted">No problems found.</p> : (
              <>
                <table className="mb-3 w-full text-sm"><tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:py-1.5">
                  {pv.issues.map(i => <tr key={i.severity + i.code}><td className="w-24"><Badge tone={TONE[i.severity as keyof typeof TONE]}>{i.severity}</Badge></td><td>{i.label}</td><td className="num w-24 font-medium">{fmt(i.count)}</td></tr>)}
                </tbody></table>
                <details><summary className="cursor-pointer text-sm text-brand">Show individual rows ({pv.issueSamples.length} shown)</summary>
                  <div className="mt-2 max-h-72 overflow-auto rounded border border-border"><table className="w-full text-xs"><thead><tr className="bg-slate-50 text-left"><th className="px-2 py-1">Sheet</th><th className="px-2 py-1">Row</th><th className="px-2 py-1">Finding</th></tr></thead><tbody>
                    {pv.issueSamples.map((i, n) => <tr key={n} className="border-t border-border/60"><td className="px-2 py-1">{i.sheet}</td><td className="px-2 py-1">{i.row ?? ''}</td><td className="px-2 py-1">{i.message}</td></tr>)}
                  </tbody></table></div>
                </details>
              </>
            )}
            <p className="mt-3 text-xs text-muted">Nothing is silently discarded: duplicates, conflicts and unmapped rows are all stored with the batch and can be reviewed after import. Statuses already recorded in the system never move backwards.</p>
          </Card>

          <Card title="Column mapping" actions={<span className="text-xs text-muted">Change a column letter and press “Re-run preview” if a sheet has moved</span>}>
            <div className="space-y-3">
              {pv.mapping.map(g => (
                <details key={g.key} open={!g.found} className="rounded border border-border">
                  <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm font-medium">{g.sheet}{g.found ? <Badge tone="green">found</Badge> : <Badge tone="red">not found</Badge>}</summary>
                  {g.found && (
                    <div className="border-t border-border p-3">
                      <div className="mb-2 flex flex-wrap gap-2">
                        {g.fields.map(f => (
                          <label key={f.name} className="flex items-center gap-1 text-xs"><span className="text-muted">{f.name}</span>
                            <input className={`${inputCls} w-12 text-center uppercase`} maxLength={2} value={over[g.key]?.[f.name] ?? f.col} onChange={e => setOver(o => ({ ...o, [g.key]: { ...(o[g.key] ?? {}), [f.name]: e.target.value } }))} /></label>
                        ))}
                      </div>
                      <div className="overflow-x-auto"><table className="text-xs"><thead><tr>{g.header.map((_, i) => <th key={i} className="border border-border bg-slate-50 px-2 py-0.5 text-slate-500">{String.fromCharCode(65 + (i % 26))}</th>)}</tr><tr>{g.header.map((h, i) => <th key={i} className="border border-border px-2 py-0.5 font-semibold">{h}</th>)}</tr></thead>
                        <tbody>{g.sample.map((r, n) => <tr key={n}>{r.map((c, i) => <td key={i} className="border border-border px-2 py-0.5 text-slate-600">{c}</td>)}</tr>)}</tbody></table></div>
                    </div>)}
                </details>
              ))}
            </div>
          </Card>

          <Card title="3 · Confirm import">
            <div className="flex flex-wrap items-end gap-4">
              <label className="text-sm"><span className="mb-1 block text-xs text-muted">Date of the stock / sales reports in this file</span><input type="date" className={inputCls} value={date} onChange={e => setDate(e.target.value)} /></label>
              {pv.kind === 'blinkit' && (
                <label className="flex max-w-md items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={fgOpening} onChange={e => setFgOpening(e.target.checked)} />
                  <span>Use the finished-goods quantities in this workbook as <b>opening factory stock</b> (only for SKUs that have no stock history yet).</span></label>)}
            </div>
            <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirm} onChange={e => setConfirm(e.target.checked)} /><span>I have reviewed the preview and the data checks above, and want to import this file.</span></label>
            <div className="mt-3"><button type="button" className={btnCls('danger')} disabled={pending || !confirm || pv.blocking.length > 0} onClick={commit}>{pending ? 'Importing…' : 'Import now'}</button></div>
          </Card>
        </>
      )}
    </div>
  );
}
