import type { z } from 'zod';
import { type ChecksumMode, checkSplit, validateAddress } from './address/validate.js';
import type { AttemptHook, OperationAttempt, WriteOperation } from './attempts.js';
import { type ClientCredentials, MemoryTokenStore, TokenManager, type TokenStore } from './auth.js';
import { type Clock, systemClock } from './clock.js';
import {
  DepixConfigError,
  DepixError,
  DepixIndeterminateOperationError,
  DepixLocalValidationError,
} from './errors.js';
import { resolveBaseUrl } from './guard.js';
import { type Logger, noopLogger, redact, redactingLogger } from './log.js';
import { DEFAULT_RETRY, type RetryOptions } from './retry.js';
import {
  PingResponseSchema,
  type PingResult,
  type UserInfo,
  UserInfoResponseSchema,
} from './schemas/account.js';
import {
  DEPOSITS_PAGE_CAP,
  type DepositCreated,
  DepositCreatedResponseSchema,
  type DepositListItem,
  DepositListResponseSchema,
  type DepositRequest,
  DepositRequestSchema,
  type DepositStatusObj,
  DepositStatusResponseSchema,
} from './schemas/deposit.js';
import type { KnownDepositStatus } from './schemas/statuses.js';
import {
  type WithdrawCreated,
  WithdrawCreatedResponseSchema,
  type WithdrawRequest,
  WithdrawRequestSchema,
  type WithdrawStatusObj,
  WithdrawStatusResponseSchema,
} from './schemas/withdraw.js';
import { DEFAULT_TIMEOUTS, type ResponseMeta, type Timeouts, Transport } from './transport.js';

export const SDK_VERSION = '0.1.0';

export interface DepixClientOptions {
  /**
   * API base URL, ending in `/api`. Required: there is no default, so the SDK
   * can never hit the production API by accident. For local work, point it at
   * the depix-kit simulator (`http://127.0.0.1:4010/api`).
   */
  baseUrl: string;
  /** From `/addclientcredentials` in the Telegram bot. Never commit them. */
  credentials: ClientCredentials;
  /** Must be true to use the production API host. depix-kit tools never set it. */
  allowProduction?: boolean;
  tokenStore?: TokenStore;
  logger?: Logger;
  clock?: Clock;
  fetch?: typeof fetch;
  timeouts?: Timeouts;
  retry?: RetryOptions;
  /** Address checksum check before sending (default `warn`). */
  addressChecksum?: ChecksumMode;
  /** Called before and after every deposit/withdraw call. Persist the attempt. */
  onAttempt?: AttemptHook;
  /** The SDK refuses to run in a browser, where it would expose the client secret. */
  dangerouslyAllowBrowser?: boolean;
  /** Local ids for attempts. Default `crypto.randomUUID()`. */
  newId?: () => string;
}

/** A successful call: the `response` payload plus correlation data. */
export interface DepixResult<T> {
  data: T;
  meta: ResponseMeta;
}

/** A successful write: also returns the attempt record. */
export interface DepixWriteResult<T> extends DepixResult<T> {
  attempt: OperationAttempt;
}

export interface DepositsQuery {
  /** Inclusive. `YYYY-MM-DD` or RFC 3339. */
  start: string | Date;
  /** Exclusive. `YYYY-MM-DD` or RFC 3339. */
  end: string | Date;
  status?: KnownDepositStatus;
}

export type RecoveryResult =
  | { kind: 'found'; deposit: DepositStatusObj; scanned: number }
  | { kind: 'ambiguous'; candidates: DepositStatusObj[]; scanned: number }
  | { kind: 'not_found'; scanned: number; truncated: boolean };

export interface RecoveryOptions {
  /** Deposit ids you already know about (excluded from candidates). */
  knownIds?: Iterable<string>;
  /** Window margin before the attempt started. Default 2 min. */
  marginBeforeMs?: number;
  /** Window margin after the attempt finished. Default 5 min. */
  marginAfterMs?: number;
  /** Max `GET /deposit-status` calls (rate limit is 60/min). Default 20. */
  maxCandidates?: number;
  signal?: AbortSignal;
}

function toApiDate(d: string | Date): string {
  return d instanceof Date ? d.toISOString() : d;
}

function localIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

/**
 * Typed client for the Pix2DePix API.
 *
 * Writes (`deposit`, `withdraw`) are never retried blindly: the API has no
 * idempotency key, so a write whose outcome is unknown throws
 * {@link DepixIndeterminateOperationError} carrying the attempt record.
 * @see https://docs.eulen.app/-synchronous-requests-safe-retries-781991m0
 */
