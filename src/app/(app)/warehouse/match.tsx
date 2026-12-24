'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DataTable } from '@/components/data-table';
import { Badge, Card, Notice, btnCls, inputCls } from '@/components/ui';
import { parsePairs } from '@/lib/a88-match';
import { saveA88LinksAction } from './actions';

export interface MatchRow { a88: string; name: string | null; qty: number | null; sku: string; status: 'Matched' | 'Same name' | 'Not matched'; suggestion: string | null }

export function SkuMatch({ rows, skus, canWrite }: { rows: MatchRow[]; skus: string[]; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);
  const [one, setOne] = useState({ a88: '', sku: '' });
  const [paste, setPaste] = useState('');
  const [edit, setEdit] = useState<Record<string, string>>({});   // what is typed in a row but not saved yet

  const save = (pairs: { a88: string; sku: string }[], after?: () => void, skipped: string[] = []) => start(async () => {
    const r = await saveA88LinksAction(pairs);
    if (!r.ok) { setMsg({ tone: 'red', text: r.error }); return; }
    const { saved, removed, unknown } = r.data;
    const bad = [...unknown, ...skipped];
    setMsg({ tone: bad.length ? 'amber' : 'green', text: [saved ? `${saved} matched` : '', removed ? `${removed} removed` : '', bad.length ? `${bad.length} not saved (SKU not in SKU Master, or a column is missing): ${bad.slice(0, 10).join(' · ')}` : ''].filter(Boolean).join('. ') || 'Nothing to save.' });
    if (!bad.length) after?.();
    router.refresh();
  });

  return (
    <>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <datalist id="our-skus">{skus.map(s => <option key={s} value={s} />)}</datalist>
      <datalist id="a88-skus">{rows.map(r => <option key={r.a88} value={r.a88} />)}</datalist>
      {canWrite && (
        <Card title="Add a match" className="mb-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <input list="a88-skus" className={`${inputCls} w-56 uppercase`} placeholder="SKU as A-88 writes it" value={one.a88} onChange={e => setOne({ ...one, a88: e.target.value })} aria-label="A-88 SKU" />
            <span className="text-sm text-muted">is our</span>
            <input list="our-skus" className={`${inputCls} w-56 uppercase`} placeholder="Our SKU" value={one.sku} onChange={e => setOne({ ...one, sku: e.target.value })} aria-label="Our SKU" />
            <button type="button" className={btnCls('primary')} disabled={pending || !one.a88.trim() || !one.sku.trim()} onClick={() => save([one], () => setOne({ a88: '', sku: '' }))}>Save match</button>
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium">Paste many from Excel</summary>
            <p className="mt-1 text-xs text-muted">Two columns: first the A-88 SKU, then our SKU. One match per line.</p>
            <textarea className="mt-1 h-32 w-full max-w-xl rounded-md border border-border bg-white p-2 font-mono text-xs" value={paste} onChange={e => setPaste(e.target.value)} aria-label="Pasted matches" />
            <div><button type="button" className={btnCls('primary')} disabled={pending || !paste.trim()} onClick={() => { const { pairs, bad } = parsePairs(paste); save(pairs, () => setPaste(''), bad); }}>Save pasted matches</button></div>
          </details>
        </Card>
      )}
      <DataTable rows={rows} rowKey={r => r.a88} csvName="a88-sku-match" searchPlaceholder="Search either SKU or name…" pageSize={100} initialSort={{ key: 'status', dir: 'desc' }}
        cols={[
          { key: 'a88', label: 'A-88 SKU' },
          { key: 'name', label: 'A-88 name', render: r => <span className="block max-w-64 truncate" title={r.name ?? ''}>{r.name ?? '—'}</span> },
          { key: 'qty', label: 'A-88 qty', num: true },
          { key: 'sku', label: 'Our SKU', render: r => canWrite ? (
            <span className="flex items-center gap-1.5">
              <input list="our-skus" className={`${inputCls} w-48 uppercase`} placeholder="Our SKU" aria-label={`Our SKU for ${r.a88}`} value={edit[r.a88] ?? r.sku} onChange={e => setEdit({ ...edit, [r.a88]: e.target.value })} />
              {edit[r.a88] !== undefined && edit[r.a88].trim() && edit[r.a88] !== r.sku && <button type="button" className={btnCls('primary')} disabled={pending} onClick={() => save([{ a88: r.a88, sku: edit[r.a88] }], () => setEdit(({ [r.a88]: _, ...rest }) => rest))}>Save</button>}
              {r.status === 'Matched' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => save([{ a88: r.a88, sku: '' }], () => setEdit(({ [r.a88]: _, ...rest }) => rest))}>Remove</button>}
              {r.status === 'Not matched' && r.suggestion && <button type="button" className={btnCls()} disabled={pending} onClick={() => save([{ a88: r.a88, sku: r.suggestion! }])}>Use {r.suggestion}?</button>}
            </span>) : (r.sku || '—') },
          { key: 'status', label: 'Status', filter: true, render: r => <Badge tone={r.status === 'Not matched' ? 'amber' : 'green'}>{r.status}</Badge> },
        ]} />
    </>
  );
}
