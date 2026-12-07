'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { btnCls, inputCls } from '@/components/ui';
import { resolveMappingAction } from './actions';

export function ResolveRow({ id }: { id: number }) {
  const router = useRouter();
  const [sku, setSku] = useState(''); const [err, setErr] = useState<string | null>(null); const [pending, start] = useTransition();
  return (
    <span className="flex items-center gap-1">
      <input className={`${inputCls} w-44 uppercase`} value={sku} onChange={e => setSku(e.target.value)} placeholder="Existing SKU" aria-label="SKU to map to" />
      <button type="button" className={btnCls()} disabled={pending || !sku.trim()} onClick={() => start(async () => { const r = await resolveMappingAction(id, sku); if (r.ok) router.refresh(); else setErr(r.error); })}>Map</button>
      {err && <span className="text-xs text-red-600">{err}</span>}
    </span>
  );
}
