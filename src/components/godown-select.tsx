'use client';
import { inputCls } from '@/components/ui';
import { GODOWNS, godownOf, type Godown } from '@/lib/godowns';

/** Which godown the goods physically leave from. */
export function GodownSelect({ value, onChange, className = '' }: { value: Godown; onChange: (g: Godown) => void; className?: string }) {
  return (
    <select className={`${inputCls} ${className}`} value={value} onChange={e => onChange(godownOf(e.target.value))} aria-label="Dispatch from godown" title="Godown the goods leave from">
      {GODOWNS.map(g => <option key={g.id} value={g.id}>From {g.label}</option>)}
    </select>
  );
}
