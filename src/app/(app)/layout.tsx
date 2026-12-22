import { isOpenAccess, openGate } from '@/lib/auth/open';
import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { can, type Module } from '@/lib/auth/permissions';
import { Nav, type NavItem } from '@/components/nav';
import { logout } from '../login/actions';

const ITEMS: (NavItem & { module: Module })[] = [
  { href: '/', label: 'Overview', module: 'overview', group: 'Dashboard' },
  { href: '/amazon', label: 'Amazon Management', module: 'amazon', group: 'Channels' },
  { href: '/planner', label: 'Shipment Planner', module: 'amazon', group: 'Channels' },
  { href: '/blinkit', label: 'Blinkit Management', module: 'blinkit', group: 'Channels' },
  { href: '/planning', label: 'Main Purchase Planning', module: 'planning', group: 'Decisions' },
  { href: '/manufacturing', label: 'Manufacturing Orders', module: 'manufacturing', group: 'Decisions' },
  { href: '/sku-master', label: 'SKU Master', module: 'sku_master', group: 'Inventory' },
  { href: '/warehouse', label: 'Warehouse Stock', module: 'warehouse', group: 'Inventory' },
  { href: '/inward', label: 'Inward Management', module: 'inward', group: 'Inventory' },
  { href: '/import', label: 'Import Center', module: 'import', group: 'System' },
  { href: '/reports', label: 'Reports', module: 'reports', group: 'System' },
  { href: '/logs', label: 'Activity Log', module: 'reports', group: 'System' },
  { href: '/settings', label: 'Settings', module: 'settings', group: 'System' },
  { href: '/users', label: 'User Management', module: 'users', group: 'System' },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const open = isOpenAccess();
  const items = ITEMS.filter(i => can(user, i.module) && !(open && i.module === 'users')).map(({ module, ...rest }) => rest);
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-y-auto bg-slate-900 md:flex">
        <div className="border-b border-white/10 px-4 py-4"><div className="text-sm font-semibold text-white">Parage Unify Crafts</div><div className="text-xs text-slate-400">Inventory & Purchase Planning</div></div>
        <Nav items={items} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-border bg-panel px-4 py-2">
          <form action="/sku-master" className="flex-1"><input name="q" placeholder="Search any SKU, UPC, ASIN or item code…" className="h-8 w-full max-w-md rounded-md border border-border bg-slate-50 px-3 text-sm outline-none focus:border-brand focus:bg-white" aria-label="Global SKU search" /></form>
          <nav className="flex gap-1 md:hidden">{items.slice(0, 5).map(i => <Link key={i.href} href={i.href} className="rounded px-2 py-1 text-xs hover:bg-slate-100">{i.label.split(' ')[0]}</Link>)}</nav>
          <div className="text-right text-xs leading-tight"><div className="font-medium">{user.fullName ?? user.email}</div><div className="text-muted">{user.role.replace('_', ' ')}</div></div>
          {(!open || openGate() === 'gated') && <form action={logout}><button className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-slate-50">Sign out</button></form>}
        </header>
        <main className="flex-1 p-5">{children}</main>
      </div>
    </div>
  );
}
