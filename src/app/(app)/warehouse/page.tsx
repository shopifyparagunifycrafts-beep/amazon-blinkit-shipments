import Link from 'next/link';
import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { loadSettings } from '@/lib/services/settings';
import { amazonFbaRows } from '@/lib/services/amazon';
import { warehouseFlows } from '@/lib/services/blinkit';
import { reconcile } from '@/lib/services/inventory';
import { factoryStock, ledger } from '@/lib/services/warehouse';
import { a88Stock } from '@/lib/services/a88';
import { warehouseLabel } from '@/lib/godowns';
import { listA88Links } from '@/lib/services/a88-links';
import { a88Key, combineA88, resolver, suggester } from '@/lib/a88-match';
import { SkuMatch, type MatchRow } from './match';
import { Card, Notice, PageHeader, Pager, SimpleTable, Stat, Tabs, btnCls, inputCls } from '@/components/ui';
import { fmt, today } from '@/lib/cn';
import { StockForms } from './stock-forms';
import { A88Table, FactoryTable, FbaSummaryTable } from './tables';

const one = (v: string | string[] | undefined) => { const x = Array.isArray(v) ? v[0] : v; return x && x.trim() ? x.trim() : undefined; };
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const TYPES = ['opening_balance', 'inward', 'receipt_mo', 'receipt_po', 'dispatch_out', 'adjustment', 'reserve', 'unreserve'];

