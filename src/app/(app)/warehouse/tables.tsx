'use client';
import Link from 'next/link';
import { DataTable } from '@/components/data-table';
import { Badge } from '@/components/ui';
import type { FactoryRow } from '@/lib/services/warehouse';
import type { CombinedRow } from '@/lib/a88-match';

export function FactoryTable({ rows }: { rows: FactoryRow[] }) {
  return (
    <DataTable rows={rows} rowKey={r => r.id} csvName="factory-stock" searchPlaceholder="Search SKU or name…" pageSize={100} initialSort={{ key: 'onHand', dir: 'desc' }}
      cols={[
        { key: 'sku', label: 'SKU', render: r => <Link className="font-medium text-brand hover:underline" href={`/sku-master/${r.id}`}>{r.sku}</Link> },
        { key: 'name', label: 'Name', render: r => <span className="block max-w-64 truncate" title={r.name ?? ''}>{r.name ?? '—'}</span> },
        { key: 'onHand', label: 'On hand', num: true }, { key: 'reserved', label: 'Reserved', num: true }, { key: 'available', label: 'Available', num: true },
        { key: 'box', label: 'Box qty', num: true },
        { key: 'recorded', label: 'Stock record', value: r => (r.recorded ? 'Recorded' : 'None'), filter: true, render: r => (r.recorded ? <span>Recorded</span> : <Badge tone="amber">none — counted as 0</Badge>) },
        { key: 'low', label: 'Below minimum', value: r => (r.minStock != null && r.available < r.minStock ? 'Yes' : 'No'), filter: true },
        { key: 'lastMove', label: 'Last movement' },
      ]} />
  );
}

export function A88Table({ rows }: { rows: CombinedRow[] }) {
  return <DataTable rows={rows} rowKey={r => r.key} csvName="a88-stock" searchPlaceholder="Search our SKU, A-88 SKU or name…" pageSize={100} initialSort={{ key: 'total', dir: 'desc' }}
    cols={[
      { key: 'sku', label: 'Our SKU', value: r => r.sku ?? '', render: r => (r.sku ? <span className="font-medium">{r.sku}</span> : <Badge tone="amber">not matched</Badge>) },
      { key: 'a88', label: 'A-88 SKU', render: r => <span className="block max-w-48 truncate" title={r.a88}>{r.a88}</span> },
      { key: 'name', label: 'A-88 name', render: r => <span className="block max-w-40 truncate" title={r.name ?? ''}>{r.name ?? '—'}</span> },
      { key: 'amazon', label: 'Amazon', num: true, total: true }, { key: 'blinkit', label: 'Blinkit', num: true, total: true }, { key: 'loose', label: 'Loose', num: true, total: true },
      { key: 'total', label: 'A-88 total', num: true, total: true }, { key: 'a16', label: 'A-16', num: true, total: true }, { key: 'both', label: 'A-16 + A-88', num: true, total: true },
    ]} />;
}

export type FbaSum = { id: string; sku: string; total: number; sellable: number; inTransit: number; date: string };
export function FbaSummaryTable({ rows }: { rows: FbaSum[] }) {
  return <DataTable rows={rows} rowKey={r => r.id} csvName="fba-stock" searchPlaceholder="Search SKU…" pageSize={100} cols={[{ key: 'sku', label: 'SKU' }, { key: 'total', label: 'FBA total', num: true }, { key: 'sellable', label: 'Sellable', num: true }, { key: 'inTransit', label: 'In transit between FCs', num: true }, { key: 'date', label: 'Snapshot' }]} />;
}
