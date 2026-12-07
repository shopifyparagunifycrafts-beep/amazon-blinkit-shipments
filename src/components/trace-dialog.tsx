'use client';
import { useRef, useState, useTransition } from 'react';
import { btnCls } from './ui';

export type Trace = { sku: string; name: string | null; recommended: number; trace: { label: string; formula: string; value: number | string | boolean }[]; note?: string };
type Loader = () => Promise<{ ok: true; data: Trace } | { ok: false; error: string }>;

const show = (v: number | string | boolean) => typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : String(v);

/** "How was this calculated?" — opens a dialog listing every step of the calculation with its formula and value. */
export function TraceButton({ load, label = 'How?' }: { load: Loader; label?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Trace | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const open = () => start(async () => {
    setErr(null);
    const r = await load();
    if (r.ok) { setData(r.data); ref.current?.showModal(); } else setErr(r.error);
  });
  return (
    <>
      <button type="button" className="text-xs text-brand hover:underline disabled:opacity-50" onClick={open} disabled={pending}>{pending ? '…' : label}</button>
      {err && <span className="ml-1 text-xs text-red-600">{err}</span>}
      <dialog ref={ref} className="m-auto w-[min(640px,94vw)] rounded-lg border border-border p-0 shadow-xl backdrop:bg-black/30" onClick={e => { if (e.target === ref.current) ref.current?.close(); }}>
        {data && (
          <div>
            <div className="flex items-start justify-between border-b border-border px-4 py-3">
              <div><div className="font-semibold">{data.sku}</div><div className="text-xs text-muted">{data.name ?? ''} · recommended <b>{data.recommended.toLocaleString('en-IN')}</b></div></div>
              <button className={btnCls('ghost')} onClick={() => ref.current?.close()} type="button">Close</button>
            </div>
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full text-sm">
                <thead><tr className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><th className="px-4 py-2">Step</th><th className="px-2 py-2">Formula</th><th className="px-4 py-2 text-right">Value</th></tr></thead>
                <tbody className="[&_td]:border-t [&_td]:border-border/70">
                  {data.trace.map((t, i) => <tr key={i}><td className="px-4 py-1.5 font-medium">{t.label}</td><td className="px-2 py-1.5 font-mono text-xs text-slate-600">{t.formula}</td><td className="px-4 py-1.5 text-right tabular-nums">{show(t.value)}</td></tr>)}
                </tbody>
              </table>
            </div>
            {data.note && <p className="border-t border-border px-4 py-2 text-xs text-muted">{data.note}</p>}
          </div>
        )}
      </dialog>
    </>
  );
}