export default async function Warehouse({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('warehouse', 'read');
  const sp = await searchParams;
  const tab = ['factory', 'a88', 'match', 'fba', 'blinkit', 'ledger'].includes(one(sp.tab) ?? '') ? one(sp.tab)! : 'factory';
  const canWrite = can(user, 'warehouse', 'write');
  const lf = { q: one(sp.q), type: TYPES.includes(one(sp.type) ?? '') ? one(sp.type) : undefined, from: isDate(one(sp.from)) ? one(sp.from) : undefined, to: isDate(one(sp.to)) ? one(sp.to) : undefined };
  const page = Math.max(1, Number(one(sp.page)) || 1);

  const d = await getDb().tx(null, async tx => {
    const s = await loadSettings(tx);
    const factory = tab === 'factory' || tab === 'a88' ? await factoryStock(tx) : [];
    const links = tab === 'a88' || tab === 'match' ? await listA88Links(tx) : [];
    const ours = tab === 'match' ? await tx.query<{ id: string; sku: string }>(`select id::text id, display_sku sku from products order by sku`) : [];
    const fba = tab === 'fba' ? await amazonFbaRows(tx, s) : [];
    const flows = tab === 'blinkit' ? await warehouseFlows(tx, {}, s.blinkit.staleAfterDays, today()) : [];
    const led = tab === 'ledger' ? await ledger(tx, lf, page) : null;
    const mismatch = await reconcile(tx);
    const [tot] = await tx.query<any>(`select coalesce(sum(b.qty_on_hand),0)::int on_hand, coalesce(sum(b.qty_reserved),0)::int reserved, count(*) filter (where b.qty_on_hand > 0)::int skus from inventory_balances b join warehouses w on w.id=b.warehouse_id and w.code='FACTORY'`);
    const [n] = await tx.query<any>(`select count(*)::int n from products where active`);
    const sent = tab === 'a88' ? await tx.query<{ id: string; productId: string; at: string; sku: string; qty: number; remarks: string | null }>(`select t.id::text id, p.id::text "productId", t.occurred_at::date::text at, p.display_sku sku, t.qty_delta qty, t.remarks
        from inventory_transactions t join warehouses w on w.id = t.warehouse_id and w.code = 'A88' join products p on p.id = t.product_id order by t.id desc limit 300`) : [];
    return { factory, fba, flows, led, mismatch, tot, n: n.n, sent, links, ours };
  });
  const a88 = tab === 'a88' || tab === 'match' ? await a88Stock() : null;   // another database over the network: kept outside the transaction
  const stock = a88?.state === 'ok' ? a88.rows : [];
  const combined = tab === 'a88' ? combineA88(stock, d.links, d.factory) : [];
  const a88Names = new Map<string, string[]>();   // our product → the codes A-88 uses for it
  for (const l of d.links) a88Names.set(l.productId, [...(a88Names.get(l.productId) ?? []), l.a88]);
  let matchRows: MatchRow[] = [];
  if (tab === 'match') {
    const find = resolver(d.links, d.ours); const suggest = suggester(d.ours);
    const codes = new Map<string, (typeof stock)[number] | undefined>(stock.map(r => [a88Key(r.sku), r]));
    for (const l of d.links) if (!codes.has(l.a88)) codes.set(l.a88, undefined);   // saved matches A-88 did not send
    matchRows = [...codes].map(([code, r]) => {
      const a = r?.sku ?? code; const m = find(a);
      return { a88: a, name: r?.name ?? null, qty: r?.total ?? null, sku: m.product?.sku ?? '', status: m.how === 'saved' ? 'Matched' : m.how === 'same' ? 'Same name' : 'Not matched', suggestion: m.how === 'none' ? suggest(a) : null };
    });
  }
  const unmatched = combined.filter(r => !r.sku).length;
  const codesFor = new Map(combined.map(r => [r.key, r.a88]));   // includes codes spelled exactly like our SKU
  const fbaSum = Object.values(d.fba.reduce<Record<string, any>>((m, r) => { const x = (m[r.sku] ??= { id: r.sku, sku: r.sku, total: 0, sellable: 0, inTransit: 0, date: r.date }); x.total += r.inTransit + r.ending; x.inTransit += r.inTransit; if (!r.excluded) x.sellable += r.inTransit + r.ending; return m; }, {}));
  const byWh = Object.values(d.flows.reduce<Record<string, any>>((m, r: any) => { const x = (m[r.warehouse_id] ??= { id: r.warehouse_id, name: r.warehouse, skus: 0, req: 0, pending: 0, transit: 0, stale: 0, received: 0 }); x.skus++; x.req += r.current_requirement; x.pending += r.pending_sto; x.transit += r.in_transit; x.stale += r.stale_dispatched; x.received += r.received; return m; }, {})) as any[];
  const qs = (o: Record<string, string | number | undefined>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries({ tab, ...lf, ...o })) if (v !== undefined && v !== '') p.set(k, String(v)); return '/warehouse?' + p; };
  const noRecord = d.n - d.factory.filter(r => r.recorded).length;

  return (
    <>
      <PageHeader title="Warehouse Stock" sub="Planning treats only the A-16 godown stock as available · A-88, Amazon FBA and Blinkit stock are shown separately and never mixed in" />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="A-16 on hand" value={fmt(d.tot?.on_hand ?? 0)} sub={`${fmt(d.tot?.skus ?? 0)} SKUs with stock`} />
        <Stat label="Reserved" value={fmt(d.tot?.reserved ?? 0)} />
        <Stat label="Available" value={fmt((d.tot?.on_hand ?? 0) - (d.tot?.reserved ?? 0))} />
        <Stat label="Ledger check" value={d.mismatch.length ? `${d.mismatch.length} mismatches` : 'Balanced'} tone={d.mismatch.length ? 'red' : 'green'} sub="stock balances vs. movements" />
      </div>
      {d.mismatch.length > 0 && <Notice tone="red">Stock balances do not match the movement ledger for: {d.mismatch.slice(0, 5).map(m => m.sku).join(', ')}. Do not trust these figures until this is investigated.</Notice>}
      <Tabs active={tab} tabs={[{ id: 'factory', label: 'A-16 stock', href: '/warehouse' }, { id: 'a88', label: 'A-88 stock', href: '/warehouse?tab=a88' }, { id: 'match', label: 'SKU matching', href: '/warehouse?tab=match' }, { id: 'fba', label: 'Amazon FBA', href: '/warehouse?tab=fba' }, { id: 'blinkit', label: 'Blinkit warehouses', href: '/warehouse?tab=blinkit' }, { id: 'ledger', label: 'Movement ledger', href: '/warehouse?tab=ledger' }]} />

      {tab === 'factory' && (
        <>
          {noRecord > 0 && <Notice tone="amber"><b>{fmt(noRecord)}</b> active SKUs have no stock record yet and are treated as 0 in planning. Set their opening stock below, or in bulk through <Link className="underline" href="/sku-master/import">SKU Master import</Link> (column “FG Stock (set to)”).</Notice>}
          {canWrite && <StockForms skus={d.factory.map(r => r.sku)} />}
          <FactoryTable rows={d.factory} />
        </>
      )}
      {tab === 'a88' && a88 && (
        <>
          {a88.state === 'off' && <Notice tone="amber">A-88 ERP is not connected yet, so its stock cannot be shown here. Add <b>A88_SUPABASE_URL</b> and <b>A88_SUPABASE_KEY</b> in the server settings.</Notice>}
          {a88.state === 'error' && <Notice tone="red">{a88.message}</Notice>}
          {a88.state === 'ok' && <>
            <p className="mb-2 text-xs text-muted">Live from the A-88 ERP (read only), added up under our SKU names. Dispatches made here are <b>not</b> written into it — enter them there from the list below.</p>
            {unmatched > 0 && <Notice tone="amber"><b>{fmt(unmatched)}</b> A-88 SKUs are not matched to our SKU yet. <Link className="underline" href="/warehouse?tab=match">Match them</Link></Notice>}
            <A88Table rows={combined} />
          </>}
          <Card title="Sent from A-88, as recorded in this app" className="mt-4">
            <p className="mb-2 text-xs text-muted">Latest 300 entries. A minus is goods going out; a plus is a cancel or return coming back.</p>
            <SimpleTable head={[{ label: 'Date' }, { label: 'SKU' }, { label: 'A-88 SKU' }, { label: 'Change', num: true }, { label: 'Note' }]} empty={d.sent.length ? undefined : 'Nothing has been dispatched from A-88 here yet.'}>
              {d.sent.map(m => <tr key={m.id}><td className="whitespace-nowrap">{m.at}</td><td className="font-medium">{m.sku}</td><td>{codesFor.get(m.productId) ?? a88Names.get(m.productId)?.join(', ') ?? '—'}</td><td className={`num ${m.qty < 0 ? 'text-red-600' : ''}`}>{m.qty > 0 ? '+' : ''}{fmt(m.qty)}</td><td>{m.remarks ?? ''}</td></tr>)}
            </SimpleTable>
          </Card>
        </>
      )}
      {tab === 'match' && a88 && (
        <>
          <p className="mb-2 text-xs text-muted">Write which of our SKUs each A-88 SKU is. A-88 stock is then shown under our name. One A-88 piece counts as one of our pieces.</p>
          {a88.state === 'off' && <Notice tone="amber">A-88 ERP is not connected yet, so its SKU list cannot be shown. You can still add matches by typing or pasting them.</Notice>}
          {a88.state === 'error' && <Notice tone="red">{a88.message}</Notice>}
          <SkuMatch rows={matchRows} skus={d.ours.map(p => p.sku)} canWrite={canWrite} />
        </>
      )}
      {tab === 'fba' && <><p className="mb-2 text-xs text-muted">Latest FBA snapshot. “Sellable” leaves out the fulfilment centres excluded in Settings.</p><FbaSummaryTable rows={fbaSum} /></>}
      {tab === 'blinkit' && (
        <>
          <Notice tone="blue">The source files hold Blinkit transfer orders, not Blinkit shelf stock — so this shows what is owed, on the road and delivered per warehouse, not stock held there.</Notice>
          <Card><SimpleTable head={[{ label: 'Warehouse' }, { label: 'SKUs', num: true }, { label: 'Current requirement', num: true }, { label: 'Pending STO', num: true }, { label: 'In transit', num: true }, { label: 'Dispatched, long overdue', num: true }, { label: 'Received', num: true }]} empty={byWh.length ? undefined : 'No Blinkit warehouses yet.'}>
            {byWh.sort((a, b) => b.req - a.req).map(w => <tr key={w.id}><td><Link className="text-brand hover:underline" href={`/blinkit?tab=warehouse&wh=${w.id}`}>{w.name}</Link></td><td className="num">{fmt(w.skus)}</td><td className="num">{fmt(w.req)}</td><td className="num">{fmt(w.pending)}</td><td className="num">{fmt(w.transit)}</td><td className="num">{fmt(w.stale)}</td><td className="num">{fmt(w.received)}</td></tr>)}
          </SimpleTable></Card>
        </>
      )}
      {tab === 'ledger' && d.led && (
        <>
          <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
            <input type="hidden" name="tab" value="ledger" />
            <input name="q" defaultValue={lf.q} placeholder="Search SKU or note…" className={`${inputCls} w-64`} />
            <select name="type" defaultValue={lf.type ?? ''} className={inputCls}><option value="">All types</option>{TYPES.map(t => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select>
            <label className="flex items-center gap-1 text-xs text-muted">from <input type="date" name="from" defaultValue={lf.from} className={inputCls} /></label>
            <label className="flex items-center gap-1 text-xs text-muted">to <input type="date" name="to" defaultValue={lf.to} className={inputCls} /></label>
            <button className={btnCls('primary')} type="submit">Filter</button><Link className={btnCls('ghost')} href="/warehouse?tab=ledger">Clear</Link>
          </form>
          <div className="rounded-lg border border-border bg-panel">
            <SimpleTable head={[{ label: 'When' }, { label: 'SKU' }, { label: 'Godown' }, { label: 'Type' }, { label: 'Change', num: true }, { label: 'Reserved', num: true }, { label: 'Source' }, { label: 'Note' }, { label: 'By' }]} empty={d.led.rows.length ? undefined : 'No movements match.'}>
              {d.led.rows.map((m: any) => <tr key={m.id}><td className="whitespace-nowrap">{String(m.at).slice(0, 16)}</td><td className="font-medium">{m.sku}</td><td>{warehouseLabel(m.wh)}</td><td>{m.type.replace('_', ' ')}</td><td className={`num ${m.qty_delta < 0 ? 'text-red-600' : ''}`}>{m.qty_delta ? (m.qty_delta > 0 ? '+' : '') + fmt(m.qty_delta) : ''}</td><td className="num">{m.reserved_delta ? fmt(m.reserved_delta) : ''}</td><td>{m.ref_type ?? ''}</td><td className="max-w-80 truncate" title={m.remarks ?? ''}>{m.remarks ?? ''}</td><td>{m.by ?? ''}</td></tr>)}
            </SimpleTable>
            <Pager page={page} pages={d.led.pages} total={d.led.total} makeHref={p => qs({ page: p })} />
          </div>
        </>
      )}
    </>
  );
}
