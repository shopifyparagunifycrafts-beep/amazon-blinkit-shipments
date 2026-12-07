/** Identity, status, number and date normalisation shared by the importers and the engine. */

/** SKU is matched case-insensitively and whitespace-trimmed; the first-seen spelling is kept for display. */
export function normSku(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim().toUpperCase();
  return s === '' ? null : s;
}

export function cleanText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s === '' ? null : s;
}

/** Identifier such as UPC / item code / RO number: digits may arrive as numbers or floats (1.0E13). */
export function normId(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    return Number.isInteger(v) ? v.toFixed(0) : String(v);
  }
  const s = String(v).trim();
  if (s === '') return null;
  if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, '');
  return s;
}

export function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[,₹\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function toInt(v: unknown): number | null {
  const n = toNum(v);
  return n === null ? null : Math.round(n);
}

/**
 * Accepts JS Dates (xlsx cellDates), Excel serials and ISO / d-m-y strings.
 * Rejects the corrupted 1900-era values that Google Sheets leaves in "Time Delay" columns.
 * Returns 'YYYY-MM-DD' (calendar date in local/IST terms, no timezone shift).
 */
export function toDate(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  let d: Date | null = null;
  if (v instanceof Date) d = v;
  else if (typeof v === 'number') {
    if (v < 36526 || v > 80000) return null; // before 2000 or absurdly far
    d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return isoUTC(d);
  } else {
    const s = String(v).trim();
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (iso) d = new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]));
    else {
      const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
      if (dmy) { const y = +dmy[3] < 100 ? 2000 + +dmy[3] : +dmy[3]; d = new Date(Date.UTC(y, +dmy[2] - 1, +dmy[1])); }
    }
    if (d && !isNaN(d.getTime())) return d.getUTCFullYear() < 2000 ? null : isoUTC(d);
    return null;
  }
  if (isNaN(d.getTime())) return null;
  // xlsx with cellDates returns local-time midnight (+timezone fuzz of seconds) → use local calendar date.
  const y = d.getFullYear();
  if (y < 2000) return null;
  return `${y}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function isoUTC(d: Date): string | null {
  if (isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function daysBetween(fromISO: string, toISO: string): number {
  const a = Date.UTC(+fromISO.slice(0, 4), +fromISO.slice(5, 7) - 1, +fromISO.slice(8, 10));
  const b = Date.UTC(+toISO.slice(0, 4), +toISO.slice(5, 7) - 1, +toISO.slice(8, 10));
  return Math.round((b - a) / 86400000);
}

export type LineStatus = 'planned' | 'dispatched' | 'delivered' | 'cancelled' | 'expired' | 'needs_review';

/** Amazon: two source columns (Dispatched Status, Delivered Status) → one line status. */
export function amazonLineStatus(dispatched: unknown, delivered: unknown): { status: LineStatus; conflict?: string } {
  const d = String(dispatched ?? '').trim().toLowerCase();
  const v = String(delivered ?? '').trim().toLowerCase();
  const dCancel = d.startsWith('cancel') || d === 'cancle';
  const vCancel = v.startsWith('cancel') || v === 'cancle';
  if (dCancel && vCancel) return { status: 'cancelled' };
  if (dCancel || vCancel) {
    if (d === 'dispatched' || v === 'delivered')
      return { status: 'needs_review', conflict: `Source says dispatch="${dispatched ?? ''}" / delivery="${delivered ?? ''}"; not counted as incoming until resolved` };
    return { status: 'cancelled' };
  }
  if (v === 'delivered') return { status: d === 'dispatched' || d === '' ? 'delivered' : 'delivered' };
  if (d === 'dispatched') return { status: 'dispatched' };
  return { status: 'planned' };
}

/** Blinkit: status text on the row + the sheet it was found on. Sheet is the stronger signal for terminal states. */
export function blinkitLineStatus(rowStatus: unknown, sheet: 'sto' | 'dispatched' | 'delivered' | 'cancelled' | 'expired' | 'additional'): { status: LineStatus; blank: boolean; conflict?: string } {
  const raw = String(rowStatus ?? '').trim().toLowerCase();
  const blank = raw === '';
  const isCancel = raw.startsWith('cancel') || raw === 'cancle';
  switch (sheet) {
    case 'delivered':
      return isCancel
        ? { status: 'needs_review', blank, conflict: 'On Delivered sheet but row status says Cancelled' }
        : { status: 'delivered', blank };
    case 'cancelled':
      return raw === 'dispatched'
        ? { status: 'needs_review', blank, conflict: 'On Cancelled sheet but row status says Dispatched' }
        : { status: 'cancelled', blank };
    case 'expired': return { status: 'expired', blank };
    case 'dispatched':
    case 'additional':
      return isCancel ? { status: 'cancelled', blank } : { status: 'dispatched', blank };
    case 'sto':
      if (raw === 'dispatched') return { status: 'dispatched', blank };
      if (isCancel) return { status: 'cancelled', blank };
      return { status: 'planned', blank }; // "Required" or blank
  }
}

/** Precedence when the same (STO, line) appears on several sheets. Higher wins. */
export const STATUS_RANK: Record<LineStatus, number> = {
  planned: 0, dispatched: 1, expired: 2, cancelled: 3, delivered: 4, needs_review: 5,
};
