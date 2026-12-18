import { cite } from '@depix-kit/sdk';

/**
 * Default per-endpoint limits (requests per minute), refilled continuously.
 * @see https://docs.eulen.app/-api-limits-823358m0
 */
export const DOCUMENTED_LIMITS = {
  ping: 1,
  deposit: 15,
  deposits: 12,
  'deposit-status': 60,
  withdraw: 10,
  'withdraw-status': 60,
  'user-info': 15,
} as const;
export const LIMITS_SOURCE = cite(['LIM']);

export class RateLimiter {
  readonly #buckets = new Map<string, { tokens: number; at: number }>();
  readonly #factor: number;
  constructor(mode: 'documented' | 'strict') {
    this.#factor = mode === 'strict' ? 0.25 : 1;
  }
  /** Returns 0 when allowed, or the seconds to wait. */
  take(route: keyof typeof DOCUMENTED_LIMITS, now: number): number {
    const limit = Math.max(1, Math.floor(DOCUMENTED_LIMITS[route] * this.#factor));
    const perMs = limit / 60_000;
    const b = this.#buckets.get(route) ?? { tokens: limit, at: now };
    b.tokens = Math.min(limit, b.tokens + (now - b.at) * perMs);
    b.at = now;
    this.#buckets.set(route, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return 0;
    }
    return Math.ceil((1 - b.tokens) / perMs / 1000);
  }
}