export class DepixClient {
  readonly #transport: Transport;
  readonly #tokens: TokenManager;
  readonly #logger: Logger;
  readonly #clock: Clock;
  readonly #checksum: ChecksumMode;
  readonly #onAttempt: AttemptHook | undefined;
  readonly #newId: () => string;

  constructor(options: DepixClientOptions) {
    const g = globalThis as { window?: unknown; document?: unknown };
    if (
      g.window !== undefined &&
      g.document !== undefined &&
      options.dangerouslyAllowBrowser !== true
    ) {
      throw new DepixConfigError(
        'The depix-kit SDK must run on a server: in a browser it would expose your client secret.',
      );
    }
    if (!options.credentials?.clientId || !options.credentials?.clientSecret) {
      throw new DepixConfigError('credentials.clientId and credentials.clientSecret are required.');
    }
    const baseUrl = resolveBaseUrl(options.baseUrl, { allowProduction: options.allowProduction });
    this.#clock = options.clock ?? systemClock;
    this.#logger = redactingLogger(options.logger ?? noopLogger);
    this.#checksum = options.addressChecksum ?? 'warn';
    this.#onAttempt = options.onAttempt;
    this.#newId = options.newId ?? (() => crypto.randomUUID());
    this.#transport = new Transport({
      baseUrl,
      fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
      clock: this.#clock,
      logger: this.#logger,
      timeouts: { ...DEFAULT_TIMEOUTS, ...options.timeouts },
      retry: { ...DEFAULT_RETRY, ...options.retry },
      userAgent: `depix-kit-sdk/${SDK_VERSION} (unofficial)`,
    });
    this.#tokens = new TokenManager({
      transport: this.#transport,
      credentials: options.credentials,
      store: options.tokenStore ?? new MemoryTokenStore(),
      clock: this.#clock,
      logger: this.#logger,
    });
  }

  async #get<S extends z.ZodType<{ response: unknown }>>(
    path: string,
    schema: S,
    query?: Record<string, string | undefined>,
    signal?: AbortSignal,
  ): Promise<DepixResult<z.output<S>['response']>> {
    const { body, meta } = await this.#transport.request({
      method: 'GET',
      path,
      methodClass: 'read',
      schema,
      tokens: this.#tokens,
      signal,
      ...(query ? { query } : {}),
    });
    return { data: (body as { response: z.output<S>['response'] }).response, meta };
  }

  /** `GET /ping`: validates the token and echoes its claims. Rate limit: 1/min. */
  ping(signal?: AbortSignal): Promise<DepixResult<PingResult>> {
    return this.#get('ping', PingResponseSchema, undefined, signal);
  }

  /** `GET /user-info`: the payer's daily limits (scope `user`). */
  userInfo(params: { euid: string }, signal?: AbortSignal): Promise<DepixResult<UserInfo>> {
    return this.#get('user-info', UserInfoResponseSchema, { euid: params.euid }, signal);
  }

  /** `GET /deposit-status`. A missing id answers 520 `DEPOSIT_NOT_FOUND`. */
  depositStatus(id: string, signal?: AbortSignal): Promise<DepixResult<DepositStatusObj>> {
    return this.#get('deposit-status', DepositStatusResponseSchema, { id }, signal);
  }

  /** `GET /withdraw-status`. */
  withdrawStatus(id: string, signal?: AbortSignal): Promise<DepixResult<WithdrawStatusObj>> {
    return this.#get('withdraw-status', WithdrawStatusResponseSchema, { id }, signal);
  }

  /**
   * `GET /deposits`: up to 200 rows, no pagination. Use
   * {@link DepixClient.depositsAll} to split the window automatically.
   */
  deposits(query: DepositsQuery, signal?: AbortSignal): Promise<DepixResult<DepositListItem[]>> {
    return this.#get(
      'deposits',
      DepositListResponseSchema,
      { start: toApiDate(query.start), end: toApiDate(query.end), status: query.status },
      signal,
    );
  }

  /**
   * Lists every deposit in `[start, end)`, bisecting the window whenever a
   * query returns the 200-row cap. `truncated` is true when even the smallest
   * window (`minWindowMs`, default 1 min) was full.
   */
  async depositsAll(
    query: { start: Date; end: Date; status?: KnownDepositStatus; minWindowMs?: number },
    signal?: AbortSignal,
  ): Promise<{ items: DepositListItem[]; truncated: boolean; queries: number }> {
    const minWindow = query.minWindowMs ?? 60_000;
    const seen = new Map<string, DepositListItem>();
    let truncated = false;
    let queries = 0;
    const walk = async (start: number, end: number): Promise<void> => {
      queries++;
      const { data } = await this.deposits(
        {
          start: new Date(start),
          end: new Date(end),
          ...(query.status ? { status: query.status } : {}),
        },
        signal,
      );
      if (data.length >= DEPOSITS_PAGE_CAP && end - start > minWindow) {
        const mid = start + Math.floor((end - start) / 2);
        await walk(start, mid);
        await walk(mid, end);
        return;
      }
      if (data.length >= DEPOSITS_PAGE_CAP) truncated = true;
      for (const item of data) seen.set(item.qrId, item);
    };
    await walk(query.start.getTime(), query.end.getTime());
    return { items: [...seen.values()], truncated, queries };
  }

  /**
   * `POST /deposit`: creates a Pix QR code. Validated locally first.
   * Throws {@link DepixIndeterminateOperationError} when the outcome is
   * unknown; then call {@link DepixClient.recoverDeposit} instead of resending.
   */
  async deposit(
    request: DepositRequest,
    signal?: AbortSignal,
  ): Promise<DepixWriteResult<DepositCreated>> {
    const parsed = DepositRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new DepixLocalValidationError('Invalid deposit request', localIssues(parsed.error));
    }
    const body = parsed.data;
    const issues: { path: string; message: string }[] = [];
    for (const [field, value, purpose] of [
      ['depixAddress', body.depixAddress, 'deposit'],
      ['depixSplitAddress', body.depixSplitAddress, 'split'],
    ] as const) {
      if (value === undefined) continue;
      const v = validateAddress(value, { purpose, checksum: this.#checksum });
      if (!v.valid) issues.push({ path: field, message: v.message });
      for (const w of v.warnings) this.#logger.warn('depix.address.warning', { field, warning: w });
    }
    if (body.depixSplitAddress !== undefined) {
      const s = checkSplit(body.depixAddress, body.depixSplitAddress);
      if (s) issues.push({ path: 'depixSplitAddress', message: s.message });
    }
    if (issues.length) throw new DepixLocalValidationError('Invalid deposit request', issues);

    return this.#write(
      'deposit',
      'deposit',
      body,
      DepositCreatedResponseSchema,
      (r) => r.id,
      {
        amountInCents: body.amountInCents,
        ...(body.timeout === undefined ? {} : { timeoutSeconds: body.timeout }),
      },
      signal,
    );
  }

  /**
   * `POST /withdraw`: creates a DePix → Pix payout. Fund it by sending DePix
   * on Liquid to the returned `depositAddress` before it expires.
   *
   * There is no endpoint to list withdrawals, so a lost response cannot be
   * recovered through the API. Always send `timeout`: if the outcome is
   * unknown, the phantom withdrawal expires unfunded after it, and only then
   * is a new one safe.
   */
  async withdraw(
    request: WithdrawRequest,
    signal?: AbortSignal,
  ): Promise<DepixWriteResult<WithdrawCreated>> {
    const parsed = WithdrawRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new DepixLocalValidationError('Invalid withdraw request', localIssues(parsed.error));
    }
    const body = parsed.data;
    if (body.refundAddress !== undefined) {
      const v = validateAddress(body.refundAddress, {
        purpose: 'refund',
        checksum: this.#checksum,
      });
      if (!v.valid) {
        throw new DepixLocalValidationError('Invalid withdraw request', [
          { path: 'refundAddress', message: v.message },
        ]);
      }
    }
    if (body.timeout === undefined) {
      this.#logger.warn('depix.withdraw.no_timeout', {
        hint: 'Send `timeout` so a withdrawal with an unknown outcome has a known expiry.',
      });
    }
    const amount = body.depositAmountInCents ?? body.payoutAmountInCents;
    return this.#write(
      'withdraw',
      'withdraw',
      body,
      WithdrawCreatedResponseSchema,
      (r) => r.withdrawalId,
      {
        ...(amount === undefined ? {} : { amountInCents: amount }),
        ...(body.timeout === undefined ? {} : { timeoutSeconds: body.timeout }),
      },
      signal,
    );
  }

  async #write<S extends z.ZodType<{ response: T }>, T>(
    op: WriteOperation,
    path: string,
    body: Record<string, unknown>,
    schema: S,
    remoteId: (r: T) => string,
    match: OperationAttempt['match'],
    signal?: AbortSignal,
  ): Promise<DepixWriteResult<T>> {
    const attempt: OperationAttempt = {
      attemptId: this.#newId(),
      op,
      startedAt: this.#clock.now(),
      request: redact(body) as Record<string, unknown>,
      match,
      outcome: 'pending',
    };
    await this.#onAttempt?.({ ...attempt });
    try {
      const res = await this.#transport.request({
        method: 'POST',
        path,
        methodClass: 'write',
        body,
        schema,
        tokens: this.#tokens,
        signal,
      });
      const data = (res.body as { response: T }).response;
      attempt.outcome = 'created';
      attempt.remoteId = remoteId(data);
      attempt.finishedAt = this.#clock.now();
      if (res.meta.requestId) attempt.requestId = res.meta.requestId;
      await this.#onAttempt?.({ ...attempt });
      this.#logger.info(`depix.${op}.created`, {
        id: attempt.remoteId,
        requestId: res.meta.requestId,
      });
      return { data, meta: res.meta, attempt };
    } catch (err) {
      attempt.finishedAt = this.#clock.now();
      const outcome = err instanceof DepixError ? err.outcome : 'indeterminate';
      attempt.outcome =
        outcome === 'indeterminate'
          ? 'indeterminate'
          : outcome === 'not_created'
            ? 'not_created'
            : 'failed';
      if (err instanceof DepixError) {
        attempt.error = {
          kind: err.kind,
          message: err.message,
          ...(err.httpStatus ? { httpStatus: err.httpStatus } : {}),
        };
        if (err.requestId) attempt.requestId = err.requestId;
      } else {
        attempt.error = { kind: 'aborted', message: String(err) };
      }
      await this.#onAttempt?.({ ...attempt });
      if (attempt.outcome !== 'indeterminate') throw err;
      this.#logger.error(`depix.${op}.indeterminate`, {
        attemptId: attempt.attemptId,
        kind: attempt.error.kind,
      });
      throw new DepixIndeterminateOperationError(
        op === 'deposit'
          ? 'The deposit may have been created. Do not resend: call recoverDeposit(error.attempt) first.'
          : 'The withdrawal may have been created and cannot be listed. Do not resend before its timeout expires; it costs nothing while unfunded.',
        {
          outcome: 'indeterminate',
          cause: err,
          attempt: { ...attempt },
          httpStatus: err instanceof DepixError ? err.httpStatus : undefined,
          requestId: attempt.requestId,
        },
      );
    }
  }

  /**
   * Looks for a deposit created by an attempt whose response was lost.
   *
   * The API offers no client reference, so this is a heuristic: list
   * `GET /deposits` around the attempt, drop ids you already know, then read
   * each candidate and keep those whose `valueInCents` equals the requested
   * amount (and, if you sent `timeout`, whose expiration matches). It never
   * resends anything.
   *
   * @assumption While a deposit is unpaid, `valueInCents` reflects the amount
   * requested at creation. The docs describe it only as the gross amount paid.
   * @assumption `/deposits` dates are compared in UTC; the docs do not state
   * the time zone, hence the safety margins.
   */
  async recoverDeposit(
    attempt: OperationAttempt,
    options: RecoveryOptions = {},
  ): Promise<RecoveryResult> {
    if (attempt.op !== 'deposit')
      throw new DepixConfigError('recoverDeposit only accepts deposit attempts.');
    const before = options.marginBeforeMs ?? 120_000;
    const after = options.marginAfterMs ?? 300_000;
    const maxCandidates = options.maxCandidates ?? 20;
    const known = new Set(options.knownIds ?? []);
    const start = new Date(attempt.startedAt - before);
    const end = new Date((attempt.finishedAt ?? attempt.startedAt) + after);
    const list = await this.depositsAll({ start, end }, options.signal);
    const candidates = list.items.filter((i) => !known.has(i.qrId)).slice(0, maxCandidates);
    const matches: DepositStatusObj[] = [];
    for (const c of candidates) {
      const { data } = await this.depositStatus(c.qrId, options.signal);
      if (
        attempt.match.amountInCents !== undefined &&
        data.valueInCents !== attempt.match.amountInCents
      )
        continue;
      if (attempt.match.timeoutSeconds !== undefined) {
        const expected = attempt.startedAt + attempt.match.timeoutSeconds * 1000;
        const actual = Date.parse(data.expiration);
        if (!Number.isNaN(actual) && Math.abs(actual - expected) > before + after) continue;
      }
      matches.push(data);
    }
    const scanned = candidates.length;
    if (matches.length === 1 && matches[0]) return { kind: 'found', deposit: matches[0], scanned };
    if (matches.length > 1) return { kind: 'ambiguous', candidates: matches, scanned };
    return { kind: 'not_found', scanned, truncated: list.truncated };
  }

  /** `POST /api/v2/auth/logout`: revokes the refresh token and clears the store. */
  logout(signal?: AbortSignal): Promise<void> {
    return this.#tokens.logout(signal);
  }
}

/** Creates a {@link DepixClient}. */
export function createDepixClient(options: DepixClientOptions): DepixClient {
  return new DepixClient(options);
}
