import 'server-only';
import type { Mapping } from './import/planner-file';

const MAX = 30 * 1024 * 1024;

/** Reads the uploaded file and the optional column choices from a form. Plain language errors, size and type checked. */
export async function readUploadedFile(fd: FormData) {
  const f = fd.get('file');
  if (!(f instanceof File) || f.size === 0) throw new Error('Choose a file first');
  if (f.size > MAX) throw new Error('File is larger than 30 MB');
  if (!/\.(xlsx|xlsm|xls|csv)$/i.test(f.name)) throw new Error('Use an Excel (.xlsx, .xls) or CSV file');
  const override: Partial<Record<keyof Mapping, number | null>> = {};
  try {
    const raw = JSON.parse(String(fd.get('mapping') ?? '{}'));
    for (const [k, v] of Object.entries(raw)) if (v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 500)) override[k as keyof Mapping] = v as number | null;
  } catch { throw new Error('Invalid column choice'); }
  return { buf: Buffer.from(await f.arrayBuffer()), name: f.name.slice(0, 200), override };
}
