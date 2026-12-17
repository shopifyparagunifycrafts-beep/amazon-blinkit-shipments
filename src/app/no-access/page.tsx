import { logout } from '../login/actions';
import { btnCls } from '@/components/ui';

/** Shown to someone who is signed in but has no active profile (not created on the Users page, or deactivated). */
export default function NoAccessPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold">No access</h1>
        <p className="mb-5 mt-1 text-sm text-muted">
          You are signed in, but this account has no active profile in Parage Ops. Ask a Super Admin to create or re-activate it on the Users page, then sign in again.
        </p>
        <form action={logout}><button className={btnCls('primary') + ' h-9 w-full'}>Sign out</button></form>
      </div>
    </div>
  );
}
