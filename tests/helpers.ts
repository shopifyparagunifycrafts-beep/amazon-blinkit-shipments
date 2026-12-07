import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import type { Db, Tx } from '@/lib/db/types';

/** A real Postgres (WASM) with the production migrations applied, exposed through the same Db interface. */
export async function makeTestDb(): Promise<{ db: Db; raw: PGlite }> {
  const raw = new PGlite();
  const dir = path.resolve(__dirname, '../supabase/migrations');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await raw.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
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
  return { db, raw };
}
