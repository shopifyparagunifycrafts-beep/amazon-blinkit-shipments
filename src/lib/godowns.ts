/**
 * The two godowns goods are dispatched from. A-16 is the stock this app keeps itself (ledger warehouse FACTORY).
 * A-88 stock is kept in the A-88 ERP: what leaves it from here is recorded in a separate ledger warehouse (A88),
 * so it never reduces the A-16 stock.
 */
export type Godown = 'A16' | 'A88';
export const GODOWNS: { id: Godown; label: string }[] = [{ id: 'A16', label: 'A-16' }, { id: 'A88', label: 'A-88' }];
export const godownOf = (v: unknown): Godown => (v === 'A88' ? 'A88' : 'A16');
export const godownLabel = (g: Godown) => (g === 'A88' ? 'A-88' : 'A-16');
/** Ledger warehouse code → the name people use. */
export const warehouseLabel = (code: string) => (code === 'FACTORY' ? 'A-16' : code === 'A88' ? 'A-88' : code);
