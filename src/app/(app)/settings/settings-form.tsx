'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Card, Notice, btnCls, inputCls } from '@/components/ui';
import { saveSettingsAction } from './actions';

export type SettingRow = { key: string; value: unknown; description: string | null; updated_at: string };
const ENUMS: Record<string, string[]> = { 'planning.safety_mode': ['days', 'fixed', 'max'], 'planning.valuation_basis': ['unit_cost', 'landing_rate', 'mrp'] };
const GROUP: Record<string, string> = { velocity: 'Demand weights', amazon: 'Amazon replenishment', blinkit: 'Blinkit rules & alerts', planning: 'Purchase & manufacturing planning' };
const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : String(v));

export function SettingsForm({ rows }: { rows: SettingRow[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [vals, setVals] = useState<Record<string, string | boolean>>({});
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const cur = (r: SettingRow) => (r.key in vals ? vals[r.key] : typeof r.value === 'boolean' ? r.value : show(r.value));
  const dirty = Object.keys(vals).filter(k => { const r = rows.find(x => x.key === k)!; return vals[k] !== (typeof r.value === 'boolean' ? r.value : show(r.value)); });
  const groups = [...new Set(rows.map(r => r.key.split('.')[0]))];
  return (
    <div className="space-y-4">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {groups.map(g => (
        <Card key={g} title={GROUP[g] ?? g}>
          <div className="divide-y divide-border/70">
            {rows.filter(r => r.key.startsWith(g + '.')).map(r => (
              <div key={r.key} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-0 flex-1"><div className="font-mono text-xs text-slate-700">{r.key}</div><div className="text-sm text-muted">{r.description}</div></div>
                {typeof r.value === 'boolean' ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!cur(r)} onChange={e => setVals({ ...vals, [r.key]: e.target.checked })} />{cur(r) ? 'Yes' : 'No'}</label>
                  : ENUMS[r.key] ? <select className={`${inputCls} w-40`} value={String(cur(r))} onChange={e => setVals({ ...vals, [r.key]: e.target.value })}>{ENUMS[r.key].map(o => <option key={o}>{o}</option>)}</select>
                  : <input className={`${inputCls} ${Array.isArray(r.value) ? 'w-48' : 'w-28 text-right'} ${r.key in vals ? 'border-brand bg-blue-50' : ''}`} value={String(cur(r))} onChange={e => setVals({ ...vals, [r.key]: e.target.value })} aria-label={r.key} />}
              </div>))}
          </div>
        </Card>
      ))}
      <div className="sticky bottom-3 flex items-center gap-3 rounded-lg border border-border bg-white p-3 shadow-sm">
        <button type="button" className={btnCls('primary')} disabled={pending || !dirty.length} onClick={() => start(async () => {
          const r = await saveSettingsAction(Object.fromEntries(dirty.map(k => [k, vals[k]])));
          if (r.ok) { setMsg({ tone: 'green', text: `${r.data.changed} setting(s) saved. Live calculations now use them; frozen planning runs keep the values they were calculated with.` }); setVals({}); router.refresh(); } else setMsg({ tone: 'red', text: r.error });
        })}>{pending ? 'Saving…' : `Save ${dirty.length || ''} change${dirty.length === 1 ? '' : 's'}`}</button>
        {dirty.length > 0 && <button type="button" className={btnCls('ghost')} onClick={() => setVals({})}>Discard</button>}
        <span className="text-xs text-muted">The three demand weights must add up to 1.</span>
      </div>
    </div>
  );
}
