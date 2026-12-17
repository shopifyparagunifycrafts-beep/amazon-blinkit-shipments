/**
 * "Open access" mode (PARAGE_OPEN_ACCESS=1): there are no individual accounts and every visitor acts as one built-in Super Admin.
 * Works in production, unlike the local-developer mode. Supabase is then used only as the database (no Supabase Auth keys needed).
 *
 * Because everyone is a Super Admin, production REQUIRES a shared password (PARAGE_OPEN_ACCESS_PASSWORD, 12+ characters).
 * Visitors enter it once on /login and get a signed, httpOnly cookie. Without a valid password in production the app refuses to serve.
 * Only when NODE_ENV is not "production" may it run with no password (local convenience).
 *
 * This file uses Web Crypto only, so the proxy and the server can both import it.
 */
export const isOpenAccess = () => process.env.PARAGE_OPEN_ACCESS === '1';
/** Fixed identity recorded in the audit log for everything done in open-access mode. */
export const OPEN_USER_ID = '00000000-0000-0000-0000-0000000000a0';

export const OPEN_COOKIE = 'parage_open';
export const OPEN_SESSION_DAYS = 7;
export const MIN_OPEN_PASSWORD = 12;

/**
 * off           – not open-access mode
 * ungated       – open access, no password (only possible outside production)
 * gated         – open access, visitors must enter the shared password
 * misconfigured – production without a usable password: refuse everything
 */
export type OpenGate = 'off' | 'ungated' | 'gated' | 'misconfigured';

export function openGate(): OpenGate {
  if (!isOpenAccess()) return 'off';
  const pw = process.env.PARAGE_OPEN_ACCESS_PASSWORD ?? '';
  const production = process.env.NODE_ENV === 'production';
  if (production) return pw.length >= MIN_OPEN_PASSWORD ? 'gated' : 'misconfigured';
  return pw ? 'gated' : 'ungated';
}

export const OPEN_MISCONFIGURED_MESSAGE =
  `PARAGE_OPEN_ACCESS=1 needs PARAGE_OPEN_ACCESS_PASSWORD (at least ${MIN_OPEN_PASSWORD} characters) in production. Set it and redeploy.`;

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

/** Compares two strings without stopping at the first difference. */
function sameString(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** True when `attempt` is the shared password. Both sides are hashed first so length does not leak. */
export async function checkOpenPassword(attempt: string, password: string): Promise<boolean> {
  if (!password) return false;
  const [a, b] = await Promise.all([hmac(password, 'pw:' + attempt), hmac(password, 'pw:' + password)]);
  return sameString(a, b);
}

/** Cookie value: "<expiry ms>.<signature>". The signature is keyed by the password, so changing the password signs everyone out. */
export async function makeOpenToken(password: string, now = Date.now()): Promise<string> {
  const exp = String(now + OPEN_SESSION_DAYS * 86_400_000);
  return `${exp}.${await hmac(password, 'session:' + exp)}`;
}

export async function verifyOpenToken(token: string | undefined | null, password: string, now = Date.now()): Promise<boolean> {
  if (!token || !password) return false;
  const dot = token.indexOf('.');
  if (dot < 1) return false;
  const exp = token.slice(0, dot), sig = token.slice(dot + 1);
  if (!/^\d{10,16}$/.test(exp) || Number(exp) <= now) return false;
  return sameString(sig, await hmac(password, 'session:' + exp));
}

/** Is this visitor allowed in? `cookie` is the value of OPEN_COOKIE. Ungated (dev) mode lets everyone in. */
export async function openVisitorAllowed(cookie: string | undefined | null): Promise<boolean> {
  const gate = openGate();
  if (gate === 'ungated') return true;
  if (gate !== 'gated') return false;
  return verifyOpenToken(cookie, process.env.PARAGE_OPEN_ACCESS_PASSWORD ?? '');
}
