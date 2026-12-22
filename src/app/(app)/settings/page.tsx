import { getDb } from '@/lib/db';
import { requireAccess } from '@/lib/auth/session';
import { listSettingRows } from '@/lib/services/settings';
import { Card, PageHeader, SimpleTable } from '@/components/ui';
import { SettingsForm } from './settings-form';

export default async function SettingsPage() {
  await requireAccess('settings', 'read');
  const d = await getDb().tx(null, async tx => ({
    rows: await listSettingRows(tx),
    history: await tx.query<any>(`select a.at::text at, a.before->>'key' k, a.before->'value' old, a.after->'value' new, coalesce(u.full_name, a.actor_email, 'system') who from audit_logs a left join profiles u on u.id = a.actor where a.entity = 'planning_settings' and a.action = 'update' and a.entity_id <> 'restrictions.blinkit' order by a.id desc limit 15`),
  }));
  return (
    <>
      <PageHeader title="Settings" sub="Every number the Excel files hard-coded lives here. Super Admin only." />
      <SettingsForm rows={d.rows.filter(r => r.key !== 'planning.valuation_basis' && r.key !== 'restrictions.blinkit').map(r => ({ ...r, updated_at: String(r.updated_at) }))} />
      <Card className="mt-4" title="Recent changes">
        <SimpleTable head={[{ label: 'When' }, { label: 'Setting' }, { label: 'From' }, { label: 'To' }, { label: 'By' }]} empty={d.history.length ? undefined : 'No changes yet — all settings are at their defaults.'}>
          {d.history.map((h: any, i: number) => <tr key={i}><td className="whitespace-nowrap">{String(h.at).slice(0, 16)}</td><td className="font-mono text-xs">{h.k}</td><td>{JSON.stringify(h.old)}</td><td className="font-medium">{JSON.stringify(h.new)}</td><td>{h.who}</td></tr>)}
        </SimpleTable>
      </Card>
    </>
  );
}
