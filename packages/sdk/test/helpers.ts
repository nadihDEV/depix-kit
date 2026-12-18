import { createDepixClient, type DepixClientOptions } from '../src/index.js';
import { FakeClock } from '../src/testing.js';

export const BASE = 'http://127.0.0.1:4010/api';
export const CREDS = { clientId: 'test-client-FICTICIO', clientSecret: 'test-secret-FICTICIO' };

export type Handler = (req: Request, url: URL, body: unknown) => Response | Promise<Response>;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'x-request-id': `req-${status}`,
      'x-nonce': 'nonce-1',
      ...headers,
    },
  });
}

export function ok(response: unknown, headers: Record<string, string> = {}): Response {
  return json({ response, async: false }, 200, headers);
}

export function apiError(
  status: number,
  response: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return json({ response, async: false }, status, headers);
}

export function tokenBody(n: number, expiresIn = 900) {
  return {
    access_token: `access-${n}`,
    token_type: 'Bearer',
    expires_in: expiresIn,
    refresh_token: `refresh-${n}`,
    refresh_expires_in: 604800,
    scope: ['deposit', 'withdrawal', 'user'],
  };
}

/**
 * Scripted fake of the API: routes by path, logs every call, serves auth
 * automatically unless a route overrides it.
 */
export function fakeApi(routes: Record<string, Handler | Handler[]>) {
  const calls: { method: string; path: string; body: unknown; auth: string | null }[] = [];
  let tokenSeq = 0;
  const counters = new Map<string, number>();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\//, '');
    const text = await req.text();
    const body = text ? JSON.parse(text) : undefined;
    calls.push({ method: req.method, path, body, auth: req.headers.get('authorization') });
    let route = routes[path];
    if (Array.isArray(route)) {
      const i = counters.get(path) ?? 0;
      counters.set(path, i + 1);
      route = route[Math.min(i, route.length - 1)];
    }
    if (route) return route(req, url, body);
    if (path === 'v2/auth/login' || path === 'v2/auth/refresh') return json(tokenBody(++tokenSeq));
    if (path === 'v2/auth/logout') return new Response(null, { status: 204 });
    return json({ response: { errorMessage: 'not found' } }, 404);
  }) as typeof fetch;
  return {
    fetch: fetchImpl,
    calls,
    apiCalls: () => calls.filter((c) => !c.path.startsWith('v2/auth')),
  };
}

export function makeClient(
  api: ReturnType<typeof fakeApi>,
  extra: Partial<DepixClientOptions> = {},
) {
  const clock = new FakeClock();
  const client = createDepixClient({
    baseUrl: BASE,
    credentials: CREDS,
    fetch: api.fetch,
    clock,
    retry: { random: () => 0.5 },
    ...extra,
  });
  return { client, clock };
}

export const DEPOSIT_STATUS = {
  qrId: 'sim-qr-0001',
  status: 'pending',
  valueInCents: 15000,
  payerName: 'FICTÍCIO Maria Exemplo',
  payerTaxNumber: '11111111111',
  payerEUID: '',
  pixKey: 'pix@exemplo.invalid',
  expiration: '2026-01-01T00:20:00-03:00',
};

export const WITHDRAW_STATUS = {
  id: 'sim-wd-0001',
  pixKey: 'pix@exemplo.invalid',
  status: 'sent',
  expiration: '2026-01-01T00:20:00-03:00',
  depositAddress: 'ex1qfakefakefake',
  depositAmountInCents: 124647,
  payoutAmountInCents: 123400,
};
