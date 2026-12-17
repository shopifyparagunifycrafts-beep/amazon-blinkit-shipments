import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * A link to a file download (/api/export/…). It is a plain anchor on purpose: next/link would try a client-side page
 * navigation to a route handler that returns a spreadsheet. A separate component also keeps these links out of the
 * "use <Link> for pages" lint rule, which cannot tell a download from a page.
 */
export function DownloadLink(props: ComponentProps<'a'>) {
  return <a {...props} />;
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-xl font-semibold tracking-tight">{title}</h1>{sub && <p className="mt-0.5 text-sm text-muted">{sub}</p>}</div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, className, actions }: { title?: ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={cn('rounded-lg border border-border bg-panel', className)}>
      {(title || actions) && <header className="flex items-center justify-between border-b border-border px-4 py-2.5"><h2 className="text-sm font-semibold">{title}</h2>{actions}</header>}
      <div className="p-4">{children}</div>
    </section>
  );
}

const tones: Record<string, string> = {
  red: 'bg-red-50 text-red-700 ring-red-200', amber: 'bg-amber-50 text-amber-800 ring-amber-200', blue: 'bg-blue-50 text-blue-700 ring-blue-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200', gray: 'bg-slate-100 text-slate-600 ring-slate-200', violet: 'bg-violet-50 text-violet-700 ring-violet-200',
};
export function Badge({ tone = 'gray', children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return <span className={cn('inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset whitespace-nowrap', tones[tone])}>{children}</span>;
}
export const PRIORITY_TONE: Record<string, keyof typeof tones> = { Critical: 'red', Urgent: 'amber', Normal: 'blue', 'No Action': 'gray' };
export const STATUS_TONE: Record<string, keyof typeof tones> = { planned: 'amber', dispatched: 'blue', delivered: 'green', cancelled: 'gray', expired: 'red', needs_review: 'violet', approved: 'green', held: 'amber', excluded: 'gray', pending: 'gray' };
export const STATUS_LABEL: Record<string, string> = { planned: 'Required / planned', needs_review: 'Needs review' };
export function StatusBadge({ s }: { s: string }) { return <Badge tone={STATUS_TONE[s] ?? 'gray'}>{STATUS_LABEL[s] ?? s.replace('_', ' ')}</Badge>; }

export function Stat({ label, value, sub, tone, href }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'red' | 'amber' | 'green'; href?: string }) {
  const body = (
    <div className={cn('rounded-lg border border-border bg-panel p-4', href && 'transition hover:border-brand/40')}>
      <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
      <div className={cn('mt-1 text-2xl font-semibold num !text-left', tone === 'red' && 'text-red-600', tone === 'amber' && 'text-amber-600', tone === 'green' && 'text-emerald-600')}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

export const inputCls = 'h-8 rounded-md border border-border bg-white px-2 text-sm outline-none focus:border-brand focus:ring-1 focus:ring-brand disabled:bg-slate-50';
export const btnCls = (v: 'primary' | 'ghost' | 'danger' | 'outline' = 'outline') => cn('inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-50',
  v === 'primary' && 'bg-brand text-white hover:bg-blue-700', v === 'outline' && 'border border-border bg-white hover:bg-slate-50', v === 'ghost' && 'hover:bg-slate-100', v === 'danger' && 'bg-red-600 text-white hover:bg-red-700');

export function Notice({ tone = 'amber', children }: { tone?: 'amber' | 'red' | 'blue' | 'green'; children: ReactNode }) {
  const t = { amber: 'border-amber-200 bg-amber-50 text-amber-900', red: 'border-red-200 bg-red-50 text-red-800', blue: 'border-blue-200 bg-blue-50 text-blue-900', green: 'border-emerald-200 bg-emerald-50 text-emerald-900' }[tone];
  return <div className={cn('mb-4 rounded-md border px-3 py-2 text-sm', t)}>{children}</div>;
}

export function Tabs({ tabs, active }: { tabs: { id: string; label: string; href: string; count?: number }[]; active: string }) {
  return (
    <div className="mb-4 flex gap-1 border-b border-border">
      {tabs.map(t => (
        <Link key={t.id} href={t.href} className={cn('-mb-px border-b-2 px-3 py-2 text-sm font-medium', active === t.id ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-foreground')}>
          {t.label}{t.count != null && <span className="ml-1.5 rounded bg-slate-100 px-1.5 text-xs text-slate-600">{t.count}</span>}
        </Link>
      ))}
    </div>
  );
}

export function Pager({ page, pages, total, makeHref }: { page: number; pages: number; total: number; makeHref: (p: number) => string }) {
  return (
    <div className="flex items-center justify-between border-t border-border px-3 py-2 text-sm text-muted">
      <span>{total.toLocaleString('en-IN')} rows · page {page} of {pages}</span>
      <div className="flex gap-1">
        {page > 1 ? <Link className={btnCls()} href={makeHref(page - 1)}>← Prev</Link> : <span className={btnCls()} aria-disabled style={{ opacity: .5 }}>← Prev</span>}
        {page < pages ? <Link className={btnCls()} href={makeHref(page + 1)}>Next →</Link> : <span className={btnCls()} aria-disabled style={{ opacity: .5 }}>Next →</span>}
      </div>
    </div>
  );
}

/** Plain server-rendered table for already-paginated data. */
export function SimpleTable({ head, children, empty }: { head: { label: string; num?: boolean }[]; children: ReactNode; empty?: string }) {
  return (
    <div className="max-h-[70vh] overflow-auto">
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead><tr>{head.map((h, i) => <th key={h.label + i} className={cn('sticky top-0 whitespace-nowrap border-b border-border bg-slate-50 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500', i === 0 ? 'left-0 z-20 border-r' : 'z-10', h.num && 'text-right')}>{h.label}</th>)}</tr></thead>
        <tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:px-3 [&_td]:py-1.5 [&_tr]:bg-white [&_tr:hover]:bg-slate-50 [&_tr>td:first-child]:sticky [&_tr>td:first-child]:left-0 [&_tr>td:first-child]:z-[5] [&_tr>td:first-child]:border-r [&_tr>td:first-child]:border-border [&_tr>td:first-child]:bg-inherit">{children}</tbody>
      </table>
      {empty && <div className="px-4 py-8 text-center text-sm text-muted">{empty}</div>}
    </div>
  );
}
