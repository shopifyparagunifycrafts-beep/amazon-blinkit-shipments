/** Minimal DB surface used by every service, so the same code runs on postgres.js (prod) and PGlite (tests). */
export interface Tx {
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Tx {
  /** Runs fn in ONE transaction; `app.actor` is set so audit triggers record who did it. */
  tx<T>(actor: string | null, fn: (tx: Tx) => Promise<T>): Promise<T>;
}

/** Run one statement over many rows: the SQL reads them via `jsonb_to_recordset($1::jsonb)`. Returns all RETURNING rows. */
export async function bulk<T extends object, R = any>(tx: Tx, sql: string, rows: T[], chunk = 1000): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < rows.length; i += chunk) out.push(...(await tx.query<R>(sql, [JSON.stringify(rows.slice(i, i + chunk))])));
  return out;
}
