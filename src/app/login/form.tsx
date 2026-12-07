'use client';
import { useActionState } from 'react';
import { login } from './actions';
import { btnCls, inputCls } from '@/components/ui';

export function LoginForm() {
  const [state, action, pending] = useActionState(login, undefined);
  return (
    <form action={action} className="space-y-3">
      <label className="block text-sm font-medium">Email<input name="email" type="email" autoComplete="username" required className={inputCls + ' mt-1 h-9 w-full'} /></label>
      <label className="block text-sm font-medium">Password<input name="password" type="password" autoComplete="current-password" required className={inputCls + ' mt-1 h-9 w-full'} /></label>
      {state?.error && <p className="text-sm text-red-600" role="alert">{state.error}</p>}
      <button className={btnCls('primary') + ' h-9 w-full'} disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
    </form>
  );
}
