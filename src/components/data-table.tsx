'use client';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { btnCls, inputCls } from './ui';

export interface Col<T> {
  key: string; label: string; num?: boolean; sortable?: boolean; width?: string;
  value?: (r: T) => string | number | null | undefined;   // used for sorting, searching, CSV
  render?: (r: T) => ReactNode;
  filter?: boolean;                                        // render a dropdown filter built from distinct values
}

/** Client-side table for up to a few thousand rows: search, column filters, sort, pagination, selection, CSV export. */
export function DataTable<T extends object>({ rows, cols, pageSize = 50, searchPlaceholder = 'Search…', selectable, onSelectionChange, toolbar, csvName, rowKey, rowClass, initialSort, initialFilters, initialQuery }: {
  rows: T[]; cols: Col<T>[]; pageSize?: number; searchPlaceholder?: string; selectable?: boolean; onSelectionChange?: (ids: string[]) => void;
  toolbar?: ReactNode; csvName?: string; rowKey: (r: T) => string; rowClass?: (r: T) => string; initialSort?: { key: string; dir: 'asc' | 'desc' }; initialFilters?: Record<string, string>; initialQuery?: string;
}) {
  const [q, setQ] = useState(initialQuery ?? '');
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(initialSort ?? null);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<Record<string, string>>(initialFilters ?? {});
  const [sel, setSel] = useState<Set<string>>(new Set());
  const val = (c: Col<T>, r: T) => (c.value ? c.value(r) : (r as any)[c.key]);

  const options = useMemo(() => Object.fromEntries(cols.filter(c => c.filter).map(c => [c.key, [...new Set(rows.map(r => String(val(c, r) ?? '')).filter(Boolean))].sort()])), [rows, cols]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    let out = rows.filter(r => {
      for (const [k, v] of Object.entries(filters)) if (v) { const c = cols.find(c => c.key === k)!; if (String(val(c, r) ?? '') !== v) return false; }
      if (!t) return true;
      return cols.some(c => String(val(c, r) ?? '').toLowerCase().includes(t));
    });
    if (sort) { const c = cols.find(c => c.key === sort.key); if (c) out = [...out].sort((a, b) => { const x = val(c, a), y = val(c, b); const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true }); return sort.dir === 'asc' ? cmp : -cmp; }); }
    return out;
  }, [rows, q, filters, sort, cols]); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize)); const cur = Math.min(page, pages);
  const view = filtered.slice((cur - 1) * pageSize, cur * pageSize);

  const setSelection = (s: Set<string>) => { setSel(s); onSelectionChange?.([...s]); };
  // when the data changes (e.g. after an action refreshed the page) forget selected rows that no longer exist
  useEffect(() => {
    setSel(prev => {
      if (!prev.size) return prev;
      const live = new Set(rows.map(rowKey)); const next = new Set([...prev].filter(k => live.has(k)));
      if (next.size === prev.size) return prev;
      onSelectionChange?.([...next]); return next;
    });
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const allOnPage = view.length > 0 && view.every(r => sel.has(rowKey(r)));
  const exportCsv = () => {
    const esc = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = [cols.map(c => esc(c.label)).join(','), ...filtered.map(r => cols.map(c => esc(val(c, r))).join(','))].join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })); a.download = (csvName ?? 'export') + '.csv'; a.click();
  };

  return (
    <div className="rounded-lg border border-border bg-panel">
      <div className="flex flex-wrap items-center gap-2 border-b border-border p-2.5">
        <input className={cn(inputCls, 'w-64')} placeholder={searchPlaceholder} value={q} onChange={e => { setQ(e.target.value); setPage(1); }} />
        {cols.filter(c => c.filter).map(c => (
          <select key={c.key} className={inputCls} value={filters[c.key] ?? ''} onChange={e => { setFilters({ ...filters, [c.key]: e.target.value }); setPage(1); }}>
            <option value="">{c.label}: all</option>{options[c.key]?.map(o => <option key={o}>{o}</option>)}
          </select>
        ))}
        <div className="ml-auto flex items-center gap-2">{sel.size > 0 && <span className="text-sm text-muted">{sel.size} selected</span>}{toolbar}<button className={btnCls()} onClick={exportCsv} type="button">Export CSV</button></div>
      </div>
      <div className="max-h-[70vh] overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10"><tr>
            {selectable && <th className="w-8 border-b border-border bg-slate-50 px-3"><input type="checkbox" checked={allOnPage} onChange={e => { const s = new Set(sel); view.forEach(r => e.target.checked ? s.add(rowKey(r)) : s.delete(rowKey(r))); setSelection(s); }} aria-label="Select page" /></th>}
            {cols.map(c => (
              <th key={c.key} style={{ width: c.width }} className={cn('whitespace-nowrap border-b border-border bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500', c.num ? 'text-right' : 'text-left', c.sortable !== false && 'cursor-pointer select-none hover:text-slate-800')}
                onClick={() => c.sortable !== false && setSort(s => s?.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.num ? 'desc' : 'asc' })}>
                {c.label}{sort?.key === c.key && <span className="ml-1">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
              </th>))}
          </tr></thead>
          <tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5">
            {view.map(r => (
              <tr key={rowKey(r)} className={cn('hover:bg-slate-50', sel.has(rowKey(r)) && 'bg-blue-50/60', rowClass?.(r))}>
                {selectable && <td><input type="checkbox" checked={sel.has(rowKey(r))} onChange={e => { const s = new Set(sel); e.target.checked ? s.add(rowKey(r)) : s.delete(rowKey(r)); setSelection(s); }} aria-label="Select row" /></td>}
                {cols.map(c => <td key={c.key} className={cn(c.num && 'num', 'whitespace-nowrap')}>{c.render ? c.render(r) : (typeof val(c, r) === 'number' ? Number(val(c, r)).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : val(c, r) ?? '—')}</td>)}
              </tr>))}
            {!view.length && <tr><td colSpan={cols.length + (selectable ? 1 : 0)} className="py-10 text-center text-muted">No rows match.</td></tr>}
          </tbody>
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
    </div>
  );
}
