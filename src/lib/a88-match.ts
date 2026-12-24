/**
 * Matching A-88 ERP SKU codes to the names used in this app. The user writes "A-88 calls it X, we call it Y" once, and the
 * A-88 stock is then shown (and added up) under our name. One A-88 piece counts as one of our pieces.
 */
export interface A88Link { a88: string; productId: string; sku: string }
export interface OurSku { id: string; sku: string }

export const a88Key = (s: string) => s.trim().toUpperCase();
const loose = (s: string) => a88Key(s).replace(/\([^)]*\)|\[[^\]]*\]/g, '').trim().replace(/[-_ ]FG$/, '').replace(/\s+/g, '');

/** Which of our SKUs an A-88 code belongs to: the saved match first, otherwise a SKU written exactly the same way. */
export function resolver<T extends OurSku>(links: A88Link[], ours: T[]) {
  const linked = new Map(links.map(l => [a88Key(l.a88), l.productId]));
  const byId = new Map(ours.map(p => [p.id, p]));
  const bySku = new Map(ours.map(p => [a88Key(p.sku), p]));
  return (a88Sku: string): { product: T | null; how: 'saved' | 'same' | 'none' } => {
    const saved = byId.get(linked.get(a88Key(a88Sku)) ?? '');
    if (saved) return { product: saved, how: 'saved' };
    const same = bySku.get(a88Key(a88Sku));
    return same ? { product: same, how: 'same' } : { product: null, how: 'none' };
  };
}

/** A likely match (brackets, "-FG" and spaces ignored). Offered to the user, never applied by itself. Null when two SKUs fit. */
export function suggester(ours: OurSku[]) {
  const m = new Map<string, string | null>();
  for (const p of ours) { const k = loose(p.sku); if (k) m.set(k, m.has(k) ? null : p.sku); }
  return (a88Sku: string) => m.get(loose(a88Sku)) ?? null;
}

/** Two columns pasted from Excel (tab), or "A88,OURS" / "A88=OURS": one match per line. */
export function parsePairs(text: string): { pairs: { a88: string; sku: string }[]; bad: string[] } {
  const pairs: { a88: string; sku: string }[] = []; const bad: string[] = [];
  text.split(/\r?\n/).filter(l => l.trim()).forEach((line, i) => {
    const sep = line.includes('\t') ? '\t' : line.includes('=') ? '=' : ',';
    const [a88 = '', sku = ''] = line.split(sep).map(c => c.trim());
    if (i === 0 && /sku|a-?88 name/i.test(a88) && /sku|name/i.test(sku)) return;   // heading row
    if (a88 && sku) pairs.push({ a88, sku }); else bad.push(line.trim());
  });
  return { pairs, bad };
}

export interface A88StockLine { sku: string; name: string | null; amazon: number; blinkit: number; loose: number; total: number }
export interface CombinedRow { key: string; sku: string | null; a88: string; name: string | null; amazon: number; blinkit: number; loose: number; total: number; a16: number; both: number }

/** A-88 stock added up under our SKU names, next to what A-16 holds. Unmatched A-88 codes stay as their own rows. */
export function combineA88(stock: A88StockLine[], links: A88Link[], ours: (OurSku & { onHand: number })[]): CombinedRow[] {
  const find = resolver(links, ours);
  const out = new Map<string, CombinedRow>();
  for (const s of stock) {
    const { product } = find(s.sku);
    const key = product?.id ?? `a88:${s.sku}`;
    const r = out.get(key) ?? { key, sku: product?.sku ?? null, a88: '', name: s.name, amazon: 0, blinkit: 0, loose: 0, total: 0, a16: product?.onHand ?? 0, both: product?.onHand ?? 0 };
    r.a88 = r.a88 ? `${r.a88}, ${s.sku}` : s.sku;
    r.amazon += s.amazon; r.blinkit += s.blinkit; r.loose += s.loose; r.total += s.total; r.both += s.total;
    out.set(key, r);
  }
  return [...out.values()];
}
