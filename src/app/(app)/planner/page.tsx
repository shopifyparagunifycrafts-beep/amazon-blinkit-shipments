import Link from 'next/link';
import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { loadSettings } from '@/lib/services/settings';
import { lastUploads, openShipments, plannerRows, plannerSettings } from '@/lib/services/planner';
import { Card, PageHeader, SimpleTable, Stat, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { PlannerTable } from './planner-table';
import { UploadPanel, type LastUpload } from './uploads';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const num = (v: string | string[] | undefined) => { const s = one(v); const n = Number(s); return s !== undefined && s !== '' && Number.isFinite(n) && n >= 0 ? n : undefined; };

export default async function PlannerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('amazon', 'read');
  const sp = await searchParams;
  const canWrite = can(user, 'amazon', 'write');
  const opts = { w7: num(sp.w7), w15: num(sp.w15), w30: num(sp.w30), cover: num(sp.cover) };
  const d = await getDb().tx(null, async tx => {
    const base = await loadSettings(tx);
    const s = plannerSettings(base, opts);
    const [rows, ships, last] = await Promise.all([plannerRows(tx, s), openShipments(tx), lastUploads(tx)]);
    return { base, s, rows, ships, last };
  });
  const rows = d.rows.filter(r => r.daily > 0 || r.stock > 0 || r.pipeline > 0 || r.suggested > 0);
  const need = rows.filter(r => r.suggested > 0 && !r.restricted);
  const last: Record<string, LastUpload> = Object.fromEntries(d.last.map(l => [l.kind, { file: l.file_name, date: l.snapshot_date, at: l.created_at, skus: l.skus_matched }]));
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const qs = new URLSearchParams(Object.entries({ w7: opts.w7, w15: opts.w15, w30: opts.w30, cover: opts.cover }).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();

  return (
    <>
      <PageHeader title="Shipment Planner" sub="Amazon — decide how much to send, using what is selling, what is in stock, what is on the way and what is already planned"
        actions={<a className={btnCls()} href={`/api/export/planner${qs ? `?${qs}` : ''}`}>Export Excel</a>} />

      <UploadPanel last={last} canWrite={canWrite} />

      <Card className="mt-4" title="2 · How much weight to give each period">
        <form method="get" className="flex flex-wrap items-end gap-3">
          {([['w7', '7-day sales', d.base.velocity.w7], ['w15', '15-day sales', d.base.velocity.w15], ['w30', '30-day sales', d.base.velocity.w30]] as const).map(([k, label, def]) => (
            <label key={k} className="text-xs text-muted">{label}<input name={k} defaultValue={opts[k] ?? def} inputMode="decimal" className={`${inputCls} mt-1 block w-24 text-right`} /></label>
          ))}
          <label className="text-xs text-muted">Send enough for (days)<input name="cover" defaultValue={opts.cover ?? d.base.amazon.coverDays} inputMode="numeric" className={`${inputCls} mt-1 block w-24 text-right`} /></label>
          <button className={btnCls('primary')} type="submit">Recalculate</button>
          {qs && <Link className={btnCls('ghost')} href="/planner">Back to defaults</Link>}
        </form>
        <p className="mt-2 text-xs text-muted">
          Per-day sales = <b>{pct(d.s.velocity.w7)}</b> × (7-day ÷ 7) + <b>{pct(d.s.velocity.w15)}</b> × (15-day ÷ 15) + <b>{pct(d.s.velocity.w30)}</b> × (30-day ÷ 30). Weights are always scaled to add up to 100%, so 4 / 4 / 2 works the same as 0.4 / 0.4 / 0.2.
          Give more weight to 7 days when sales are changing fast. This only changes what you see here; the permanent defaults are in Settings.
        </p>
      </Card>

      <div className="mb-4 mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="SKUs to send" value={fmt(need.length)} sub={`${fmt(need.reduce((a, r) => a + r.suggested, 0))} units suggested`} />
        <Stat label="Out of stock" value={fmt(rows.filter(r => r.status === 'Out of stock').length)} tone={rows.some(r => r.status === 'Out of stock') ? 'red' : undefined} />
        <Stat label="In transit (on the way)" value={fmt(rows.reduce((a, r) => a + r.transit, 0))} sub="units" />
        <Stat label="Shipment created, not sent" value={fmt(rows.reduce((a, r) => a + r.planned, 0))} sub="units" />
        <Stat label="Open shipments" value={fmt(d.ships.length)} href="/amazon?tab=shipments" />
      </div>

      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">3 · Plan</h2>
      <PlannerTable rows={rows} canWrite={canWrite} query={one(sp.q) ?? ''} />

      <Card className="mt-4" title="Open shipments" actions={<Link className="text-xs text-brand" href="/amazon?tab=shipments">All shipments →</Link>}>
        <SimpleTable head={[{ label: 'Shipment' }, { label: 'Appointment' }, { label: 'SKUs', num: true }, { label: 'Units', num: true }, { label: 'Created, not sent', num: true }, { label: 'On the way', num: true }]} empty={d.ships.length ? undefined : "No open shipments."}>
          {d.ships.slice(0, 10).map(s => <tr key={s.ref}><td className="font-medium">{s.ref}</td><td>{s.appt ?? '—'}</td><td className="num">{fmt(s.lines)}</td><td className="num">{fmt(s.units)}</td><td className="num">{fmt(s.planned)}</td><td className="num">{fmt(s.transit)}</td></tr>)}
        </SimpleTable>
      </Card>
    </>
  );
}
