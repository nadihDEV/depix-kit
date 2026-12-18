import type { z } from 'zod';
import type { Clock } from './clock.js';
import {
  type DepixError,
  DepixNetworkError,
  DepixResponseShapeError,
  DepixTimeoutError,
} from './errors.js';
import type { Logger } from './log.js';
import { parseErrorResponse } from './parse-error.js';
import {
  actionFor,
  backoffDelay,
  type MethodClass,
  parseRetryAfter,
  type RetryOptions,
  type RetryRuleName,
  ruleForStatus,
} from './retry.js';

/** Correlation data returned with every successful call. Quote it to support. */
export interface ResponseMeta {
  /** `X-Request-ID`: unique per HTTP request; a retry gets a new one. */
  requestId: string | undefined;
  /** `X-Nonce`: server-side correlation value. Not an idempotency key. */
  nonce: string | undefined;
  /** HTTP attempts made, first one included. */
  attempts: number;
  durationMs: number;
}

export interface Timeouts {
  /** GET calls. Default 15 000 ms. */
  readMs?: number;
  /** POST /deposit and /withdraw. Default 45 000 ms. */
  writeMs?: number;
  /** Auth endpoints. Default 15 000 ms. */
  authMs?: number;
}

/** @assumption The docs give no recommended client timeout; these defaults are configurable. */
export const DEFAULT_TIMEOUTS: Required<Timeouts> = {
  readMs: 15_000,
  writeMs: 45_000,
  authMs: 15_000,
};

export interface TokenProvider {
  getAccessToken(signal?: AbortSignal): Promise<string>;
  /** Marks the token as rejected so the next call renews it. */
  invalidate(token: string): void;
}

export interface TransportConfig {
  baseUrl: string;
  fetch: typeof fetch;
  clock: Clock;
  logger: Logger;
  timeouts: Required<Timeouts>;
  retry: Required<RetryOptions>;
  userAgent: string;
}

export interface RequestSpec<S extends z.ZodType> {
  method: 'GET' | 'POST';
  path: string;
  methodClass: MethodClass;
  query?: Record<string, string | undefined>;
  body?: unknown;
  schema: S;
  tokens?: TokenProvider;
  signal?: AbortSignal | undefined;
}

export class Transport {
  readonly config: TransportConfig;
  constructor(config: TransportConfig) {
    this.config = config;
  }

