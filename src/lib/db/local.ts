import fs from 'node:fs';
import path from 'node:path';
import type { Db, Tx } from './types';

/**
 * LOCAL DEVELOPMENT ONLY (PARAGE_LOCAL_DB=1, never in production).
 * Runs the real migrations on an embedded Postgres (PGlite) persisted in ./.local-db so the whole app can be
 * tried — with your real workbook data — before a Supabase project is connected.
 */
const g = globalThis as unknown as { __localDb?: Promise<Db> };

export function getLocalDb(): Promise<Db> {
  if (process.env.NODE_ENV === 'production') throw new Error('Local database mode is disabled in production');
  return (g.__localDb ??= (async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = path.resolve(process.cwd(), '.local-db');
    const raw = new PGlite(dir);
    await raw.waitReady;
    // tiny migration tracker so new migration files apply to an existing local database
    await raw.exec(`create table if not exists _migrations (name text primary key)`);
    const mig = path.resolve(process.cwd(), 'supabase/migrations');
    const hasProducts = !!(await raw.query(`select to_regclass('public.products') as t`)).rows[0]?.['t' as never];
    for (const f of fs.readdirSync(mig).filter(f => f.endsWith('.sql')).sort()) {
      const done = (await raw.query(`select 1 from _migrations where name = $1`, [f])).rows.length > 0;
      if (done) continue;
      if (!(f.startsWith('0001') && hasProducts)) await raw.exec(fs.readFileSync(path.join(mig, f), 'utf8'));
      await raw.query(`insert into _migrations(name) values ($1)`, [f]);
    }
    const db: Db = {
      async query(text, params = []) { return (await raw.query(text, params as any[])).rows as any[]; },
      async tx(actor, fn) {
        return raw.transaction(async t => {
          if (actor) await t.query(`select set_config('app.actor', $1, true)`, [actor]);
          const tx: Tx = { query: async (text, params = []) => (await t.query(text, params as any[])).rows as any[] };
          return fn(tx);
        });
      },
    };
    return db;
  })());
}
