'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Badge, Card, Notice, btnCls, inputCls } from '@/components/ui';
import type { UserRow } from '@/lib/services/users';
import { createUserAction, saveUserAction } from './actions';

const LABEL: Record<string, string> = { amazon: 'Amazon Management', blinkit: 'Blinkit Management', planning: 'Main Purchase Planning', sku_master: 'SKU Master', warehouse: 'Warehouse Stock', inward: 'Inward Management', manufacturing: 'Manufacturing Orders', reports: 'Reports', import: 'Import Center' };
type G = Record<string, { write: boolean; approve: boolean }>;

function UserCard({ u, grantable, me }: { u: UserRow; grantable: string[]; me: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [role, setRole] = useState<string>(u.role); const [active, setActive] = useState(u.active); const [name, setName] = useState(u.fullName ?? '');
  const [g, setG] = useState<G>(() => Object.fromEntries(Object.entries(u.access).map(([k, v]) => [k, { write: !!v?.write, approve: !!v?.approve }])));
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null); const [open, setOpen] = useState(false);
  const sup = role === 'super_admin';
  const noApprove = (m: string) => role === 'team_member' && ['planning', 'manufacturing'].includes(m);
  const upd = (m: string, p: Partial<{ access: boolean; write: boolean; approve: boolean }>) => setG(cur => {
    const c = cur[m] ?? { write: false, approve: false };
    if (p.access === false) { const { [m]: _, ...rest } = cur; return rest; }
    const next = { write: p.write ?? c.write, approve: p.approve ?? c.approve }; if (next.approve) next.write = true; if (p.write === false) next.approve = false;
    return { ...cur, [m]: next };
  });
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">{u.fullName ?? u.email}<span className="text-xs font-normal text-muted">{u.email}</span><Badge tone={u.role === 'super_admin' ? 'violet' : u.role === 'admin' ? 'blue' : 'gray'}>{u.role.replace('_', ' ')}</Badge>{!u.active && <Badge tone="red">inactive</Badge>}{me && <Badge tone="green">you</Badge>}</span>}
      actions={<button type="button" className={btnCls('ghost')} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Edit'}</button>}>
      {open && (
        <div>
          {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted">Full name<input className={`${inputCls} mt-1 block w-56`} value={name} onChange={e => setName(e.target.value)} /></label>
            <label className="text-xs text-muted">Role<select className={`${inputCls} mt-1 block`} value={role} onChange={e => setRole(e.target.value)} disabled={me}><option value="super_admin">Super Admin</option><option value="admin">Admin</option><option value="team_member">Team Member</option></select></label>
            <label className="flex items-center gap-2 pb-1 text-sm"><input type="checkbox" checked={active} disabled={me} onChange={e => setActive(e.target.checked)} />Active (can sign in)</label>
          </div>
          {sup ? <p className="text-sm text-muted">Super Admins can use every part of the app, including Settings and User Management.</p> : (
            <table className="mb-3 w-full max-w-2xl text-sm"><thead><tr className="text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-1">Module</th><th className="text-center">View</th><th className="text-center">Change data</th><th className="text-center">Approve</th></tr></thead>
              <tbody className="[&_td]:border-t [&_td]:border-border/70 [&_td]:py-1">
                {grantable.map(m => (<tr key={m}><td>{LABEL[m] ?? m}</td>
                  <td className="text-center"><input type="checkbox" checked={m in g} onChange={e => upd(m, { access: e.target.checked })} aria-label={`${m} view`} /></td>
                  <td className="text-center"><input type="checkbox" checked={!!g[m]?.write} disabled={!(m in g)} onChange={e => upd(m, { write: e.target.checked })} aria-label={`${m} write`} /></td>
                  <td className="text-center"><input type="checkbox" checked={!!g[m]?.approve && !noApprove(m)} disabled={!(m in g) || noApprove(m)} title={noApprove(m) ? 'Team Members cannot approve planning or manufacturing' : ''} onChange={e => upd(m, { approve: e.target.checked })} aria-label={`${m} approve`} /></td></tr>))}
              </tbody></table>)}
          <button type="button" className={btnCls('primary')} disabled={pending} onClick={() => start(async () => { const r = await saveUserAction(u.id, { fullName: name, role, active, grants: g }); if (r.ok) { setMsg({ tone: 'green', text: 'Saved.' }); router.refresh(); } else setMsg({ tone: 'red', text: r.error }); })}>{pending ? 'Saving…' : 'Save user'}</button>
        </div>)}
    </Card>
  );
}

export function UserAdmin({ users, grantable, meId, canCreate }: { users: UserRow[]; grantable: string[]; meId: string; canCreate: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ email: '', fullName: '', role: 'team_member', password: '' }); const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  return (
    <div className="space-y-4">
      <Card title="Add a user">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {!canCreate && <Notice tone="blue">Local developer mode: sign-in accounts are managed by Supabase Auth, so creating users is switched off here.</Notice>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted">Email<input type="email" className={`${inputCls} mt-1 block w-64`} value={f.email} onChange={e => setF({ ...f, email: e.target.value })} autoComplete="off" /></label>
          <label className="text-xs text-muted">Full name<input className={`${inputCls} mt-1 block w-48`} value={f.fullName} onChange={e => setF({ ...f, fullName: e.target.value })} /></label>
          <label className="text-xs text-muted">Role<select className={`${inputCls} mt-1 block`} value={f.role} onChange={e => setF({ ...f, role: e.target.value })}><option value="admin">Admin</option><option value="team_member">Team Member</option><option value="super_admin">Super Admin</option></select></label>
          <label className="text-xs text-muted">Temporary password<input type="password" className={`${inputCls} mt-1 block w-48`} value={f.password} onChange={e => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></label>
          <button type="button" className={btnCls('primary')} disabled={pending || !canCreate || !f.email || f.password.length < 10} onClick={() => start(async () => { const r = await createUserAction(f); if (r.ok) { setMsg({ tone: 'green', text: `${f.email} can now sign in. Tell them to change the temporary password.` }); setF({ email: '', fullName: '', role: 'team_member', password: '' }); router.refresh(); } else setMsg({ tone: 'red', text: r.error }); })}>Create user</button>
        </div>
        <p className="mt-2 text-xs text-muted">Start from the default access for the role, then fine-tune it below. Public sign-up must be switched off in Supabase so only people you add can get in.</p>
      </Card>
      {users.map(u => <UserCard key={u.id + u.role + u.active + JSON.stringify(u.access)} u={u} grantable={grantable} me={u.id === meId} />)}
    </div>
  );
}
