'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Notice, btnCls, DownloadLink } from '@/components/ui';
import { deletePlanAction } from './actions';

export interface SavedPlan { id: string; name: string; at: string; by: string | null; items: number; adjusted: number }

/** Plans saved from Shipment planning — visible to everyone; anyone who can write can delete one. */
export function SavedPlans({ plans, canWrite }: { plans: SavedPlan[]; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState('');
  if (!plans.length) return <p className="text-sm text-muted">No saved plans yet.</p>;
  const remove = (p: SavedPlan) => {
    if (!confirm(`Delete the saved plan “${p.name}”? Shipments already created from it are not affected.`)) return;
    start(async () => { const r = await deletePlanAction(p.id); if (r.ok) { setErr(''); router.refresh(); } else setErr(r.error); });
  };
  return (
    <>
      {err && <div className="mb-2"><Notice tone="red">{err}</Notice></div>}
      <table className="w-full text-sm"><tbody className="[&_td]:border-b [&_td]:border-border/70 [&_td]:py-1.5">
        {plans.map(p => (
          <tr key={p.id}><td className="font-medium">{p.name}</td><td>{p.at}</td><td>{p.by ?? ''}</td><td className="num">{p.items} SKUs · {p.adjusted} adjusted</td>
            <td className="space-x-3 text-right"><DownloadLink className="text-brand" href={`/api/export/amazon-plan?plan=${p.id}`}>Export</DownloadLink>
              {canWrite && <button type="button" disabled={pending} className={`${btnCls('ghost')} text-red-700`} onClick={() => remove(p)}>Delete</button>}</td></tr>))}
      </tbody></table>
    </>
  );
}
