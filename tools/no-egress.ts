/**
 * Test guard: refuses any network connection that is not loopback.
 * Loaded as a Vitest setup file in every package, so no test can ever reach
 * a real API (including the production Pix2DePix API) by accident.
 */
import net from 'node:net';

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', '0.0.0.0']);

export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return LOOPBACK.has(h) || h.endsWith('.localhost');
}

class EgressBlockedError extends Error {
  constructor(target: string) {
    super(
      `no-egress: blocked network access to "${target}" during tests (only loopback is allowed)`,
    );
    this.name = 'EgressBlockedError';
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!isLoopbackHost(url.hostname)) throw new EgressBlockedError(url.host);
  return realFetch(input, init);
}) as typeof fetch;

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function patchedConnect(this: net.Socket, ...args: unknown[]) {
  const first = args[0] as { host?: string; path?: string } | number | string;
  let host = 'localhost';
  if (typeof first === 'object' && first !== null) {
    if (first.path) return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
    host = first.host ?? 'localhost';
  } else if (typeof args[1] === 'string') {
    host = args[1];
  }
  if (!isLoopbackHost(host)) throw new EgressBlockedError(host);
  return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;
