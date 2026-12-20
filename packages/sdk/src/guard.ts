import { DepixConfigError, DepixProductionGuardError } from './errors.js';

/**
 * Hosts of the real Pix2DePix API. depix-kit never calls them by itself: the
 * SDK refuses them unless you pass `allowProduction: true`, and the CLI and
 * panel refuse them without any override.
 *
 * The production domain is kept as a hash, so the repository never spells it
 * out. A host is refused when it, or any parent domain of it, hashes to it.
 * @see https://docs.eulen.app/-quickstart-2298356m0
 */
const PRODUCTION_DOMAIN_HASH = 6438793316986921;

/** cyrb53: a small, fast, non-cryptographic 53-bit string hash. */
export function hash53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function isProductionHost(hostname: string): boolean {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  for (let i = 0; i < labels.length; i++) {
    if (hash53(labels.slice(i).join('.')) === PRODUCTION_DOMAIN_HASH) return true;
  }
  return false;
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

/** Host name of a `Host` header value (port and IPv6 brackets removed), lowercased. */
export function hostHeaderName(header: string | null | undefined): string {
  const h = (header ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, Math.max(1, h.indexOf(']')));
  return h.split(':')[0] ?? '';
}

/**
 * True when a `Host` header names this machine (or one of `extra`). Local
 * servers use it against DNS rebinding.
 */
export function isLocalHostHeader(
  header: string | null | undefined,
  extra: readonly string[] = [],
): boolean {
  const name = hostHeaderName(header);
  return name !== '' && (isLoopbackHost(name) || extra.includes(name));
}

/** Parses a comma-separated host list (env var), lowercased, empties dropped. */
export function parseHostList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

export interface BaseUrlPolicy {
  allowProduction?: boolean | undefined;
}

/**
 * Validates and normalizes the API base URL (it must end in `/api`, without a
 * trailing slash: the API does not normalize `//` and answers 404).
 * @see https://docs.eulen.app/-troubleshooting-2300715m0
 */
export function resolveBaseUrl(raw: string, policy: BaseUrlPolicy = {}): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DepixConfigError(`baseUrl is not a valid URL: ${JSON.stringify(raw)}`);
  }
  if (isProductionHost(url.hostname) && policy.allowProduction !== true) {
    throw new DepixProductionGuardError(
      `Refusing to use the production API host "${url.hostname}". Pass allowProduction: true only in your own production code; depix-kit tools never do.`,
    );
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new DepixConfigError(
      'baseUrl must use https (plain http is only allowed for localhost).',
    );
  }
  if (url.search || url.hash)
    throw new DepixConfigError('baseUrl must not have a query or fragment.');
  return url.toString().replace(/\/+$/, '');
}
