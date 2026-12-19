/** Shown at once while a page's data is being read, so a click on the menu responds instantly instead of freezing on the old page. */
export default function Loading() {
  return (
    <div className="animate-pulse" role="status" aria-label="Loading">
      <div className="mb-5 h-6 w-56 rounded bg-slate-200" />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <div key={i} className="h-20 rounded-lg border border-border bg-slate-100" />)}</div>
      <div className="mb-3 h-9 w-full max-w-xl rounded bg-slate-100" />
      <div className="space-y-2 rounded-lg border border-border bg-panel p-3">{Array.from({ length: 8 }, (_, i) => <div key={i} className="h-6 rounded bg-slate-100" />)}</div>
    </div>
  );
}
