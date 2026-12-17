import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isOpenAccess, openGate, openVisitorAllowed, OPEN_COOKIE, OPEN_MISCONFIGURED_MESSAGE } from '@/lib/auth/open';

/**
 * Keeps the Supabase session fresh and sends visitors without a session to /login.
 * This is only an optimistic redirect — real authorisation happens in requireAccess() on the server.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  if (isOpenAccess()) {
    const gate = openGate();
    if (gate === 'misconfigured') return new NextResponse(OPEN_MISCONFIGURED_MESSAGE, { status: 503 });
    const onLogin = request.nextUrl.pathname.startsWith('/login');
    // ungated (non-production only) has nothing to log in to; gated needs the shared-password cookie
    const allowed = await openVisitorAllowed(request.cookies.get(OPEN_COOKIE)?.value);
    if (!allowed && !onLogin) { const to = request.nextUrl.clone(); to.pathname = '/login'; to.search = ''; return NextResponse.redirect(to); }
    if (allowed && onLogin) { const to = request.nextUrl.clone(); to.pathname = '/'; to.search = ''; return NextResponse.redirect(to); }
    return response;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return response;
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  if (!data.user && !path.startsWith('/login')) {
    const to = request.nextUrl.clone(); to.pathname = '/login'; to.search = '';
    return NextResponse.redirect(to);
  }
  if (data.user && path.startsWith('/login')) {
    const to = request.nextUrl.clone(); to.pathname = '/'; to.search = '';
    return NextResponse.redirect(to);
  }
  return response;
}

// Skips only Next's own assets and real image files. The dots MUST be written "\\." (a lone "\." in a string literal is just "."),
// otherwise any route ending in "svg", "png", … would silently bypass this proxy. Next needs this literal inline (statically analysed).
export const config = { matcher: ['/((?!_next/static|_next/image|favicon\\.ico$|.*\\.(?:svg|png|jpe?g|gif|webp|ico)$).*)'] };
