'use client';
import Link from 'next/link';
import { DataTable, type Col } from '@/components/data-table';
import { Badge } from '@/components/ui';
import { fmt } from '@/lib/cn';
import type { SkuRow } from '@/lib/services/sku-master';

export function SkuTable({ rows, initialQuery }: { rows: SkuRow[]; initialQuery?: string }) {
  const cols: Col<SkuRow>[] = [
    { key: 'sku', label: 'SKU', render: r => <Link className="font-medium text-brand hover:underline" href={`/sku-master/${r.id}`}>{r.sku}</Link> },
    { key: 'name', label: 'Name', render: r => <span className="block max-w-64 truncate" title={r.name ?? ''}>{r.name ?? '—'}</span> },
    { key: 'upc', label: 'UPC' }, { key: 'asin', label: 'ASIN' }, { key: 'itemCode', label: 'Item code' }, { key: 'hsn', label: 'HSN' },
    { key: 'boxQty', label: 'Box qty', num: true }, { key: 'moq', label: 'MOQ', num: true },
    { key: 'sourcing', label: 'Sourcing', filter: true },
    { key: 'fg', label: 'FG stock', num: true, render: r => fmt(r.fg) }, { key: 'reserved', label: 'Reserved', num: true },
    { key: 'unitCost', label: 'Unit cost', num: true }, { key: 'landing', label: 'Landing', num: true }, { key: 'mrp', label: 'MRP', num: true },
    { key: 'channels', label: 'Channels', value: r => [r.amazon && 'Amazon', r.blinkit && 'Blinkit'].filter(Boolean).join(' · '), filter: true },
    { key: 'restricted', label: 'Restricted', value: r => (r.restricted ? 'Yes' : 'No'), filter: true, render: r => (r.restricted ? <Badge tone="red">restricted</Badge> : null) },
    { key: 'active', label: 'Status', value: r => (r.active ? 'Active' : 'Inactive'), filter: true },
  ];
  return <DataTable rows={rows} cols={cols} rowKey={r => r.id} csvName="sku-master" searchPlaceholder="Search SKU, name, UPC, ASIN, item code…" initialQuery={initialQuery} pageSize={50} initialFilters={{ active: 'Active' }} />;
}
