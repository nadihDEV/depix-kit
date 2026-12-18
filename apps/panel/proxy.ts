import { isLocalHostHeader, parseHostList } from '@depix-kit/sdk';
import { type NextRequest, NextResponse } from 'next/server';

/**
 * Refuses requests whose Host is not local. Blocks DNS rebinding: a page on
 * another site cannot resolve its own name to 127.0.0.1 and then read pages
 * or call server actions (Next's own CSRF check compares Origin with Host,
 * which rebinding makes equal). Add names with DEPIX_PANEL_ALLOWED_HOSTS.
 */
export function proxy(request: NextRequest) {
  const extra = parseHostList(process.env.DEPIX_PANEL_ALLOWED_HOSTS);
  if (isLocalHostHeader(request.headers.get('host'), extra)) return NextResponse.next();
  return new NextResponse('Host not allowed', { status: 421 });
}
