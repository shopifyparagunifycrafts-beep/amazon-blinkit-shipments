'use client';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { btnCls } from '@/components/ui';
import { freezeRunAction } from './actions';

export function FreezeButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      {err && <span className="text-sm text-red-600">{err}</span>}
      <button type="button" className={btnCls('primary')} disabled={pending}
        title="Saves today's recommendation as an unchangeable snapshot you can approve, hold or exclude line by line"
        onClick={() => { if (!confirm('Freeze the current recommendation as a new run for decisions?')) return; start(async () => { const r = await freezeRunAction(); if (r.ok) router.push(`/planning?tab=decisions&run=${r.data.runId}`); else setErr(r.error); }); }}>
        {pending ? 'Saving…' : 'Freeze run for decisions'}
      </button>
    </>
  );
}
