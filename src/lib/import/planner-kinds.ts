/** Light-weight definitions shared by the browser and the server (no Excel library in here). */
export type PlannerKind = 'sales7' | 'sales15' | 'sales30' | 'sales_all' | 'inventory' | 'shipments';

export const KIND_LABEL: Record<PlannerKind, string> = {
  sales7: 'Sales — last 7 days', sales15: 'Sales — last 15 days', sales30: 'Sales — last 30 days', sales_all: 'Sales — 7/15/30 in one file', inventory: 'Inventory (current stock)', shipments: 'Shipments',
};


export interface Mapping { sku: number | null; asin: number | null; upc: number | null; value: number | null; v7: number | null; v15: number | null; v30: number | null; transit: number | null; fc: number | null;
  ref: number | null; date: number | null; time: number | null; box: number | null }
export const MAPPING_FIELDS: { key: keyof Mapping; label: string }[] = [
  { key: 'sku', label: 'SKU' }, { key: 'asin', label: 'ASIN' }, { key: 'upc', label: 'UPC / item code' }, { key: 'value', label: 'Quantity' },
  { key: 'v7', label: 'Sales 7 days' }, { key: 'v15', label: 'Sales 15 days' }, { key: 'v30', label: 'Sales 30 days' },
  { key: 'transit', label: 'In transit (optional)' }, { key: 'fc', label: 'Warehouse / FC (optional)' },
  { key: 'ref', label: 'Shipment ID' }, { key: 'date', label: 'Appointment date' }, { key: 'time', label: 'Appointment time' }, { key: 'box', label: 'Boxes' },
];
/** Which mapping fields each kind uses (the preview only shows these). */
export const KIND_FIELDS: Record<PlannerKind, (keyof Mapping)[]> = {
  sales7: ['sku', 'asin', 'upc', 'value'], sales15: ['sku', 'asin', 'upc', 'value'], sales30: ['sku', 'asin', 'upc', 'value'],
  sales_all: ['sku', 'asin', 'upc', 'v7', 'v15', 'v30'], inventory: ['sku', 'asin', 'upc', 'value', 'transit', 'fc'], shipments: ['ref', 'sku', 'asin', 'value', 'date', 'time', 'box'],
};

