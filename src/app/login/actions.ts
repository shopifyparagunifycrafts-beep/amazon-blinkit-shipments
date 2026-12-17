'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { supabaseServer } from '@/lib/supabase/server';
import { checkOpenPassword, isOpenAccess, makeOpenToken, openGate, OPEN_COOKIE, OPEN_MISCONFIGURED_MESSAGE, OPEN_SESSION_DAYS } from '@/lib/auth/open';

/** Failed shared-password attempts per visitor address. Per server instance only (a serverless host keeps several), so it slows guessing rather than stopping it. */
const failures = new Map<string, { n: number; resetAt: number }>();
const MAX_FAILURES = 8, WINDOW_MS = 15 * 60_000;

async function visitorKey() {
  const h = await headers();
  return (h.get('x-forwarded-for')?.split(',')[0] ?? h.get('x-real-ip') ?? 'unknown').trim();
}

/** Open-access mode: the visitor enters the shared password and gets a signed cookie. */
async function openLogin(fd: FormData): Promise<{ error?: string }> {
  const gate = openGate();
  if (gate === 'ungated') redirect('/');
  if (gate !== 'gated') return { error: OPEN_MISCONFIGURED_MESSAGE };
  const key = await visitorKey(), now = Date.now();
  const f = failures.get(key);
  if (f && f.resetAt > now && f.n >= MAX_FAILURES) return { error: 'Too many wrong passwords. Try again in 15 minutes.' };
  const password = process.env.PARAGE_OPEN_ACCESS_PASSWORD!;
  if (!(await checkOpenPassword(String(fd.get('password') ?? ''), password))) {
    failures.set(key, f && f.resetAt > now ? { n: f.n + 1, resetAt: f.resetAt } : { n: 1, resetAt: now + WINDOW_MS });
    if (failures.size > 5000) for (const [k, v] of failures) if (v.resetAt <= now) failures.delete(k);
    await new Promise(r => setTimeout(r, 600)); // a wrong guess costs time
    return { error: 'Incorrect password' };
  }
  failures.delete(key);
  (await cookies()).set(OPEN_COOKIE, await makeOpenToken(password), {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: OPEN_SESSION_DAYS * 86_400,
  });
  redirect('/');
}

export async function login(_: { error?: string } | undefined, fd: FormData): Promise<{ error?: string }> {
  if (isOpenAccess()) return openLogin(fd);
  if (process.env.PARAGE_DEV_AUTH === '1' && process.env.NODE_ENV !== 'production') redirect('/');
  const email = String(fd.get('email') ?? '').trim(), password = String(fd.get('password') ?? '');
  if (!email || !password) return { error: 'Enter your email and password' };
  const sb = await supabaseServer();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) return { error: 'Incorrect email or password' };
  redirect('/');
}

export async function logout() {
  if (isOpenAccess()) {
    (await cookies()).delete(OPEN_COOKIE);
    redirect(openGate() === 'gated' ? '/login' : '/');
  }
  if (process.env.PARAGE_DEV_AUTH !== '1') { const sb = await supabaseServer(); await sb.auth.signOut(); }
  redirect('/login');
}
