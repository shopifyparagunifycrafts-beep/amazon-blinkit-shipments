'use client';
import Link from 'next/link';
import { DataTable } from '@/components/data-table';
import { Badge } from '@/components/ui';
import type { FactoryRow } from '@/lib/services/warehouse';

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

export type FbaSum = { id: string; sku: string; total: number; sellable: number; inTransit: number; date: string };
export function FbaSummaryTable({ rows }: { rows: FbaSum[] }) {
  return <DataTable rows={rows} rowKey={r => r.id} csvName="fba-stock" searchPlaceholder="Search SKU…" pageSize={100} cols={[{ key: 'sku', label: 'SKU' }, { key: 'total', label: 'FBA total', num: true }, { key: 'sellable', label: 'Sellable', num: true }, { key: 'inTransit', label: 'In transit between FCs', num: true }, { key: 'date', label: 'Snapshot' }]} />;
}