  url(path: string, query?: Record<string, string | undefined>): string {
    const u = new URL(`${this.config.baseUrl}/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, v);
    return u.toString();
  }

  /** Sends the request applying the retry table. Returns the parsed body. */
  async request<S extends z.ZodType>(
    spec: RequestSpec<S>,
  ): Promise<{ body: z.output<S>; meta: ResponseMeta }> {
    const { clock, retry, logger } = this.config;
    const started = clock.now();
    let attempts = 0;
    let writeRetries = 0;
    let refreshed = false;

    for (;;) {
      attempts++;
      const outcome = await this.once(spec);
      if (outcome.ok) {
        return {
          body: outcome.body,
          meta: { ...outcome.meta, attempts, durationMs: clock.now() - started },
        };
      }
      const { error, rule } = outcome;
      let action = actionFor(rule, spec.methodClass);
      if (spec.methodClass === 'auth' && rule === 'unauthorized') action = 'fail';

      logger.debug('depix.request.failed', {
        path: spec.path,
        attempt: attempts,
        kind: error.kind,
        httpStatus: error.httpStatus,
        rule,
        action,
        requestId: error.requestId,
      });

      if (action === 'refresh_then_retry' && spec.tokens && !refreshed && outcome.token) {
        refreshed = true;
        spec.tokens.invalidate(outcome.token);
        continue;
      }
      if (action === 'retry_after') {
        const delay = error.retryAfterMs ?? backoffDelay(attempts, retry);
        const budgetOk =
          spec.methodClass === 'write'
            ? writeRetries < retry.maxWriteRetries
            : attempts < retry.maxReadAttempts;
        if (budgetOk && delay <= retry.maxRetryAfterMs) {
          if (spec.methodClass === 'write') writeRetries++;
          await clock.sleep(delay, spec.signal);
          continue;
        }
      }
      if (action === 'backoff' && attempts < retry.maxReadAttempts) {
        await clock.sleep(backoffDelay(attempts, retry), spec.signal);
        continue;
      }
      throw error;
    }
  }

  private async once<S extends z.ZodType>(
    spec: RequestSpec<S>,
  ): Promise<
    | { ok: true; body: z.output<S>; meta: Omit<ResponseMeta, 'attempts' | 'durationMs'> }
    | { ok: false; error: DepixError; rule: RetryRuleName; token?: string | undefined }
  > {
    const { timeouts, clock } = this.config;
    const timeoutMs =
      spec.methodClass === 'write'
        ? timeouts.writeMs
        : spec.methodClass === 'auth'
          ? timeouts.authMs
          : timeouts.readMs;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = spec.signal ? AbortSignal.any([spec.signal, timeoutSignal]) : timeoutSignal;
    const isWrite = spec.methodClass === 'write';

    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': this.config.userAgent,
    };
    let token: string | undefined;
    if (spec.tokens) {
      token = await spec.tokens.getAccessToken(spec.signal);
      headers.authorization = `Bearer ${token}`;
    }
    if (spec.body !== undefined) headers['content-type'] = 'application/json';

    let res: Response;
    try {
      res = await this.config.fetch(this.url(spec.path, spec.query), {
        method: spec.method,
        headers,
        ...(spec.body === undefined ? {} : { body: JSON.stringify(spec.body) }),
        signal,
      });
    } catch (cause) {
      if (spec.signal?.aborted) throw spec.signal.reason;
      const outcome = isWrite ? 'indeterminate' : 'retryable';
      const error = timeoutSignal.aborted
        ? new DepixTimeoutError('timeout', `Request timed out after ${timeoutMs} ms`, {
            outcome,
            cause,
          })
        : new DepixNetworkError('network', 'Network error before a response was received', {
            outcome,
            cause,
          });
      return { ok: false, error, rule: 'network', token };
    }

    const requestId = res.headers.get('x-request-id') ?? undefined;
    const nonce = res.headers.get('x-nonce') ?? undefined;
    let text: string;
    try {
      text = await res.text();
    } catch (cause) {
      const outcome = isWrite ? 'indeterminate' : 'retryable';
      const error = new DepixNetworkError(
        'network',
        'Connection dropped while reading the response',
        {
          outcome,
          cause,
          httpStatus: res.status,
          requestId,
          nonce,
        },
      );
      return { ok: false, error, rule: 'network', token };
    }

    if (res.ok) {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (cause) {
        return {
          ok: false,
          error: new DepixResponseShapeError(
            'response_shape',
            'Expected JSON in a successful response',
            {
              outcome: isWrite ? 'indeterminate' : 'final',
              httpStatus: res.status,
              requestId,
              nonce,
              cause,
            },
          ),
          rule: isWrite ? 'server_error' : 'final',
          token,
        };
      }
      const parsed = spec.schema.safeParse(json);
      if (!parsed.success) {
        return {
          ok: false,
          error: new DepixResponseShapeError(
            'response_shape',
            `Response does not match the documented schema: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
            {
              outcome: isWrite ? 'indeterminate' : 'final',
              httpStatus: res.status,
              requestId,
              nonce,
            },
          ),
          rule: isWrite ? 'server_error' : 'final',
          token,
        };
      }
      return { ok: true, body: parsed.data, meta: { requestId, nonce } };
    }

    const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'), clock.now());
    const error = parseErrorResponse({
      status: res.status,
      text,
      contentType: res.headers.get('content-type'),
      method: spec.methodClass,
      requestId,
      nonce,
      retryAfterMs,
    });
    let rule = ruleForStatus(res.status, retryAfterMs !== undefined);
    if (error.kind === 'edge_rejection') {
      // A non-JSON 4xx never reached the API. A non-JSON 5xx from the edge may
      // hide an origin timeout, so it is handled like a server error.
      rule = res.status >= 500 ? 'server_error' : 'edge_rejection';
    }
    return { ok: false, error, rule, token };
  }
}
