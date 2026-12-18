import { type NextRequest, NextResponse } from 'next/server';

/**
 * Refuses requests whose Host is not local. Blocks DNS rebinding: a page on
 * another site cannot resolve its own name to 127.0.0.1 and then read pages
 * or call server actions (Next's own CSRF check compares Origin with Host,
 * which rebinding makes equal). Add names with DEPIX_PANEL_ALLOWED_HOSTS.
 */
const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function proxy(request: NextRequest) {
  const host = (request.headers.get('host') ?? '').toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  const extra = (process.env.DEPIX_PANEL_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (name && (LOCAL.has(name) || extra.includes(name))) return NextResponse.next();
  return new NextResponse('Host not allowed', { status: 421 });
}
