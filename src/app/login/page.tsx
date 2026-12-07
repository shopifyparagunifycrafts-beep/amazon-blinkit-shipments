import { LoginForm } from './form';

export default function LoginPage() {
  const dev = process.env.PARAGE_DEV_AUTH === '1' && process.env.NODE_ENV !== 'production';
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold">Parage Unify Crafts</h1>
        <p className="mb-5 text-sm text-muted">Inventory, shipments & purchase planning</p>
        {dev && <p className="mb-4 rounded-md bg-amber-50 p-2 text-xs text-amber-900">Local development mode: no password is checked. This is disabled in production.</p>}
        <LoginForm />
      </div>
    </div>
  );
}
