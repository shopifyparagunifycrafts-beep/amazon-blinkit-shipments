'use client';
import { DataTable } from '@/components/data-table';
import { Badge } from '@/components/ui';
import { ALERT_LABEL } from '@/lib/alert-labels';

export type AlertRow = { kind: string; severity: string; ro: string; sku: string; warehouse: string; message: string };
const SEV = { high: 'red', medium: 'amber', low: 'blue' } as const;

export function AlertsTable({ rows, initialKind }: { rows: AlertRow[]; initialKind?: string }) {
  return (
    <DataTable rows={rows} rowKey={(r) => r.kind + r.ro + r.sku + r.message} csvName="blinkit-alerts" viewScope="blinkit-alerts" searchPlaceholder="Search SKU, STO, warehouse…" pageSize={100} initialFilters={initialKind ? { kind: ALERT_LABEL[initialKind] ?? initialKind } : undefined}
      cols={[
        { key: 'severity', label: 'Severity', filter: true, render: r => <Badge tone={SEV[r.severity as keyof typeof SEV] ?? 'gray'}>{r.severity}</Badge> },
        { key: 'kind', label: 'Alert', filter: true, value: r => ALERT_LABEL[r.kind] ?? r.kind },
        { key: 'sku', label: 'SKU' }, { key: 'ro', label: 'STO' }, { key: 'warehouse', label: 'Warehouse', filter: true },
        { key: 'message', label: 'Detail', render: r => <span className="whitespace-normal">{r.message}</span> },
      ]} />
  );
}

export type FlowRow = { id: string; warehouse: string; sku: string; pending: number; requirement: number; dispatched: number; inTransit: number; stale: number; received: number; short: number };
export function FlowsTable({ rows }: { rows: FlowRow[] }) {
  return (
    <DataTable rows={rows} rowKey={r => r.id} csvName="blinkit-warehouse-flows" viewScope="blinkit-flows" searchPlaceholder="Search SKU…" pageSize={100}
      cols={[
        { key: 'warehouse', label: 'Warehouse', filter: true }, { key: 'sku', label: 'SKU' },
        { key: 'requirement', label: 'Current requirement', num: true, total: true }, { key: 'pending', label: 'Pending STO', num: true, total: true }, { key: 'dispatched', label: 'Dispatched (all)', num: true, total: true },
        { key: 'inTransit', label: 'In transit', num: true, total: true }, { key: 'stale', label: 'Dispatched, long overdue', num: true, total: true }, { key: 'received', label: 'Received', num: true, total: true }, { key: 'short', label: 'Short', num: true, total: true },
      ]} />
  );
}
