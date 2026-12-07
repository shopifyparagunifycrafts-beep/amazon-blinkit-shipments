'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/cn';

export interface NavItem { href: string; label: string; group?: string }
export function Nav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <nav className="flex flex-col gap-0.5 px-2 py-3">
      {items.map((it, i) => {
        const active = it.href === '/' ? path === '/' : path.startsWith(it.href);
        return (
          <div key={it.href}>
            {it.group && (i === 0 || items[i - 1].group !== it.group) && <div className="px-3 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500">{it.group}</div>}
            <Link href={it.href} className={cn('block rounded-md px-3 py-1.5 text-sm', active ? 'bg-white/10 font-medium text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white')}>{it.label}</Link>
          </div>
        );
      })}
    </nav>
  );
}
