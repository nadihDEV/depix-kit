import type { Clock } from '@depix-kit/sdk';
import type { SimConfig } from './config.js';

const b64url = (data: Uint8Array | string): string =>
  Buffer.from(typeof data === 'string' ? data : data).toString('base64url');

export interface AccessInfo {
  family: string;
  exp: number;
  scope: string[];
  claims: Record<string, unknown>;
}

/**
 * Miniature of the v2 auth flow: RS256 access tokens signed with a key pair
 * generated at boot (no key is ever stored), single-use refresh tokens with
 * replay detection that revokes the whole session.
 * @see https://docs.eulen.app/-authentication-781855m0
 */
export class SimAuth {
  readonly #cfg: SimConfig;
  readonly #clock: Clock;
  #key: CryptoKeyPair | undefined;
  readonly #access = new Map<string, AccessInfo>();
  readonly #refresh = new Map<string, { family: string; used: boolean; exp: number }>();
  readonly #revokedFamilies = new Set<string>();
  #seq = 0;

  constructor(cfg: SimConfig, clock: Clock) {
    this.#cfg = cfg;
    this.#clock = clock;
  }

  async #keys(): Promise<CryptoKeyPair> {
    this.#key ??= (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    return this.#key;
  }

  async #issue(family: string) {
    const now = Math.floor(this.#clock.now() / 1000);
    const scope = ['deposit', 'withdrawal', 'user'];
    const claims = {
      jti: `simjti${++this.#seq}`,
      sub: this.#cfg.partnerId,
      exp: now + this.#cfg.accessTtlSec,
      iat: now,
      scope,
      typ: 'JWT',
      alg: 'RS256',
      env: 'simulated',
    };
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = b64url(JSON.stringify(claims));
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      (await this.#keys()).privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    const accessToken = `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
    const refreshToken = `simrefresh-${crypto.randomUUID()}`;
    this.#access.set(accessToken, { family, exp: claims.exp * 1000, scope, claims });
    this.#refresh.set(refreshToken, {
      family,
      used: false,
      exp: this.#clock.now() + this.#cfg.refreshTtlSec * 1000,
    });
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: this.#cfg.accessTtlSec,
      refresh_token: refreshToken,
      refresh_expires_in: this.#cfg.refreshTtlSec,
      scope,
    };
  }

  login(clientId: string, clientSecret: string) {
    if (
      clientId !== this.#cfg.credentials.clientId ||
      clientSecret !== this.#cfg.credentials.clientSecret
    )
      return null;
    return this.#issue(`fam-${crypto.randomUUID()}`);
  }

  /** Returns null for unknown/expired tokens; revokes the session on replay. */
  async refresh(
    token: string,
  ): Promise<
    { ok: true; body: Awaited<ReturnType<SimAuth['login']>> } | { ok: false; replay: boolean }
  > {
    const r = this.#refresh.get(token);
    if (!r || this.#revokedFamilies.has(r.family) || r.exp <= this.#clock.now())
      return { ok: false, replay: false };
    if (r.used) {
      this.#revokedFamilies.add(r.family);
      return { ok: false, replay: true };
    }
    r.used = true;
    return { ok: true, body: await this.#issue(r.family) };
  }

  logout(token: string): void {
    const r = this.#refresh.get(token);
    if (r) this.#revokedFamilies.add(r.family);
  }

  /** Validates a bearer token for an API call. */
  check(authorization: string | undefined): AccessInfo | null {
    const token = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
    if (!token) return null;
    const info = this.#access.get(token);
    if (!info || info.exp <= this.#clock.now() || this.#revokedFamilies.has(info.family))
      return null;
    return info;
  }
}
