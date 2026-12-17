import { AccessError } from './auth/permissions';

/**
 * Decides what a visitor may read about a failure. Server-side details (SQL, constraint and table names, connection
 * strings, stack traces) stay in the server log; the browser gets a message a person can act on.
 *
 *  shown as written  – our own `throw new Error('…')` messages, access errors, validation errors, and database
 *                      `raise exception` (SQLSTATE P0001), which the schema writes for people ("Insufficient stock …")
 *  friendly sentence – common constraint failures (duplicate, still referenced, bad value, concurrent change)
 *  generic + ref     – everything else (connection failures, TypeErrors, unknown database errors …); `ref` ties the
 *                      message the visitor sees to the log line
 */

const FRIENDLY: Record<string, string> = {
  '23505': 'That value already exists, so nothing was saved.',
  '23503': 'This record is linked to other data, so the change was not saved.',
  '23502': 'A required value is missing, so nothing was saved.',
  '23514': 'A value is outside the allowed range, so nothing was saved.',
  '22001': 'A value is too long, so nothing was saved.',
  '22003': 'A number is out of range, so nothing was saved.',
  '22007': 'A date is not valid, so nothing was saved.',
  '22P02': 'A value is in the wrong format, so nothing was saved.',
  '40001': 'Someone else changed the same data at the same moment. Please try again.',
  '40P01': 'Someone else changed the same data at the same moment. Please try again.',
};

/** postgres.js (production) and PGlite (tests) both put the SQLSTATE in `code`; postgres.js also names the class PostgresError. */
/** The fields we look at on whatever was thrown. Everything is optional because anything can be thrown. */
interface ErrorLike { name?: string; message?: unknown; code?: unknown; severity?: unknown; constraint?: unknown; constraint_name?: unknown; stack?: unknown; issues?: { message?: unknown; path?: unknown }[] }

function sqlState(e: ErrorLike | null | undefined): string | null {
  const code = typeof e?.code === 'string' ? e.code : null;
  if (!code) return null;
  const looksLikeSqlState = /^\d{2}[0-9A-Z]{3}$/.test(code) || /^(P0|XX|HV|F0|JW)[0-9A-Z]{3}$/.test(code);
  return looksLikeSqlState || e?.name === 'PostgresError' || typeof e?.severity === 'string' ? code : null;
}

const refId = () => crypto.randomUUID().slice(0, 8);

/** The text to show for a failure. Logs the real error on the server whenever it is not shown as written. */
export function publicMessage(e: unknown): string {
  const err = (typeof e === 'object' && e !== null ? e : {}) as ErrorLike;
  if (e instanceof AccessError) return e.message;

  // input validation (zod): the schema's own messages are written for the person filling the form
  if (err.name === 'ZodError' && Array.isArray(err.issues) && typeof err.issues[0]?.message === 'string') {
    const i = err.issues[0], path = Array.isArray(i.path) ? i.path.join('.') : '';
    return path ? `${path}: ${i.message}` : String(i.message);
  }

  const state = sqlState(err);
  if (state) {
    if (state === 'P0001') return String(err.message);
    console.error('[db-error]', state, err?.message, err?.constraint_name ?? err?.constraint ?? '', err?.stack ?? '');
    const friendly = FRIENDLY[state];
    if (friendly) return friendly;
  } else if (e instanceof Error && e.constructor === Error && typeof err.code !== 'string') {
    return e.message; // thrown by our own code on purpose
  }

  const ref = refId();
  console.error(`[error ${ref}]`, e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ''}` : e);
  return `Something went wrong on our side (ref ${ref}). Try again; if it keeps happening, tell an admin and quote the reference.`;
}
