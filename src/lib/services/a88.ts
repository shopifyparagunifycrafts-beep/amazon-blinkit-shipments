/**
 * Read-only view of the A-88 godown's finished goods, which live in the A-88 ERP (its own Supabase database).
 * Nothing here writes to it. Needs A88_SUPABASE_URL and A88_SUPABASE_KEY on the server; without them the screen says so.
 */
export interface A88Row { sku: string; name: string | null; amazon: number; blinkit: number; loose: number; total: number }
export type A88Stock = { state: 'off' } | { state: 'error'; message: string } | { state: 'ok'; rows: A88Row[] };

interface Line { sku: string; name: string | null; bin_code: string | null; qty_on_hand: number | string | null }
const PAGE = 1000;

export async function a88Stock(env: Record<string, string | undefined> = process.env, fetcher: typeof fetch = fetch): Promise<A88Stock> {
  const url = env.A88_SUPABASE_URL?.trim().replace(/\/+$/, ''); const key = env.A88_SUPABASE_KEY?.trim();
  if (!url || !key) return { state: 'off' };
  try {
    const lines: Line[] = [];
    for (let offset = 0; offset < 100 * PAGE; offset += PAGE) {
      const res = await fetcher(`${url}/rest/v1/stock_on_hand?select=sku,name,bin_code,qty_on_hand&type=eq.FG&warehouse_code=eq.WH-A88&order=item_id,location_id,lot_id&limit=${PAGE}&offset=${offset}`,
        { headers: { apikey: key, Authorization: `Bearer ${key}` }, cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return { state: 'error', message: `The A-88 ERP refused the request (${res.status}). Check the two A88 settings on the server.` };
      const page = (await res.json()) as Line[];
      lines.push(...page);
      if (page.length < PAGE) break;
    }
    const bySku = new Map<string, A88Row>();
    for (const l of lines) {
      const r = bySku.get(l.sku) ?? { sku: l.sku, name: l.name, amazon: 0, blinkit: 0, loose: 0, total: 0 };
      const q = Number(l.qty_on_hand) || 0;
      if (l.bin_code === 'BIN-AMAZON') r.amazon += q; else if (l.bin_code === 'BIN-BLINKIT') r.blinkit += q; else r.loose += q;
      r.total += q;
      bySku.set(l.sku, r);
    }
    return { state: 'ok', rows: [...bySku.values()].sort((a, b) => a.sku.localeCompare(b.sku)) };
  } catch {
    return { state: 'error', message: 'The A-88 ERP could not be reached. Try again in a moment.' };
  }
}
