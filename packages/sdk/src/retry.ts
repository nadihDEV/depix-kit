import { cite, type SourceMeta } from './sources.js';

export type MethodClass = 'read' | 'write' | 'auth';

/** What the transport does with a response or failure. */
export type RetryAction =
  /** Retry after the `Retry-After` delay (or backoff if absent). */
  | 'retry_after'
  /** Retry with exponential backoff + jitter. */
  | 'backoff'
  /** Refresh the access token, then retry once. */
  | 'refresh_then_retry'
  /** Stop. Surface an indeterminate-operation error. */
  | 'indeterminate'
  /** Stop. Surface the typed error. */
  | 'fail';

export interface RetryRule extends SourceMeta {
  /** Human-readable situation, used in docs and test names. */
  when: string;
  read: RetryAction;
  write: RetryAction;
}

/**
 * The retry policy, as data. Every row cites the docs. There is no
 * idempotency key in this API, so writes are never repeated unless the API
 * guarantees nothing was created.
 */
export const RETRY_RULES = {
  unauthorized: {
    when: '401 (token missing, expired or revoked)',
    read: 'refresh_then_retry',
    write: 'refresh_then_retry',
    ...cite(['AUTH', 'ERR'], {
      assumption:
        'A 401 is returned before the operation is processed, so retrying a write after refresh cannot duplicate it.',
    }),
  },
  rate_limited: {
    when: '429 with Retry-After',
    read: 'retry_after',
    write: 'retry_after',
    ...cite(['ERR', 'LIM']),
  },
  maintenance: {
    when: '503 with Retry-After (maintenance freeze, nothing was created)',
    read: 'retry_after',
    write: 'retry_after',
    ...cite(['ERR', 'RETRY']),
  },
  server_error: {
    when: '500, 502, or 503 without Retry-After (timeout: the operation may exist)',
    read: 'backoff',
    write: 'indeterminate',
    ...cite(['ERR', 'RETRY', 'TS']),
  },
  network: {
    when: 'connection failure or client timeout before a response',
    read: 'backoff',
    write: 'indeterminate',
    ...cite(['RETRY'], {
      assumption: 'A lost connection on a write is treated like a 503 timeout.',
    }),
  },
  final: {
    when: '400, 403, 404, 413, 415, 422 (compliance), 520 (business rejection)',
    read: 'fail',
    write: 'fail',
    ...cite(['ERR', 'RETRY']),
  },
  edge_rejection: {
    when: 'non-JSON response (CDN rejected the request)',
    read: 'fail',
    write: 'fail',
    ...cite(['FW'], {
      assumption: 'An edge rejection never reached the API, so a write is not indeterminate.',
    }),
  },
} as const satisfies Record<string, RetryRule>;

export type RetryRuleName = keyof typeof RETRY_RULES;

/** Picks the rule for an HTTP status. `hasRetryAfter` distinguishes the two 503s. */
export function ruleForStatus(status: number, hasRetryAfter: boolean): RetryRuleName {
  if (status === 401) return 'unauthorized';
  if (status === 429) return 'rate_limited';
  if (status === 503) return hasRetryAfter ? 'maintenance' : 'server_error';
  if (status === 500 || status === 502 || status === 504) return 'server_error';
  return 'final';
}

export function actionFor(rule: RetryRuleName, method: MethodClass): RetryAction {
  const r: RetryRule = RETRY_RULES[rule];
  return method === 'read' ? r.read : r.write;
}

/** Retry tuning. Defaults are configurable assumptions; the docs give no numbers. */
export interface RetryOptions {
  /** Max attempts for read calls, first one included. Default 4. */
  maxReadAttempts?: number;
  /** Max extra attempts for writes after a Retry-After (only when nothing was created). Default 1. */
  maxWriteRetries?: number;
  /** Backoff base in ms. Default 500. */
  baseDelayMs?: number;
  /** Backoff ceiling in ms. Default 30 000. */
  maxDelayMs?: number;
  /** Longest Retry-After the SDK will wait; above it, the error is thrown. Default 60 000. */
  maxRetryAfterMs?: number;
  /** Random source for jitter (tests). */
  random?: () => number;
}

export const DEFAULT_RETRY: Required<RetryOptions> = {
  maxReadAttempts: 4,
  maxWriteRetries: 1,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  maxRetryAfterMs: 60_000,
  random: Math.random,
};

/** Exponential backoff with full jitter. `attempt` starts at 1. */
export function backoffDelay(attempt: number, opts: Required<RetryOptions>): number {
  const cap = Math.min(opts.maxDelayMs, opts.baseDelayMs * 2 ** (attempt - 1));
  return Math.floor(opts.random() * cap);
}

/** Parses `Retry-After` (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
