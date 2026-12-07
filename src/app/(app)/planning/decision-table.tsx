'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DataTable, type Col } from '@/components/data-table';
import { Badge, Notice, PRIORITY_TONE, StatusBadge, btnCls, inputCls } from '@/components/ui';
import { TraceButton } from '@/components/trace-dialog';
import { fmt, money } from '@/lib/cn';
import type { DecisionRow } from '@/lib/services/planning';
import { bulkDecideAction, createOrdersAction, decideAction, traceAction } from './actions';

type Edit = { qty: string; remarks: string };

export function DecisionTable({ rows, canApprove, canOrder }: { rows: DecisionRow[]; canApprove: boolean; canOrder: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [expected, setExpected] = useState('');
  const get = (r: DecisionRow): Edit => edits[r.recommendationId] ?? { qty: String(r.approvedQty ?? r.recommendedQty), remarks: r.remarks ?? '' };
  const set = (r: DecisionRow, p: Partial<Edit>) => setEdits(e => ({ ...e, [r.recommendationId]: { ...get(r), ...p } }));

  const run = (fn: () => Promise<{ ok: true; data?: any } | { ok: false; error: string }>, ok: (d: any) => string) => start(async () => {
    const r = await fn();
    if (r.ok) { setMsg({ tone: 'green', text: ok((r as any).data) }); setEdits({}); router.refresh(); } else setMsg({ tone: 'red', text: r.error });
  });
  const one = (r: DecisionRow, status: 'approved' | 'held' | 'excluded' | 'pending') => {
    const e = get(r);
    run(() => decideAction({ recommendationId: r.recommendationId, status, approvedQty: status === 'approved' ? Number(e.qty) : null, remarks: e.remarks || null }), () => `${r.sku}: ${status}`);
  };
  const byId = new Map(rows.map(r => [r.recommendationId, r]));
  const selRows = sel.map(i => byId.get(i)!).filter(Boolean);
  const orderable = selRows.filter(r => r.status === 'approved' && !r.ordered && r.decisionId && (r.approvedQty ?? 0) > 0);

  const cols: Col<DecisionRow>[] = [
    { key: 'sku', label: 'SKU', render: r => <span className="font-medium">{r.sku}{!r.stockRecorded && <span title="No finished-goods stock recorded — treated as zero" className="ml-1 text-amber-600">⚠</span>}</span> },
    { key: 'name', label: 'Name', render: r => <span className="block max-w-48 truncate" title={r.name ?? ''}>{r.name ?? '—'}</span> },
    { key: 'priority', label: 'Priority', filter: true, render: r => <Badge tone={PRIORITY_TONE[r.priority]}>{r.priority}</Badge> },
    { key: 'sourcing', label: 'Source', filter: true },
    { key: 'netAvailable', label: 'Net available', num: true },
    { key: 'projectedDemand', label: 'Demand', num: true },
    { key: 'netRequirement', label: 'Net req', num: true },
    { key: 'recommendedQty', label: 'System rec.', num: true, render: r => <b>{fmt(r.recommendedQty)}</b> },
    { key: 'estValue', label: 'Est. value', num: true, render: r => money(r.estValue) },
    { key: 'status', label: 'Decision', filter: true, render: r => <span className="flex items-center gap-1"><StatusBadge s={r.status} />{r.ordered && <Badge tone="violet">on order</Badge>}</span> },
    { key: 'qty', label: 'Approved qty', sortable: false, value: r => r.approvedQty ?? '', render: r => {
      const e = get(r), n = Number(e.qty);
      const off = r.boxQty > 1 && Number.isFinite(n) && n % r.boxQty !== 0;
      return canApprove && !r.ordered
        ? <span className="flex items-center gap-1"><input className={`${inputCls} w-24 text-right`} inputMode="numeric" value={e.qty} onChange={ev => set(r, { qty: ev.target.value.replace(/[^\d]/g, '') })} aria-label={`Approved qty ${r.sku}`} />{off && <span title={`Not a multiple of the box quantity (${r.boxQty})`} className="text-amber-600">⚠</span>}</span>
        : <span className="num">{fmt(r.approvedQty)}</span>;
    } },
    { key: 'remarks', label: 'Remarks', sortable: false, render: r => canApprove && !r.ordered ? <input className={`${inputCls} w-44`} value={get(r).remarks} onChange={ev => set(r, { remarks: ev.target.value })} placeholder="Remarks" aria-label={`Remarks ${r.sku}`} /> : <span>{r.remarks ?? ''}</span> },
    { key: 'act', label: '', sortable: false, render: r => canApprove && !r.ordered ? (
      <span className="flex gap-1">
        <button type="button" className={btnCls('primary')} disabled={pending} onClick={() => one(r, 'approved')}>Approve</button>
        <button type="button" className={btnCls()} disabled={pending} onClick={() => one(r, 'held')}>Hold</button>
        <button type="button" className={btnCls()} disabled={pending} onClick={() => one(r, 'excluded')}>Exclude</button>
      </span>) : null },
    { key: 'trace', label: '', sortable: false, render: r => <TraceButton load={() => traceAction('frozen', r.recommendationId)} /> },
  ];

  return (
    <>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <DataTable rows={rows} cols={cols} rowKey={r => r.recommendationId} selectable onSelectionChange={setSel} csvName="planning-decisions" searchPlaceholder="Search SKU or name…" pageSize={50}
        toolbar={canApprove ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={btnCls('primary')} disabled={pending || !sel.length} onClick={() => run(() => bulkDecideAction(sel, 'approved'), d => `Approved ${d.done} at the system quantity${d.skipped ? ` (${d.skipped} already on an order, skipped)` : ''}`)}>Approve selected</button>
            <button type="button" className={btnCls()} disabled={pending || !sel.length} onClick={() => run(() => bulkDecideAction(sel, 'held'), d => `Held ${d.done}`)}>Hold</button>
            <button type="button" className={btnCls()} disabled={pending || !sel.length} onClick={() => run(() => bulkDecideAction(sel, 'excluded'), d => `Excluded ${d.done}`)}>Exclude</button>
            {canOrder && <>
              <input type="date" className={inputCls} value={expected} onChange={e => setExpected(e.target.value)} aria-label="Expected date" title="Expected completion / delivery date" />
              <button type="button" className={btnCls('danger')} disabled={pending || !orderable.length}
                onClick={() => { if (confirm(`Create manufacturing / purchase order(s) for ${orderable.length} approved SKUs (${fmt(orderable.reduce((a, r) => a + (r.approvedQty ?? 0), 0))} units)?`)) run(() => createOrdersAction(orderable.map(r => r.decisionId!), { expectedDate: expected || null }), d => `Created ${d.map((x: any) => x.number).join(', ')}`); }}>
                Generate order ({orderable.length})
              </button></>}
          </span>) : null} />
    </>
  );
}
