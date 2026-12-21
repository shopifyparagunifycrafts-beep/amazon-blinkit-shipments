import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { Badge, Card, Notice, PageHeader, SimpleTable } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { Importer } from './importer';
import { PasteStatus } from './paste-status';
import { ResolveRow } from './mapping-queue';

export const maxDuration = 300;   // large workbooks: allow the confirm step time to finish on serverless hosts

const OUTCOME_TONE: Record<string, 'green' | 'gray' | 'amber' | 'red' | 'violet'> = { inserted: 'green', updated: 'green', unchanged: 'gray', duplicate: 'gray', superseded: 'gray', conflict: 'violet', unmapped: 'amber', error: 'red' };

export default async function ImportCenter({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAccess('import', 'read');
  const sp = await searchParams; const batchParam = Array.isArray(sp.batch) ? sp.batch[0] : sp.batch;
  const canWrite = can(user, 'import', 'write');
  const data = await getDb().tx(null, async tx => {
    const batches = await tx.query<any>(`select b.id, b.kind, b.source_file, b.created_at, b.summary, p.full_name by from import_batches b left join profiles p on p.id = b.created_by order by b.created_at desc limit 30`);
    const queue = await tx.query<any>(`select id, raw_value, kind, source, context, created_at from sku_mapping_queue where resolved_product_id is null order by created_at desc limit 100`);
    const batch = batchParam && /^[0-9a-f-]{36}$/i.test(batchParam) ? batches.find((b: any) => b.id === batchParam) ?? (await tx.query<any>(`select b.id, b.kind, b.source_file, b.created_at, b.summary from import_batches b where b.id = $1::uuid`, [batchParam]))[0] : null;
    let outcomes: any[] = [], problems: any[] = [];
    if (batch) {
      outcomes = await tx.query(`select outcome, count(*)::int n from import_rows_raw where batch_id = $1::uuid group by 1 order by 2 desc`, [batch.id]);
      problems = await tx.query(`select sheet, row_no, outcome, message, raw from import_rows_raw where batch_id = $1::uuid and outcome in ('conflict','unmapped','error','duplicate') order by sheet, row_no limit 200`, [batch.id]);
    }
    return { batches, queue, batch, outcomes, problems };
  });

  return (
    <>
      <PageHeader title="Import Center" sub="Bring in the Amazon and Blinkit workbooks safely: read, preview, check, then confirm" />
      {canWrite ? <><PasteStatus /><Importer /></> :<Notice tone="blue">You can review import history but importing requires write access to the Import Center.</Notice>}

      {data.batch && (
        <Card className="mt-6" title={`Batch ${data.batch.id.slice(0, 8)} — ${data.batch.source_file}`}>
          <div className="mb-3 flex flex-wrap gap-2">{data.outcomes.map((o: any) => <Badge key={o.outcome} tone={OUTCOME_TONE[o.outcome] ?? 'gray'}>{o.outcome}: {fmt(o.n)}</Badge>)}</div>
          <p className="mb-2 text-xs text-muted">Every source row of this file is stored exactly as read. Rows needing attention (first 200):</p>
          <SimpleTable head={[{ label: 'Sheet' }, { label: 'Row', num: true }, { label: 'Outcome' }, { label: 'Message' }, { label: 'Source values' }]} empty={data.problems.length ? undefined : 'No rows needed attention.'}>
            {data.problems.map((p: any, i: number) => <tr key={i}><td>{p.sheet}</td><td className="num">{p.row_no}</td><td><Badge tone={OUTCOME_TONE[p.outcome] ?? 'gray'}>{p.outcome}</Badge></td><td>{p.message}</td><td className="max-w-md truncate text-xs text-slate-500" title={JSON.stringify(p.raw)}>{JSON.stringify(p.raw)}</td></tr>)}
          </SimpleTable>
        </Card>
      )}

      <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Import history">
          <SimpleTable head={[{ label: 'When' }, { label: 'File' }, { label: 'Type' }, { label: 'By' }, { label: '' }]} empty={data.batches.length ? undefined : 'Nothing imported yet.'}>
            {data.batches.map((b: any) => <tr key={b.id}><td className="whitespace-nowrap">{new Date(b.created_at).toLocaleString('en-IN')}</td><td className="max-w-48 truncate" title={b.source_file}>{b.source_file}</td><td>{String(b.kind).replace('_workbook', '')}</td><td>{b.by ?? '—'}</td><td><a className="text-brand" href={`/import?batch=${b.id}`}>Rows</a></td></tr>)}
          </SimpleTable>
        </Card>
        <Card title={`Identifiers without a SKU (${data.queue.length})`}>
          <p className="mb-2 text-xs text-muted">These UPCs / item codes appeared in a workbook but are not linked to any SKU. Link each to an existing SKU; matching STO lines are updated straight away.</p>
          <SimpleTable head={[{ label: 'Value' }, { label: 'Kind' }, { label: 'Seen in' }, { label: '' }]} empty={data.queue.length ? undefined : 'Nothing waiting.'}>
            {data.queue.map((q: any) => <tr key={q.id}><td className="font-medium">{q.raw_value}</td><td>{q.kind}</td><td className="max-w-40 truncate text-xs" title={q.context?.description ?? ''}>{q.source}{q.context?.ro ? ` · ${q.context.ro}` : ''}</td><td>{canWrite ? <ResolveRow id={Number(q.id)} /> : null}</td></tr>)}
          </SimpleTable>
        </Card>
      </div>
    </>
  );
}
