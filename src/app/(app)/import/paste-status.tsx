'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Badge, Card, Notice, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { GodownSelect } from '@/components/godown-select';
import type { Godown } from '@/lib/godowns';
import type { PastePreview } from '@/lib/services/import-paste';
import { commitPasteAction, previewPasteAction } from './actions';

const TONE = { error: 'red', warning: 'amber', info: 'blue' } as const;

/** Paste the Blinkit portal export (dispatched / cancelled lines with dates and short qty) → preview → apply. */
export function PasteStatus() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [text, setText] = useState('');
  const [exclude, setExclude] = useState('');
  const [pv, setPv] = useState<(PastePreview & { sha256: string }) | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, number> | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [fixDates, setFixDates] = useState(false);
  const [redispatch, setRedispatch] = useState(false);
  const [from, setFrom] = useState<Godown>('A16');

  const form = (extra: Record<string, string> = {}) => { const fd = new FormData(); fd.set('text', text); fd.set('exclude', exclude); for (const [k, v] of Object.entries(extra)) fd.set(k, v); return fd; };
  const preview = () => start(async () => {
    setErr(null); setDone(null); setConfirm(false);
    const r = await previewPasteAction(form());
    if (r.ok) setPv(r.data); else { setPv(null); setErr(r.error); }
  });
  const apply = () => start(async () => {
    if (!pv) return; setErr(null);
    try {
      const r = await commitPasteAction(form({ confirm: 'yes', expectedSha: pv.sha256, fixDates: fixDates ? 'yes' : 'no', redispatch: redispatch ? 'yes' : 'no', from }));
      if (r.ok) { setDone(r.data.summary); setPv(null); setText(''); router.refresh(); } else setErr(r.error);
    } catch { setErr('The server did not finish (timed out or lost connection), so nothing was saved. Please press Apply again.'); }
  });

  const adv = pv ? Object.entries(pv.diff.advance) : [];
  return (
    <Card title="Update Blinkit STO status from pasted rows" className="mb-4">
      <p className="mb-2 text-sm text-muted">Paste the Blinkit portal export here (all columns, tab separated — copy straight from the sheet). Dispatched rows move lines to <b>Dispatched</b> with the sheet’s dispatch date and short qty; Cancelled rows move lines to <b>Cancelled</b>.
        Lines only ever move forward — anything already dispatched / delivered, and any line you returned to STO or Dispatch yourself, is left exactly as it is. Nothing is saved until you confirm.</p>
      <textarea className={`${inputCls} h-32 w-full font-mono text-xs`} placeholder="Paste rows here (Ctrl+V)…" value={text} onChange={e => { setText(e.target.value); setPv(null); setDone(null); setConfirm(false); }} />
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted">Leave these STO numbers untouched (optional, space/comma separated)
          <input className={`${inputCls} mt-1 block w-96`} value={exclude} onChange={e => { setExclude(e.target.value); setPv(null); }} placeholder="e.g. 49990010161400 48287510112824" /></label>
        <button type="button" className={btnCls('primary')} disabled={pending || !text.trim()} onClick={preview}>{pending && !pv ? 'Reading…' : 'Preview changes'}</button>
        <span className="text-xs text-muted">{text.trim() ? `${fmt(text.split('\n').length)} lines pasted` : ''}</span>
      </div>

      {err && <div className="mt-3"><Notice tone="red">{err}</Notice></div>}
      {done && <div className="mt-3"><Notice tone="green"><b>Applied.</b>
        <ul className="mt-1 grid list-disc grid-cols-2 gap-x-6 pl-5 md:grid-cols-3">{Object.entries(done).filter(([, v]) => v).map(([k, v]) => <li key={k}>{k.replace(/_/g, ' ')}: <b>{fmt(v)}</b></li>)}</ul></Notice></div>}

      {pv && (
        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            <Stat label="Rows read" v={pv.rows} />
            <Stat label="New lines to add" v={pv.diff.newLines} />
            {adv.map(([k, v]) => <Stat key={k} label={k.replace('needs_review', 'review')} v={v} strong />)}
            <Stat label="No change needed" v={pv.diff.unchanged} />
            {pv.diff.alreadyFurther > 0 && <Stat label="Already further than the sheet" v={pv.diff.alreadyFurther} />}
            {pv.diff.needsReview > 0 && <Stat label="Marked ‘needs review’ (fix by hand)" v={pv.diff.needsReview} />}
            <Stat label="Left alone (you returned them)" v={pv.diff.skippedReturned} />
            {pv.diff.excluded > 0 && <Stat label="Left alone (excluded STOs)" v={pv.diff.excluded} />}
            {pv.diff.unmapped > 0 && <Stat label="No SKU mapping" v={pv.diff.unmapped} />}
          </div>
          {pv.skippedReturnedStos.length > 0 && <Notice tone="blue">Not touched because you sent them back earlier: {pv.skippedReturnedStos.slice(0, 20).join(', ')}{pv.skippedReturnedStos.length > 20 ? '…' : ''}</Notice>}
          {pv.skippedReturnedStos.length > 0 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={redispatch} onChange={e => setRedispatch(e.target.checked)} /><span>Dispatch those returned lines again as the sheet says ({fmt(pv.diff.skippedReturned)} lines).</span></label>}
          {pv.diff.duplicates > 0 && <Notice tone="amber"><b>{fmt(pv.diff.duplicates)}</b> SKUs are on the same STO twice in the app. Open these STOs in Blinkit and delete the extra line: {pv.duplicateStos.slice(0, 30).join(', ')}{pv.duplicateStos.length > 30 ? '…' : ''}</Notice>}
          {pv.issues.length > 0 && (
            <details><summary className="cursor-pointer text-sm text-brand">Data checks ({pv.issues.reduce((a, i) => a + i.count, 0)} findings)</summary>
              <table className="mb-2 mt-2 w-full text-sm"><tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:py-1">
                {pv.issues.map(i => <tr key={i.severity + i.code}><td className="w-24"><Badge tone={TONE[i.severity as keyof typeof TONE]}>{i.severity}</Badge></td><td>{i.label}</td><td className="num w-24 font-medium">{fmt(i.count)}</td></tr>)}
              </tbody></table>
              <div className="max-h-60 overflow-auto rounded border border-border"><table className="w-full text-xs"><tbody>
                {pv.issueSamples.map((i, n) => <tr key={n} className="border-t border-border/60"><td className="px-2 py-1">{i.row ?? ''}</td><td className="px-2 py-1">{i.message}</td></tr>)}
              </tbody></table></div>
            </details>)}
          {pv.diff.dateDiffers > 0 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={fixDates} onChange={e => setFixDates(e.target.checked)} /><span>{fmt(pv.diff.dateDiffers)} lines are already <b>Dispatched</b> but with a different dispatch date than the sheet — also correct those dates (nothing else on them changes).</span></label>}
          <label className="flex flex-wrap items-center gap-2 text-sm">Dispatched rows left from godown <GodownSelect value={from} onChange={setFrom} /><span className="text-xs text-muted">(one godown for the whole paste — paste A-16 and A-88 rows separately)</span></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirm} onChange={e => setConfirm(e.target.checked)} /><span>I have checked the preview and want to apply these changes.</span></label>
          <button type="button" className={btnCls('danger')} disabled={pending || !confirm} onClick={apply}>{pending ? 'Applying…' : 'Apply changes'}</button>
        </div>
      )}
    </Card>
  );
}

function Stat({ label, v, strong }: { label: string; v: number; strong?: boolean }) {
  return <div className={`rounded border p-2 ${strong ? 'border-brand/50' : 'border-border'}`}><div className="text-xs text-muted">{label}</div><div className="num !text-left text-lg font-semibold">{fmt(v)}</div></div>;
}
