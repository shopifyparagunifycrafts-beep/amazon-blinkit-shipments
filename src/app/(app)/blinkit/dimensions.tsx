'use client';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, useTransition } from 'react';
import { DataTable } from '@/components/data-table';
import { Badge, Notice, btnCls, inputCls } from '@/components/ui';
import { fmt } from '@/lib/cn';
import { dmPerUnit, hasSize, vmPerUnit } from '@/lib/engine/dimensions';
import type { DimRow } from '@/lib/services/blinkit-dims';
import { removeDimensionAction, saveDimensionAction } from './actions';
import { DimensionImport } from './dimension-import';

interface Form { sku: string; l: string; b: string; h: string; w: string; boxQty: string; create: boolean; name: string }
const BLANK: Form = { sku: '', l: '', b: '', h: '', w: '', boxQty: '', create: false, name: '' };
const str = (n: number | null) => (n == null ? '' : String(n));
const fromRow = (r: DimRow): Form => ({ sku: r.sku, l: str(r.l), b: str(r.b), h: str(r.h), w: str(r.w), boxQty: String(r.boxQty), create: false, name: '' });
const dec = (v: string) => v.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');

type Row = DimRow & { vm: number | null; dm: number | null; status: 'Complete' | 'Missing size' | 'Missing weight' | 'Not set' };

/**
 * The carton size and weight of every Blinkit SKU (the ItemDataBase of the workbook): add a SKU's size, correct it, or remove it.
 * VM and DM per unit are worked out exactly as the "Took a SS" sheet does and feed the Dispatch summary.
 */
