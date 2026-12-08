'use client';
import { DataTable } from '@/components/data-table';

export type FbaRow = { date: string; sku: string; fc: string; inTransit: number; ending: number; excluded: boolean };
export function FbaTable({ rows }: { rows: FbaRow[] }) {
  return (
    <DataTable rows={rows} rowKey={r => r.sku + r.fc} csvName="amazon-fba" viewScope="amazon-fba" searchPlaceholder="Search SKU…" pageSize={100}
      cols={[{ key: 'sku', label: 'SKU' }, { key: 'fc', label: 'FC', filter: true }, { key: 'inTransit', label: 'In transit between FC', num: true, total: true }, { key: 'ending', label: 'Ending balance', num: true, total: true },
        { key: 'excluded', label: 'Excluded from sellable', value: r => (r.excluded ? 'Yes' : 'No'), filter: true }, { key: 'date', label: 'Snapshot' }]} />
  );
}
