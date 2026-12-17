'use client';
import { useEffect, useMemo, useState, useTransition, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { deleteViewAction, listViewsAction, saveViewAction } from '@/app/views-actions';
import type { ViewRow } from '@/lib/views-types';
import { btnCls, inputCls } from './ui';

export interface Col<T> {
  key: string; label: string; num?: boolean; sortable?: boolean; width?: string;
  value?: (r: T) => string | number | null | undefined;   // used for sorting, searching, filtering, totals and CSV
  render?: (r: T) => ReactNode;
  filter?: boolean;                                        // render a dropdown filter built from distinct values
  total?: boolean;                                         // add this column up in the bottom row (all rows that match the filters)
}

type Op = 'contains' | 'eq' | 'neq' | 'gte' | 'lte' | 'between' | 'empty' | 'notempty';
interface Cond { col: string; op: Op; v: string; v2: string }
const OPS: { op: Op; label: string }[] = [
  { op: 'contains', label: 'contains' }, { op: 'eq', label: 'is' }, { op: 'neq', label: 'is not' },
  { op: 'gte', label: '≥ (from)' }, { op: 'lte', label: '≤ (up to)' }, { op: 'between', label: 'between' },
  { op: 'empty', label: 'is empty' }, { op: 'notempty', label: 'is not empty' },
];
const isNum = (s: string) => s.trim() !== '' && Number.isFinite(Number(s));
/** Numbers compare as numbers, everything else (including ISO dates like 2026-12-08) as text. */
const cmp = (a: string, b: string) => (isNum(a) && isNum(b) ? Number(a) - Number(b) : a.localeCompare(b, undefined, { numeric: true }));
const matches = (raw: unknown, c: Cond) => {
  const s = String(raw ?? '').trim();
  switch (c.op) {
    case 'empty': return s === '';
    case 'notempty': return s !== '';
    case 'contains': return s.toLowerCase().includes(c.v.trim().toLowerCase());
    case 'eq': return isNum(s) && isNum(c.v) ? Number(s) === Number(c.v) : s.toLowerCase() === c.v.trim().toLowerCase();
    case 'neq': return isNum(s) && isNum(c.v) ? Number(s) !== Number(c.v) : s.toLowerCase() !== c.v.trim().toLowerCase();
    case 'gte': return c.v.trim() === '' || (s !== '' && cmp(s, c.v.trim()) >= 0);
    case 'lte': return c.v.trim() === '' || (s !== '' && cmp(s, c.v.trim()) <= 0);
    case 'between': return s !== '' && (c.v.trim() === '' || cmp(s, c.v.trim()) >= 0) && (c.v2.trim() === '' || cmp(s, c.v2.trim()) <= 0);
  }
};
const needsValue = (op: Op) => op !== 'empty' && op !== 'notempty';

type ViewConfig = { q: string; filters: Record<string, string>; conds: Cond[]; sort: { key: string; dir: "asc" | "desc" } | null };

/**
 * Client-side table for up to a few thousand rows: search, dropdown + advanced filters, sort, pagination, selection, totals row,
 * frozen header and first column, filtered CSV download, and saved views that everyone can see.
 */
export function DataTable<T extends object>({ rows, cols, pageSize = 50, searchPlaceholder = 'Search…', selectable, onSelectionChange, toolbar, csvName, rowKey, rowClass, initialSort, initialFilters, initialQuery, viewScope }: {
  rows: T[]; cols: Col<T>[]; pageSize?: number; searchPlaceholder?: string; selectable?: boolean; onSelectionChange?: (ids: string[]) => void;
  toolbar?: ReactNode; csvName?: string; rowKey: (r: T) => string; rowClass?: (r: T) => string; initialSort?: { key: string; dir: 'asc' | 'desc' }; initialFilters?: Record<string, string>; initialQuery?: string;
  /** Turns on "Saved views" for this table. One scope per table, e.g. 'amazon-plan'. */
  viewScope?: string;
}) {
  const [q, setQ] = useState(initialQuery ?? '');
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(initialSort ?? null);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<Record<string, string>>(initialFilters ?? {});
  const [conds, setConds] = useState<Cond[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [dl, setDl] = useState<{ open: boolean; cols: Set<string>; scope: 'filtered' | 'selected'; name: string } | null>(null);
  const val = (c: Col<T>, r: T) => (c.value ? c.value(r) : (r as any)[c.key]);
  const dataCols = cols.filter(c => c.label !== '');

  // ---- saved views (shared with everybody who can open this screen)
  const [views, setViews] = useState<ViewRow[]>([]);
  const [viewId, setViewId] = useState('');
  const [saving, setSaving] = useState<string | null>(null);   // null = not naming a view
  const [viewMsg, setViewMsg] = useState<string | null>(null);
  const [vp, startView] = useTransition();
  useEffect(() => { if (viewScope) listViewsAction(viewScope).then(r => { if (r.ok) setViews(r.data); }); }, [viewScope]);
  const current = (): ViewConfig => ({ q, filters, conds, sort });
  const applyView = (id: string) => {
    setViewId(id); setViewMsg(null);
    const v = views.find(x => x.id === id); if (!v) { setQ(''); setFilters(initialFilters ?? {}); setConds([]); setSort(initialSort ?? null); setPage(1); return; }
    const c = v.config as Partial<ViewConfig>;
    setQ(c.q ?? ''); setFilters(c.filters ?? {}); setConds(Array.isArray(c.conds) ? c.conds : []); setSort(c.sort ?? null); setPage(1);
    if (Array.isArray(c.conds) && c.conds.length) setShowFilters(true);
  };
  const saveView = () => startView(async () => {
    const name = (saving ?? '').trim(); if (!name || !viewScope) return;
    const r = await saveViewAction(viewScope, name, current());
    if (r.ok) { setViews(r.data); setViewId(r.data.find(v => v.name.toLowerCase() === name.toLowerCase())?.id ?? ''); setSaving(null); setViewMsg(`View “${name}” saved — everyone can use it.`); } else setViewMsg(r.error);
  });
  const removeView = () => startView(async () => {
    const v = views.find(x => x.id === viewId); if (!v || !viewScope) return;
    if (!confirm(`Delete the view “${v.name}” for everyone?`)) return;
    const r = await deleteViewAction(viewScope, v.id);
    if (r.ok) { setViews(r.data); setViewId(''); setViewMsg(`View “${v.name}” deleted.`); } else setViewMsg(r.error);
  });

  const options = useMemo(() => Object.fromEntries(cols.filter(c => c.filter).map(c => [c.key, [...new Set(rows.map(r => String(val(c, r) ?? '')).filter(Boolean))].sort()])), [rows, cols]); // eslint-disable-line react-hooks/exhaustive-deps
  const live = conds.filter(c => c.col && (!needsValue(c.op) || c.v.trim() !== '' || (c.op === 'between' && c.v2.trim() !== '')));
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    let out = rows.filter(r => {
      for (const [k, v] of Object.entries(filters)) if (v) { const c = cols.find(c => c.key === k); if (c && String(val(c, r) ?? '') !== v) return false; }
      for (const cd of live) { const c = cols.find(c => c.key === cd.col); if (c && !matches(val(c, r), cd)) return false; }
      if (!t) return true;
      return cols.some(c => String(val(c, r) ?? '').toLowerCase().includes(t));
    });
    if (sort) { const c = cols.find(c => c.key === sort.key); if (c) out = [...out].sort((a, b) => { const x = val(c, a), y = val(c, b); const k = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true }); return sort.dir === 'asc' ? k : -k; }); }
    return out;
  }, [rows, q, filters, conds, sort, cols]); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize)); const cur = Math.min(page, pages);
  const view = filtered.slice((cur - 1) * pageSize, cur * pageSize);
  const hasTotals = cols.some(c => c.total);
  const totals = useMemo(() => Object.fromEntries(cols.filter(c => c.total).map(c => [c.key, filtered.reduce((a, r) => { const n = Number(val(c, r)); return a + (Number.isFinite(n) ? n : 0); }, 0)])), [filtered, cols]); // eslint-disable-line react-hooks/exhaustive-deps
  const fmtN = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

  const setSelection = (s: Set<string>) => { setSel(s); onSelectionChange?.([...s]); };
  // when the data changes (e.g. after an action refreshed the page) forget selected rows that no longer exist
  // This is the "reset state when the data changes" case: it must also tell the parent (onSelectionChange) what survived,
  // and it only calls setSel when a selected row actually vanished. A deliberate effect, so the rule is waived here only.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSel(prev => {
      if (!prev.size) return prev;
      const liveKeys = new Set(rows.map(rowKey)); const next = new Set([...prev].filter(k => liveKeys.has(k)));
      if (next.size === prev.size) return prev;
      onSelectionChange?.([...next]); return next;
    });
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const allOnPage = view.length > 0 && view.every(r => sel.has(rowKey(r)));

  const openDownload = () => setDl({ open: true, cols: new Set(dataCols.map(c => c.key)), scope: sel.size ? 'selected' : 'filtered', name: csvName ?? 'export' });
  const download = () => {
    if (!dl) return;
    const use = dataCols.filter(c => dl.cols.has(c.key));
    const src = dl.scope === 'selected' ? filtered.filter(r => sel.has(rowKey(r))) : filtered;
    const esc = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = [use.map(c => esc(c.label)).join(','), ...src.map(r => use.map(c => esc(val(c, r))).join(','))].join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' })); a.download = (dl.name.trim().replace(/[^\w.-]+/g, '-') || 'export') + '.csv'; a.click();
    setDl(null);
  };
  const dlCount = dl ? (dl.scope === 'selected' ? filtered.filter(r => sel.has(rowKey(r))).length : filtered.length) : 0;
  const distinct = (key: string) => { const c = cols.find(c => c.key === key); return c ? [...new Set(rows.map(r => String(val(c, r) ?? '')).filter(Boolean))].slice(0, 200) : []; };
  const upd = (i: number, p: Partial<Cond>) => { setConds(cs => cs.map((c, j) => (j === i ? { ...c, ...p } : c))); setPage(1); };
  const filterCount = live.length + Object.values(filters).filter(Boolean).length;
  const stickyFirst = 'sticky z-[5] border-r border-border bg-inherit';
  const left0 = selectable ? 'left-10' : 'left-0';

  return (
    <div className="rounded-lg border border-border bg-panel">
      <div className="flex flex-wrap items-center gap-2 border-b border-border p-2.5">
        <input className={cn(inputCls, 'w-64')} placeholder={searchPlaceholder} value={q} onChange={e => { setQ(e.target.value); setPage(1); }} />
        {cols.filter(c => c.filter).map(c => (
          <select key={c.key} className={inputCls} value={filters[c.key] ?? ''} onChange={e => { setFilters({ ...filters, [c.key]: e.target.value }); setPage(1); }}>
            <option value="">{c.label}: all</option>{options[c.key]?.map(o => <option key={o}>{o}</option>)}
          </select>
        ))}
        <button type="button" className={btnCls(showFilters || live.length ? 'primary' : 'outline')} onClick={() => setShowFilters(s => !s)}>Filters{filterCount ? ` (${filterCount})` : ''}</button>
        {viewScope && (
          <span className="flex items-center gap-1">
            <select className={inputCls} value={viewId} onChange={e => applyView(e.target.value)} aria-label="Saved views" title="Saved views — shared with everyone">
              <option value="">Views: none</option>{views.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            {viewId && <button type="button" className={btnCls('ghost')} disabled={vp} onClick={removeView} title="Delete this view for everyone">Delete view</button>}
            {saving === null
              ? <button type="button" className={btnCls()} onClick={() => { setSaving(views.find(v => v.id === viewId)?.name ?? ''); setViewMsg(null); }} title="Save the current search, filters and sort as a view everyone can use">Save view</button>
              : <><input className={cn(inputCls, 'w-36')} autoFocus placeholder="View name" value={saving} onChange={e => setSaving(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveView(); if (e.key === 'Escape') setSaving(null); }} aria-label="View name" />
                <button type="button" className={btnCls('primary')} disabled={vp || !saving.trim()} onClick={saveView}>Save</button>
                <button type="button" className={btnCls('ghost')} onClick={() => setSaving(null)}>Cancel</button></>}
          </span>)}
        <div className="ml-auto flex items-center gap-2">{sel.size > 0 && <span className="text-sm text-muted">{sel.size} selected</span>}{toolbar}<button className={btnCls()} onClick={openDownload} type="button">Download CSV…</button></div>
      </div>
      {viewMsg && <div className="border-b border-border bg-blue-50 px-3 py-1.5 text-xs text-blue-900">{viewMsg}</div>}

      {showFilters && (
        <div className="space-y-2 border-b border-border bg-slate-50/70 p-2.5">
          {conds.length === 0 && <p className="text-xs text-muted">Add a condition to narrow the rows — for example “Status is dispatched” and “Appointment between 2026-12-01 and 2026-12-31”. Only the matching rows show here and go into the CSV.</p>}
          {conds.map((c, i) => (
            <div key={i} className="flex flex-wrap items-center gap-1.5">
              <select className={inputCls} value={c.col} onChange={e => upd(i, { col: e.target.value })} aria-label="Column"><option value="">Choose column…</option>{dataCols.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
              <select className={inputCls} value={c.op} onChange={e => upd(i, { op: e.target.value as Op })} aria-label="Condition">{OPS.map(o => <option key={o.op} value={o.op}>{o.label}</option>)}</select>
              {needsValue(c.op) && <>
                <input className={cn(inputCls, 'w-40')} list={`dt-vals-${i}`} value={c.v} placeholder={c.op === 'between' ? 'from (e.g. 2026-12-01 or 10)' : 'value'} onChange={e => upd(i, { v: e.target.value })} aria-label="Value" />
                <datalist id={`dt-vals-${i}`}>{c.col && ['contains', 'eq', 'neq'].includes(c.op) ? distinct(c.col).map(o => <option key={o} value={o} />) : null}</datalist></>}
              {c.op === 'between' && <><span className="text-xs text-muted">and</span><input className={cn(inputCls, 'w-40')} value={c.v2} placeholder="to" onChange={e => upd(i, { v2: e.target.value })} aria-label="Value to" /></>}
              <button type="button" className={btnCls('ghost')} onClick={() => setConds(cs => cs.filter((_, j) => j !== i))} aria-label="Remove condition">✕</button>
            </div>))}
          <div className="flex items-center gap-2">
            <button type="button" className={btnCls()} onClick={() => setConds(cs => [...cs, { col: dataCols[0]?.key ?? '', op: 'contains', v: '', v2: '' }])}>+ Add condition</button>
            {(conds.length > 0 || Object.values(filters).some(Boolean) || q) && <button type="button" className={btnCls('ghost')} onClick={() => { setConds([]); setFilters({}); setQ(''); setPage(1); }}>Clear all filters</button>}
            <span className="text-xs text-muted">{filtered.length.toLocaleString('en-IN')} of {rows.length.toLocaleString('en-IN')} rows match</span>
          </div>
        </div>)}

      <div className="max-h-[70vh] overflow-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead><tr>
            {selectable && <th className="sticky left-0 top-0 z-20 w-10 min-w-10 border-b border-border bg-slate-50 px-3"><input type="checkbox" checked={allOnPage} onChange={e => { const s = new Set(sel); view.forEach(r => e.target.checked ? s.add(rowKey(r)) : s.delete(rowKey(r))); setSelection(s); }} aria-label="Select page" /></th>}
            {cols.map((c, i) => (
              <th key={c.key} style={{ width: c.width }} className={cn('sticky top-0 whitespace-nowrap border-b border-border bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500', i === 0 ? cn('z-20 border-r', left0) : 'z-10', c.num ? 'text-right' : 'text-left', c.sortable !== false && 'cursor-pointer select-none hover:text-slate-800')}
                onClick={() => c.sortable !== false && setSort(s => s?.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.num ? 'desc' : 'asc' })}>
                {c.label}{sort?.key === c.key && <span className="ml-1">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
              </th>))}
          </tr></thead>
          <tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5">
            {view.map(r => (
              <tr key={rowKey(r)} className={cn('bg-white hover:bg-slate-50', sel.has(rowKey(r)) && 'bg-blue-50', rowClass?.(r))}>
                {selectable && <td className="sticky left-0 z-[5] w-10 min-w-10 bg-inherit"><input type="checkbox" checked={sel.has(rowKey(r))} onChange={e => { const s = new Set(sel); if (e.target.checked) s.add(rowKey(r)); else s.delete(rowKey(r)); setSelection(s); }} aria-label="Select row" /></td>}
                {cols.map((c, i) => <td key={c.key} className={cn(c.num && 'num', 'whitespace-nowrap', i === 0 && cn(stickyFirst, left0))}>{c.render ? c.render(r) : (typeof val(c, r) === 'number' ? Number(val(c, r)).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : val(c, r) ?? '—')}</td>)}
              </tr>))}
            {!view.length && <tr><td colSpan={cols.length + (selectable ? 1 : 0)} className="py-10 text-center text-muted">No rows match.</td></tr>}
          </tbody>
          {hasTotals && view.length > 0 && (
            <tfoot className="[&_td]:border-t-2 [&_td]:border-border [&_td]:bg-slate-100 [&_td]:px-3 [&_td]:py-2 [&_td]:font-semibold">
              <tr>
                {selectable && <td className="sticky bottom-0 left-0 z-20 w-10 min-w-10" />}
                {cols.map((c, i) => (
                  <td key={c.key} className={cn('sticky bottom-0 z-10 whitespace-nowrap', c.num && 'num', i === 0 && cn('z-20 border-r', left0))}>
                    {c.total ? fmtN(totals[c.key] ?? 0) : i === 0 ? <span title="Added up over every row that matches the filters, not just this page">Total ({filtered.length.toLocaleString('en-IN')} rows)</span> : ''}
                  </td>))}
              </tr>
            </tfoot>)}
        </table>
      </div>
      <div className="flex items-center justify-between border-t border-border px-3 py-2 text-sm text-muted">
        <span>{filtered.length.toLocaleString('en-IN')} of {rows.length.toLocaleString('en-IN')} rows</span>
        <div className="flex items-center gap-1">
          <button className={btnCls()} disabled={cur <= 1} onClick={() => setPage(cur - 1)} type="button">← Prev</button>
          <span className="px-2">Page {cur} / {pages}</span>
          <button className={btnCls()} disabled={cur >= pages} onClick={() => setPage(cur + 1)} type="button">Next →</button>
        </div>
      </div>

      {dl && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Download CSV">
          <div className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-lg border border-border bg-panel p-4 shadow-xl">
            <div className="mb-1 text-sm font-semibold">Download CSV</div>
            <p className="mb-3 text-xs text-muted">Choose which rows and columns go into the file. Rows follow the search, filters and sort on this screen{filterCount || q ? ' (currently narrowed down)' : ''}.</p>
            <div className="mb-3 space-y-1 text-sm">
              <label className="flex items-center gap-2"><input type="radio" checked={dl.scope === 'filtered'} onChange={() => setDl({ ...dl, scope: 'filtered' })} /> All rows that match the filters <b>({filtered.length.toLocaleString('en-IN')})</b></label>
              {sel.size > 0 && <label className="flex items-center gap-2"><input type="radio" checked={dl.scope === 'selected'} onChange={() => setDl({ ...dl, scope: 'selected' })} /> Only the rows I ticked <b>({filtered.filter(r => sel.has(rowKey(r))).length})</b></label>}
              <button type="button" className="text-xs text-brand underline" onClick={() => { setDl(null); setShowFilters(true); }}>Change the filters first →</button>
            </div>
            <div className="mb-1 flex items-center justify-between text-xs"><span className="font-medium">Columns</span>
              <span className="flex gap-3"><button type="button" className="text-brand" onClick={() => setDl({ ...dl, cols: new Set(dataCols.map(c => c.key)) })}>All</button><button type="button" className="text-brand" onClick={() => setDl({ ...dl, cols: new Set() })}>None</button></span></div>
            <div className="mb-3 grid max-h-52 grid-cols-2 gap-x-3 gap-y-1 overflow-auto rounded border border-border p-2 text-sm">
              {dataCols.map(c => <label key={c.key} className="flex items-center gap-2"><input type="checkbox" checked={dl.cols.has(c.key)} onChange={e => { const s = new Set(dl.cols); if (e.target.checked) s.add(c.key); else s.delete(c.key); setDl({ ...dl, cols: s }); }} />{c.label}</label>)}
            </div>
            <label className="mb-4 block text-xs text-muted">File name<input className={cn(inputCls, 'mt-1 block w-full')} value={dl.name} onChange={e => setDl({ ...dl, name: e.target.value })} /></label>
            <div className="flex justify-end gap-2">
              <button type="button" className={btnCls('ghost')} onClick={() => setDl(null)}>Cancel</button>
              <button type="button" className={btnCls('primary')} disabled={!dl.cols.size || dlCount === 0} onClick={download}>Download {dlCount.toLocaleString('en-IN')} rows</button>
            </div>
          </div>
        </div>)}
    </div>
  );
}
