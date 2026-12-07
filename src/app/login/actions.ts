'use server';
import { redirect } from 'next/navigation';
import { supabaseServer } from '@/lib/supabase/server';
import { isOpenAccess } from '@/lib/auth/open';

export async function login(_: { error?: string } | undefined, fd: FormData): Promise<{ error?: string }> {
  if (isOpenAccess() || (process.env.PARAGE_DEV_AUTH === '1' && process.env.NODE_ENV !== 'production')) redirect('/');
  const email = String(fd.get('email') ?? '').trim(), password = String(fd.get('password') ?? '');
  if (!email || !password) return { error: 'Enter your email and password' };
  const sb = await supabaseServer();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) return { error: 'Incorrect email or password' };
  redirect('/');
}

export async function logout() {
  if (isOpenAccess()) redirect('/');
  if (process.env.PARAGE_DEV_AUTH !== '1') { const sb = await supabaseServer(); await sb.auth.signOut(); }
  redirect('/login');
}
