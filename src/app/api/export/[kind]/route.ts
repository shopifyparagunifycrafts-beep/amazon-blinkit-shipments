import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth/session';
import { can } from '@/lib/auth/permissions';
import { toXlsx } from '@/lib/export';
import { EXPORTS } from '@/lib/services/exports';
import { today } from '@/lib/cn';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<{ kind: string }> }) {
  const { kind } = await ctx.params;
  const def = Object.prototype.hasOwnProperty.call(EXPORTS, kind) ? EXPORTS[kind] : null;
  if (!def) return NextResponse.json({ error: 'Unknown export' }, { status: 404 });
  const user = await getCurrentUser();
  if (!user || !user.active) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  if (!can(user, def.module, 'read')) return NextResponse.json({ error: 'Not permitted' }, { status: 403 });
  const sheets = await getDb().tx(null, tx => def.build(tx, new URL(req.url).searchParams));
  const body = toXlsx(sheets);
  return new NextResponse(new Uint8Array(body), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${def.file}-${today()}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  });
}
