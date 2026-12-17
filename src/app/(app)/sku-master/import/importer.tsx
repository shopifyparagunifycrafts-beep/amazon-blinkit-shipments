'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Badge, Card, Notice, btnCls, DownloadLink } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { commitSkuImportAction, previewSkuImportAction, type SkuPreview } from '../actions';

const TONE = { create: 'green', update: 'blue', unchanged: 'gray' } as const;
export function SkuImporter() {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null); const [pv, setPv] = useState<SkuPreview | null>(null);
  const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<Record<string, number> | null>(null);
  const [confirm, setConfirm] = useState(false); const [pending, start] = useTransition(); const [show, setShow] = useState<'changes' | 'all'>('changes');
  const fd = (x: Record<string, string> = {}) => { const f = new FormData(); f.set('file', file!); for (const [k, v] of Object.entries(x)) f.set(k, v); return f; };
  const preview = () => start(async () => { setErr(null); setOk(null); setConfirm(false); const r = await previewSkuImportAction(fd()); if (r.ok) setPv(r.data); else { setPv(null); setErr(r.error); } });
  const commit = () => start(async () => { if (!pv) return; const r = await commitSkuImportAction(fd({ confirm: 'yes', expectedSha: pv.sha256 })); if (r.ok) { setOk(r.data.summary); setPv(null); setFile(null); if (ref.current) ref.current.value = ''; router.refresh(); } else setErr(r.error); });
  const rows = pv ? (show === 'all' ? pv.rows : pv.rows.filter(r => r.action !== 'unchanged' || r.conflicts.length)) : [];
  return (
    <div className="space-y-4">
      <Card title="1 · Choose a file">
        <p className="mb-3 text-sm text-muted">One row per SKU. Only the SKU column is required. <b>Blank cells never erase</b> existing data. A UPC / ASIN / item code that already belongs to another SKU is reported and not applied. Add a value in <i>FG Stock (set to)</i> to set the opening factory stock — the difference is posted to the stock ledger. <DownloadLink className="text-brand" href="/api/export/sku-template">Download the template</DownloadLink> or <DownloadLink className="text-brand" href="/api/export/sku-master">export the current master</DownloadLink> to edit.</p>
        <div className="flex flex-wrap items-center gap-2">
          <input ref={ref} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="text-sm" onChange={e => { setFile(e.target.files?.[0] ?? null); setPv(null); setOk(null); setErr(null); }} />
          <button type="button" className={btnCls('primary')} disabled={pending || !file} onClick={preview}>{pending && !pv ? 'Reading…' : 'Read & preview'}</button>
        </div>
      </Card>
      {err && <Notice tone="red">{err}</Notice>}
      {ok && <Notice tone="green"><b>Import complete.</b> {Object.entries(ok).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${fmt(v)}`).join(' · ')}</Notice>}
      {pv && (
        <>
          <Card title={`2 · Preview — ${pv.fileName}`}>
            <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-5">
              {([['New SKUs', pv.counts.create], ['Updated', pv.counts.update], ['Unchanged', pv.counts.unchanged], ['Identifier conflicts', pv.counts.conflicts], ['Stock to set', pv.counts.stock]] as const).map(([l, n]) => <div key={l} className="rounded border border-border p-2"><div className="text-xs text-muted">{l}</div><div className="text-lg font-semibold">{fmt(n)}</div></div>)}
            </div>
            {pv.issues.length > 0 && <div className="mb-3 rounded border border-amber-200 bg-amber-50 p-2 text-xs"><b>Rows needing attention ({pv.issues.length}):</b><ul className="mt-1 max-h-40 list-disc overflow-auto pl-5">{pv.issues.map((i, n) => <li key={n}>Row {i.row ?? '?'}: {i.message}</li>)}</ul></div>}
            <div className="mb-2 flex gap-2 text-xs"><button type="button" className={btnCls(show === 'changes' ? 'primary' : 'outline')} onClick={() => setShow('changes')}>Changes only</button><button type="button" className={btnCls(show === 'all' ? 'primary' : 'outline')} onClick={() => setShow('all')}>All rows</button></div>
            <div className="max-h-96 overflow-auto rounded border border-border"><table className="w-full text-sm"><thead className="sticky top-0"><tr className="bg-slate-50 text-left text-xs uppercase text-slate-500"><th className="px-3 py-2">Row</th><th className="px-3 py-2">SKU</th><th className="px-3 py-2">Action</th><th className="px-3 py-2">What changes</th></tr></thead>
              <tbody className="[&_td]:border-t [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5">{rows.map(r => <tr key={r.sku}><td>{r.row}</td><td className="font-medium">{r.sku}</td><td><Badge tone={TONE[r.action]}>{r.action}</Badge></td><td>{r.changes.join(', ') || '—'}{r.conflicts.map(c => <div key={c} className="text-xs text-red-700">⚠ {c}</div>)}</td></tr>)}
                {!rows.length && <tr><td colSpan={4} className="py-6 text-center text-muted">Nothing to change.</td></tr>}</tbody></table></div>
          </Card>
          <Card title="3 · Confirm">
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirm} onChange={e => setConfirm(e.target.checked)} /><span>I have reviewed the preview and want to apply these changes.</span></label>
            <div className="mt-3"><button type="button" className={btnCls('danger')} disabled={pending || !confirm || pv.counts.create + pv.counts.update + pv.counts.stock === 0} onClick={commit}>{pending ? 'Importing…' : 'Apply changes'}</button></div>
          </Card>
        </>
      )}
    </div>
  );
}
