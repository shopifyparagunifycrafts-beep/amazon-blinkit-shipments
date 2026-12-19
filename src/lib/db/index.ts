import postgres from 'postgres';
import type { Db, Tx } from './types';

export type { Db, Tx } from './types';
export { bulk } from './types';

let _db: Db | null = null;

/** Our code always passes JSON as an already-serialised string (`$1::jsonb`). postgres.js would JSON-encode that string a second time, so strings go through untouched. */
const jsonText = (to: number) => ({ to, from: [114, 3802], serialize: (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x)), parse: (x: string) => JSON.parse(x) });

/**
 * For pages that only READ. Each query goes out on its own pooled connection, so independent queries can be started together with
 * Promise.all and the page waits for the slowest one instead of the sum — and there is no BEGIN / COMMIT round trip.
 * (A transaction runs its statements one after another on a single connection, so Promise.all inside `tx` gains nothing.)
 */
export function readTx(): Tx {
  return { query: (text, params) => getDb().query(text, params) };
}

/** Server-only. Uses DATABASE_URL (Supabase → Project Settings → Database → Connection string, "Transaction pooler"). */
export function getDb(): Db {
  if (_db) return _db;
  if (process.env.PARAGE_LOCAL_DB === '1' && process.env.NODE_ENV !== 'production') {
    // lazily resolved embedded database (development only)
    const lazy = (): Promise<Db> => import('./local').then(m => m.getLocalDb());
    _db = { query: async (t, p) => (await lazy()).query(t, p), tx: async (a, f) => (await lazy()).tx(a, f) };
    return _db;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. See .env.example.');
  const sql = postgres(url, { prepare: false, max: 5, idle_timeout: 20, connect_timeout: 15, types: { bigint: postgres.BigInt, jsonb: jsonText(3802), json: jsonText(114) } });
  // bigserial ids come back as bigint → convert to number-safe strings/numbers at the edge
  const conv = (rows: any[]) => rows.map(r => { for (const k in r) if (typeof r[k] === 'bigint') r[k] = Number(r[k]); return r; });
  _db = {
    async query(text, params = []) { return conv(await sql.unsafe(text, params as any[]) as any[]); },
    async tx(actor, fn) {
      return (await sql.begin(async t => {
        if (actor) await t.unsafe(`select set_config('app.actor', $1, true)`, [actor]);
        const tx: Tx = { query: async (text, params = []) => conv(await t.unsafe(text, params as any[]) as any[]) };
        return fn(tx);
      })) as any;
    },
  };
  return _db;
}
