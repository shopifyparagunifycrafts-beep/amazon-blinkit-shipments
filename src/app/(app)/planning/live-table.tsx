'use client';
import { DataTable, type Col } from '@/components/data-table';
import { Badge, PRIORITY_TONE } from '@/components/ui';
import { TraceButton } from '@/components/trace-dialog';
import { fmt } from '@/lib/cn';
import { traceAction } from './actions';

export interface LiveRow {
  id: string; sku: string; name: string | null; upc: string | null; priority: string; overstock: boolean; stockRecorded: boolean; sourcing: string;
  fg: number; reserved: number; incoming: number; netAvailable: number; amazon: number; blinkit: number; other: number; gross: number; projected: number; safety: number; netReq: number;
  recommended: number; purchase: number; manufacture: number; velocity: number; leadTime: number; amazonWhy: string;
}

export function LiveTable({ rows, initialPriority, initialQuery }: { rows: LiveRow[]; initialPriority?: string; initialQuery?: string }) {
  const cols: Col<LiveRow>[] = [
    { key: 'sku', label: 'SKU', render: r => <span className="font-medium">{r.sku}{!r.stockRecorded && <span title="No finished-goods stock recorded for this SKU — treated as zero" className="ml-1 text-amber-600">⚠</span>}</span> },
    { key: 'name', label: 'Name', render: r => <span className="block max-w-56 truncate" title={r.name ?? ''}>{r.name ?? '—'}</span> },
    { key: 'upc', label: 'UPC' },
    { key: 'fg', label: 'FG stock', num: true },
    { key: 'reserved', label: 'Reserved', num: true },
    { key: 'incoming', label: 'Incoming', num: true },
    { key: 'netAvailable', label: 'Net available', num: true },
    { key: 'amazon', label: 'Amazon req', num: true, render: r => <>{fmt(r.amazon)}{r.amazonWhy && <span className="block max-w-40 truncate text-[10px] font-normal text-muted" title={r.amazonWhy}>{r.amazonWhy}</span>}</> },
    { key: 'blinkit', label: 'Blinkit req', num: true },
    { key: 'other', label: 'Other', num: true },
    { key: 'gross', label: 'Gross req', num: true },
    { key: 'velocity', label: 'Daily demand', num: true, render: r => fmt(r.velocity, 2) },
    { key: 'projected', label: 'Projected demand', num: true },
    { key: 'safety', label: 'Safety', num: true },
    { key: 'netReq', label: 'Net req', num: true },
    { key: 'recommended', label: 'Recommended', num: true, render: r => <b>{fmt(r.recommended)}</b> },
    { key: 'manufacture', label: 'Manufacture', num: true },
    { key: 'purchase', label: 'Purchase', num: true },
    { key: 'priority', label: 'Priority', filter: true, render: r => <Badge tone={PRIORITY_TONE[r.priority]}>{r.priority}</Badge> },
    { key: 'overstock', label: 'Overstock', value: r => (r.overstock ? 'Yes' : 'No'), filter: true },
    { key: 'trace', label: '', sortable: false, render: r => <TraceButton load={() => traceAction('live', r.id)} /> },
  ];
  return <DataTable rows={rows} cols={cols} rowKey={r => r.id} csvName="planning-live" searchPlaceholder="Search SKU, name, UPC…"
    initialFilters={initialPriority ? { priority: initialPriority } : undefined} initialQuery={initialQuery} initialSort={{ key: 'recommended', dir: 'desc' }} />;
}
