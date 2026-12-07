'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { DataTable, type Col } from '@/components/data-table';
import { Badge, Notice, StatusBadge, btnCls, inputCls } from '@/components/ui';
import type { AmazonLineRow } from '@/lib/services/amazon';
import { bulkLineStatusAction, lineStatusAction } from './actions';

export function LinesTable({ rows, canWrite, initialStatus, initialQuery }: { rows: AmazonLineRow[]; canWrite: boolean; initialStatus?: string; initialQuery?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [on, setOn] = useState(() => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10));
  const act = (id: string, to: 'dispatched' | 'delivered' | 'cancelled' | 'planned') => start(async () => {
    const r = await lineStatusAction(id, to, on); if (r.ok) { setMsg(null); router.refresh(); } else setMsg({ tone: 'red', text: r.error });
  });
  const bulk = (to: 'dispatched' | 'delivered' | 'cancelled') => {
    if (!confirm(`Mark ${sel.length} selected lines as ${to}?${to === 'dispatched' ? ' Stock leaves the factory ledger.' : ''}`)) return;
    start(async () => { const r = await bulkLineStatusAction(sel, to, on); if (r.ok) { setMsg({ tone: r.data.failed ? 'amber' : 'green', text: `${r.data.ok} updated${r.data.failed ? `, ${r.data.failed} not allowed (${r.data.firstError})` : ''}` }); router.refresh(); } else setMsg({ tone: 'red', text: r.error }); });
  };
  const cols: Col<AmazonLineRow>[] = [
    { key: 'ref', label: 'Shipment', render: r => <span className="font-medium">{r.ref}</span> },
    { key: 'apptDate', label: 'Appointment' },
    { key: 'sku', label: 'SKU', render: r => <span>{r.sku}{r.restricted && <span className="ml-1"><Badge tone="red">restricted</Badge></span>}</span> },
    { key: 'qty', label: 'Qty', num: true }, { key: 'boxes', label: 'Boxes', num: true },
    { key: 'status', label: 'Status', filter: true, render: r => <span title={r.note ?? ''}><StatusBadge s={r.status} />{r.note && <span className="ml-1 text-xs text-violet-600">⚑</span>}</span> },
    { key: 'dispatchDate', label: 'Dispatched' }, { key: 'deliveredDate', label: 'Delivered' },
    { key: 'act', label: '', sortable: false, render: r => canWrite ? (
      <span className="flex gap-1">
        {r.status === 'planned' && <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'dispatched')}>Dispatch</button>}
        {r.status === 'dispatched' && <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'delivered')}>Delivered</button>}
        {(r.status === 'planned' || r.status === 'dispatched') && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => act(r.id, 'cancelled')}>Cancel</button>}
        {r.status === 'needs_review' && <>
          <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'planned')}>Planned</button>
          <button type="button" className={btnCls()} disabled={pending} onClick={() => act(r.id, 'dispatched')}>Dispatched</button>
          <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => act(r.id, 'cancelled')}>Cancelled</button></>}
      </span>) : null },
  ];
  return (
    <>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <DataTable rows={rows} cols={cols} rowKey={r => r.id} selectable={canWrite} onSelectionChange={setSel} csvName="amazon-shipments" searchPlaceholder="Search shipment ID or SKU…" initialQuery={initialQuery}
        initialFilters={initialStatus ? { status: initialStatus } : undefined} pageSize={100}
        toolbar={canWrite ? (
          <span className="flex items-center gap-1.5">
            <input type="date" className={inputCls} value={on} onChange={e => setOn(e.target.value)} aria-label="Action date" title="Date recorded for dispatch / delivery" />
            <button type="button" className={btnCls()} disabled={pending || !sel.length} onClick={() => bulk('dispatched')}>Dispatch</button>
            <button type="button" className={btnCls()} disabled={pending || !sel.length} onClick={() => bulk('delivered')}>Delivered</button>
            <button type="button" className={btnCls('ghost')} disabled={pending || !sel.length} onClick={() => bulk('cancelled')}>Cancel</button>
          </span>) : null} />
    </>
  );
}
