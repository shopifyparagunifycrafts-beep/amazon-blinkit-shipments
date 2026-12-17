/**
 * One set of date rules for every screen and service. Dates travel as 'YYYY-MM-DD' strings (IST calendar days).
 * Importing this file never touches the database or the clock, so it is safe in client code too.
 */
export const MIN_DATE = '2020-01-01';
export const MAX_DATE = '2100-12-31';

/** True only for a real calendar day: '2026-02-31' and '2026-13-01' are not. */
export function isRealDate(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(0);
  d.setUTCFullYear(+m[1], +m[2] - 1, +m[3]); // (Date.UTC would turn the years 0–99 into 1900–1999)
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/**
 * Reads one date coming from a form. Empty → null, undefined → undefined (meaning "not sent").
 * Anything else must be a real calendar day between 2020 and 2100, otherwise the error names the field.
 */
export function readDate(v: string | null | undefined, label: string): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || String(v).trim() === '') return null;
  const s = String(v).trim();
  if (!isRealDate(s)) throw new Error(`${label}: enter a valid date`);
  if (s < MIN_DATE || s > MAX_DATE) throw new Error(`${label}: the year must be between 2020 and 2100`);
  return s;
}

/** The date must not be after today (IST). */
export function notFuture(v: string | null | undefined, today: string, label: string): void {
  if (v && v > today) throw new Error(`${label} cannot be in the future`);
}

/** `later` must not be earlier than `earlier` (either may be missing, then nothing is checked). */
export function notBefore(later: string | null | undefined, earlier: string | null | undefined, laterLabel: string, earlierLabel: string): void {
  if (later && earlier && later < earlier) throw new Error(`${laterLabel} cannot be earlier than ${earlierLabel} (${earlier})`);
}

/** The timestamp stored in the stock ledger for an action dated `date`: right now if it is today, otherwise noon IST of that day. */
export function ledgerTime(date: string | null | undefined, today: string): string {
  if (!date || date >= today) return new Date().toISOString();
  return new Date(`${date}T12:00:00+05:30`).toISOString();
}
