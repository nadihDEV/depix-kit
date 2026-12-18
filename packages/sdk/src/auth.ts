import type { Clock } from './clock.js';
import { DepixSessionRevokedError } from './errors.js';
import type { Logger } from './log.js';
import { type TokenResponse, TokenResponseSchema } from './schemas/account.js';
import type { TokenProvider, Transport } from './transport.js';

/** Credentials created with `/addclientcredentials` in the partner's Telegram bot. */
export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/** Tokens issued by `POST /api/v2/auth/login` or `/refresh`. */
export interface TokenSet {
  accessToken: string;
  /** Epoch ms. Computed from `expires_in` (read it, never hard-code it). */
  accessExpiresAt: number;
  /** Opaque and single-use: presenting a rotated one revokes the whole session. */
  refreshToken: string;
  /** Epoch ms. Inactivity window, renewed on each rotation. */
  refreshExpiresAt: number;
  scope: string[];
}

/**
 * Where tokens live. Use a shared store (Redis, SQL...) with `withLock` when
 * several processes share one credential: refresh tokens are single-use, and
 * two processes refreshing with the same token revoke the session.
 * @see https://docs.eulen.app/-authentication-781855m0
 */
export interface TokenStore {
  get(): Promise<TokenSet | null>;
  set(tokens: TokenSet): Promise<void>;
  clear(): Promise<void>;
  /** Optional cross-process lock around a renewal. */
  withLock?<T>(fn: () => Promise<T>): Promise<T>;
}

/** In-memory store. Fine for a single process. */
export class MemoryTokenStore implements TokenStore {
  #tokens: TokenSet | null = null;
  async get(): Promise<TokenSet | null> {
    return this.#tokens;
  }
  async set(tokens: TokenSet): Promise<void> {
    this.#tokens = tokens;
  }
  async clear(): Promise<void> {
    this.#tokens = null;
  }
}

export interface TokenManagerOptions {
  transport: Transport;
  credentials: ClientCredentials;
  store: TokenStore;
  clock: Clock;
  logger: Logger;
  /** Renew this long before `expires_in` runs out. Default 60 000 ms. */
  refreshSkewMs?: number;
}

/**
 * Logs in, keeps the access token fresh and renews it single-flight.
 *
 * Only one renewal runs at a time in this process. Inside the store's lock it
 * re-reads the store first: if another process already rotated the tokens,
 * it uses them instead of presenting the old refresh token again.
 */
export class TokenManager implements TokenProvider {
  readonly #o: TokenManagerOptions;
  readonly #skew: number;
  #inflight: Promise<TokenSet> | null = null;
  #rejected = new Set<string>();

  constructor(options: TokenManagerOptions) {
    this.#o = options;
    this.#skew = options.refreshSkewMs ?? 60_000;
  }

  #fresh(t: TokenSet | null): boolean {
    return (
      t !== null &&
      !this.#rejected.has(t.accessToken) &&
      t.accessExpiresAt - this.#skew > this.#o.clock.now()
    );
  }

  async getAccessToken(signal?: AbortSignal): Promise<string> {
    const current = await this.#o.store.get();
    if (current && this.#fresh(current)) return current.accessToken;
    return (await this.renew(signal)).accessToken;
  }

  invalidate(token: string): void {
    this.#rejected.add(token);
  }

  /** Renews the tokens (refresh if possible, otherwise login). Single-flight. */
  renew(signal?: AbortSignal): Promise<TokenSet> {
    this.#inflight ??= this.#locked(() => this.#renew(signal)).finally(() => {
      this.#inflight = null;
    });
    return this.#inflight;
  }

  #locked<T>(fn: () => Promise<T>): Promise<T> {
    const { store } = this.#o;
    return store.withLock ? store.withLock(fn) : fn();
  }

  async #renew(signal?: AbortSignal): Promise<TokenSet> {
    const { store, clock, logger } = this.#o;
    const current = await store.get();
    if (current && this.#fresh(current)) return current; // renewed by someone else meanwhile
    if (current && current.refreshExpiresAt > clock.now()) {
      try {
        const next = await this.#call(
          'v2/auth/refresh',
          { refresh_token: current.refreshToken },
          signal,
        );
        await store.set(next);
        return next;
      } catch (err) {
        if (!(err instanceof DepixSessionRevokedError)) throw err;
        logger.warn('depix.auth.session_revoked', {
          reason:
            'refresh rejected with invalid_grant (expired, revoked or replayed); logging in again',
        });
        await store.clear();
      }
    }
    const next = await this.#call(
      'v2/auth/login',
      { client_id: this.#o.credentials.clientId, client_secret: this.#o.credentials.clientSecret },
      signal,
    );
    await store.set(next);
    logger.info('depix.auth.logged_in', { scope: next.scope });
    return next;
  }

  async #call(path: string, body: Record<string, string>, signal?: AbortSignal): Promise<TokenSet> {
    const now = this.#o.clock.now();
    const { body: res } = await this.#o.transport.request({
      method: 'POST',
      path,
      methodClass: 'auth',
      body,
      schema: TokenResponseSchema,
      signal,
    });
    return toTokenSet(res, now);
  }

  /** Revokes the refresh token (`POST /api/v2/auth/logout`, always 204) and clears the store. */
  async logout(signal?: AbortSignal): Promise<void> {
    const current = await this.#o.store.get();
    await this.#o.store.clear();
    if (!current) return;
    const res = await this.#o.transport.config.fetch(this.#o.transport.url('v2/auth/logout'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: current.refreshToken }),
      ...(signal ? { signal } : {}),
    });
    await res.body?.cancel();
  }
}

export function toTokenSet(res: TokenResponse, now: number): TokenSet {
  return {
    accessToken: res.access_token,
    accessExpiresAt: now + res.expires_in * 1000,
    refreshToken: res.refresh_token,
    refreshExpiresAt: now + res.refresh_expires_in * 1000,
    scope: res.scope,
  };
}