export function Dimensions({ rows, canWrite, prefillSku }: { rows: DimRow[]; canWrite: boolean; prefillSku?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const first = prefillSku ? rows.find(r => r.sku.toUpperCase() === prefillSku.trim().toUpperCase()) : undefined;
  const [open, setOpen] = useState(!!prefillSku);
  const [editing, setEditing] = useState<string | null>(first?.id ?? null);       // product id of the SKU being corrected
  const [f, setF] = useState<Form>(first ? fromRow(first) : prefillSku ? { ...BLANK, sku: prefillSku.trim().toUpperCase() } : BLANK);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'blue'; text: string } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const data = useMemo<Row[]>(() => rows.map(r => {
    const size = hasSize(r.l, r.b, r.h), wt = r.w != null && r.w > 0;
    return { ...r, vm: vmPerUnit(r.l, r.b, r.h, r.boxQty), dm: dmPerUnit(r.w, r.boxQty), status: size && wt ? 'Complete' : size ? 'Missing weight' : wt ? 'Missing size' : 'Not set' };
  }), [rows]);
  const counts = useMemo(() => ({ ok: data.filter(r => r.status === 'Complete').length, todo: data.filter(r => r.status !== 'Complete').length }), [data]);
  const known = f.sku.trim() ? data.find(r => r.sku.toUpperCase() === f.sku.trim().toUpperCase()) : undefined;

  const num = (v: string) => (v.trim() === '' ? 0 : Number(v));
  const bq = Math.max(1, Math.floor(num(f.boxQty)) || 1);
  const pvm = vmPerUnit(num(f.l), num(f.b), num(f.h), bq), pdm = dmPerUnit(num(f.w), bq);
  const pcarton = hasSize(num(f.l), num(f.b), num(f.h)) ? (num(f.l) * num(f.b) * num(f.h) * 6) / 1728 : null;

  const set = (p: Partial<Form>) => setF(x => ({ ...x, ...p }));
  const begin = (r?: DimRow) => { setMsg(null); setEditing(r?.id ?? null); setF(r ? fromRow(r) : BLANK); setOpen(true); setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 30); };
  const close = () => { setOpen(false); setEditing(null); setF(BLANK); };

  const save = () => start(async () => {
    const r = await saveDimensionAction({ sku: f.sku, l: f.l, b: f.b, h: f.h, w: f.w, boxQty: f.boxQty, create: f.create, name: f.name || null });
    if (!r.ok) { setMsg({ tone: 'red', text: r.error }); return; }
    setMsg({ tone: 'green', text: r.data.created ? `${r.data.sku} created as a new Blinkit SKU with its carton size.` : `Carton size of ${r.data.sku} saved.` });
    if (editing) close(); else setF(BLANK);          // adding: stay open, ready for the next SKU
    router.refresh();
  });
  const remove = (r: DimRow) => {
    if (!confirm(`Remove the carton size and weight of ${r.sku}?\n\nThe SKU, its pieces per carton and its STOs stay. Its VM / DM will show as missing until a size is added again.`)) return;
    start(async () => {
      const res = await removeDimensionAction(r.id);
      setMsg(res.ok ? { tone: 'blue', text: `Carton size of ${res.data.sku} removed.` } : { tone: 'red', text: res.error });
      if (res.ok) { if (editing === r.id) close(); router.refresh(); }
    });
  };

  const needsSku = data.filter(r => r.status !== 'Complete').map(r => r.sku);
  const field = (label: string, key: 'l' | 'b' | 'h' | 'w', unit: string) => (
    <label className="text-xs text-muted">{label} <span className="text-slate-400">({unit})</span>
      <input className={`${inputCls} mt-1 block w-24 text-right`} inputMode="decimal" value={f[key]} onChange={e => set({ [key]: dec(e.target.value) })} aria-label={label} /></label>);

  return (
    <>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {canWrite && <DimensionImport />}
      {counts.todo > 0 && <Notice tone="amber"><b>{counts.todo}</b> SKUs have no complete carton size / weight, so their VM / DM are short in the Dispatch summary. Filter “Status” to see them and press Edit to fill them in.</Notice>}

      {canWrite && open && (
        <div ref={formRef} className="mb-4 rounded-lg border border-border bg-panel p-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-sm font-semibold">{editing ? <>Edit carton size · <span className="font-mono">{f.sku}</span></> : 'Add the carton size of a SKU'}</div>
            <button type="button" className={btnCls('ghost')} onClick={close}>Close</button>
          </div>
          <datalist id="dim-skus">{needsSku.map(s => <option key={s} value={s} />)}</datalist>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted">SKU<input className={`${inputCls} mt-1 block w-60 uppercase`} list="dim-skus" value={f.sku} readOnly={!!editing} disabled={!!editing} onChange={e => set({ sku: e.target.value })} placeholder="Type or pick a SKU" aria-label="SKU" autoFocus={!editing} /></label>
            {field('Length', 'l', 'in')}{field('Breadth', 'b', 'in')}{field('Height', 'h', 'in')}{field('Carton weight', 'w', 'kg')}
            <label className="text-xs text-muted">Pcs per carton<input className={`${inputCls} mt-1 block w-24 text-right`} inputMode="numeric" value={f.boxQty} onChange={e => set({ boxQty: e.target.value.replace(/[^\d]/g, '') })} aria-label="Pieces per carton" placeholder={editing ? '' : '1'} /></label>
            <button type="button" className={btnCls('primary')} disabled={pending || !f.sku.trim()} onClick={save}>{pending ? 'Saving…' : editing ? 'Save changes' : known ? 'Replace size' : 'Add size'}</button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
            <span className="text-muted">Carton volume <b className="text-foreground">{pcarton == null ? '—' : fmt(pcarton, 3)}</b></span>
            <span className="text-muted">VM per unit <b className="text-foreground">{pvm == null ? '—' : fmt(pvm, 4)}</b></span>
            <span className="text-muted">DM per unit <b className="text-foreground">{pdm == null ? '—' : fmt(pdm, 4)}</b></span>
            {!editing && known && <span className="text-amber-700">{known.sku} already has {known.status === 'Complete' ? 'a size' : 'part of a size'} — saving replaces it.</span>}
          </div>
          {!editing && (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.create} onChange={e => set({ create: e.target.checked })} />This is a new SKU — create it (Blinkit SKU)</label>
              {f.create && <input className={`${inputCls} w-72`} placeholder="Product name (optional)" value={f.name} onChange={e => set({ name: e.target.value })} aria-label="Product name" />}
            </div>)}
          <p className="mt-2 text-xs text-muted">Sizes are in inches, weight is the whole carton in kg. VM per unit = L × B × H × 6 ÷ (1728 × pcs per carton); DM per unit = carton weight ÷ pcs per carton — as in the “Took a SS” sheet. Pcs per carton is the SKU Master box quantity, so changing it here changes it there too. Every change is in the audit log.</p>
        </div>)}

      <DataTable<Row> rows={data} rowKey={r => r.id} csvName="blinkit-carton-sizes" viewScope="blinkit-dimensions" searchPlaceholder="Search SKU or name…" pageSize={100}
        toolbar={canWrite && !open ? <button type="button" className={btnCls('primary')} onClick={() => begin()}>+ Add SKU size</button> : undefined}
        cols={[
          { key: 'sku', label: 'SKU', render: r => <span className="font-medium">{r.sku}</span> },
          { key: 'name', label: 'Name', render: r => <span className="block max-w-64 truncate" title={r.name ?? ''}>{r.name ?? '—'}</span> },
          { key: 'l', label: 'L (in)', num: true, render: r => (r.l == null ? '—' : fmt(r.l, 2)) }, { key: 'b', label: 'B (in)', num: true, render: r => (r.b == null ? '—' : fmt(r.b, 2)) }, { key: 'h', label: 'H (in)', num: true, render: r => (r.h == null ? '—' : fmt(r.h, 2)) },
          { key: 'w', label: 'Weight (kg)', num: true, render: r => (r.w == null ? '—' : fmt(r.w, 3)) },
          { key: 'boxQty', label: 'Pcs / carton', num: true },
          { key: 'vm', label: 'VM / unit', num: true, render: r => (r.vm == null ? '—' : fmt(r.vm, 4)) }, { key: 'dm', label: 'DM / unit', num: true, render: r => (r.dm == null ? '—' : fmt(r.dm, 4)) },
          { key: 'stoLines', label: 'STO lines', num: true },
          { key: 'status', label: 'Status', filter: true, render: r => <Badge tone={r.status === 'Complete' ? 'green' : r.status === 'Not set' ? 'red' : 'amber'}>{r.status}</Badge> },
          ...(canWrite ? [{ key: 'act', label: '', sortable: false, render: (r: Row) => (
            <span className="flex gap-1"><button type="button" className={btnCls()} disabled={pending} onClick={() => begin(r)}>{r.status === 'Not set' ? 'Add size' : 'Edit'}</button>
              {r.status !== 'Not set' && <button type="button" className={btnCls('ghost')} disabled={pending} onClick={() => remove(r)} title="Remove this SKU's carton size and weight">Remove</button>}</span>) }] : []),
        ]} />
    </>
  );
}
