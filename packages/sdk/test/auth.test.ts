import { describe, expect, it, vi } from 'vitest';
import { DepixAuthError, MemoryTokenStore, type TokenSet, type TokenStore } from '../src/index.js';
import { DEPOSIT_STATUS, fakeApi, json, makeClient, ok, tokenBody } from './helpers.js';

describe('token lifecycle', () => {
  it('single-flight: 100 concurrent calls trigger one login', async () => {
    const api = fakeApi({ 'deposit-status': () => ok(DEPOSIT_STATUS) });
    const { client } = makeClient(api);
    await Promise.all(Array.from({ length: 100 }, () => client.depositStatus('x')));
    expect(api.calls.filter((c) => c.path === 'v2/auth/login')).toHaveLength(1);
  });

  it('refreshes proactively before expiry and rotates the refresh token', async () => {
    const api = fakeApi({ 'deposit-status': () => ok(DEPOSIT_STATUS) });
    const { client, clock } = makeClient(api);
    await client.depositStatus('x');
    clock.advance(900_000 - 30_000); // within the 60 s skew
    await client.depositStatus('x');
    const refresh = api.calls.find((c) => c.path === 'v2/auth/refresh');
    expect(refresh?.body).toEqual({ refresh_token: 'refresh-1' });
    expect(api.apiCalls().at(-1)?.auth).toBe('Bearer access-2');
  });

  it('logs in again when the refresh token is rejected (invalid_grant)', async () => {
    const warn = vi.fn();
    let seq = 0;
    const api = fakeApi({
      'v2/auth/login': () => json(tokenBody(++seq)),
      'v2/auth/refresh': () =>
        json({ error: 'invalid_grant', errorMessage: 'refresh token replayed' }, 401),
      'deposit-status': () => ok(DEPOSIT_STATUS),
    });
    const { client, clock } = makeClient(api, {
      logger: { debug() {}, info() {}, warn, error() {} },
    });
    await client.depositStatus('x');
    clock.advance(900_000);
    await client.depositStatus('x');
    expect(api.calls.filter((c) => c.path.startsWith('v2/auth')).map((c) => c.path)).toEqual([
      'v2/auth/login',
      'v2/auth/refresh',
      'v2/auth/login',
    ]);
    expect(warn).toHaveBeenCalledWith('depix.auth.session_revoked', expect.anything());
  });

  it('logs in when the refresh token itself expired', async () => {
    const api = fakeApi({ 'deposit-status': () => ok(DEPOSIT_STATUS) });
    const { client, clock } = makeClient(api);
    await client.depositStatus('x');
    clock.advance(604_800_000 + 1);
    await client.depositStatus('x');
    expect(api.calls.filter((c) => c.path === 'v2/auth/login')).toHaveLength(2);
  });

  it('does not loop on login failures', async () => {
    const api = fakeApi({
      'v2/auth/login': () => json({ error: 'invalid_client', errorMessage: 'bad secret' }, 401),
      'deposit-status': () => ok(DEPOSIT_STATUS),
    });
    const { client } = makeClient(api);
    await expect(client.depositStatus('x')).rejects.toBeInstanceOf(DepixAuthError);
    expect(api.calls).toHaveLength(1);

    const many = fakeApi({ 'v2/auth/login': () => json({ error: 'too_many_clients' }, 409) });
    const e = await makeClient(many)
      .client.ping()
      .catch((x) => x);
    expect(e).toMatchObject({ authError: 'too_many_clients', outcome: 'final' });
  });

  it('propagates non-auth refresh failures', async () => {
    const api = fakeApi({
      'v2/auth/refresh': () => json({ error: 'server_error' }, 500),
      'deposit-status': () => ok(DEPOSIT_STATUS),
    });
    const { client, clock } = makeClient(api, { retry: { maxReadAttempts: 1 } });
    await client.depositStatus('x');
    clock.advance(900_000);
    await expect(client.depositStatus('x')).rejects.toBeInstanceOf(DepixAuthError);
  });

  it('with a shared store, uses tokens another process already rotated', async () => {
    const shared: { t: TokenSet | null } = { t: null };
    let locks = 0;
    const store: TokenStore = {
      get: async () => shared.t,
      set: async (t) => {
        shared.t = t;
      },
      clear: async () => {
        shared.t = null;
      },
      withLock: async (fn) => {
        locks++;
        // Simulates another instance renewing while we waited for the lock.
        if (locks === 2)
          shared.t = {
            ...(shared.t as TokenSet),
            accessToken: 'from-other',
            accessExpiresAt: Number.MAX_SAFE_INTEGER,
          };
        return fn();
      },
    };
    const api = fakeApi({ 'deposit-status': () => ok(DEPOSIT_STATUS) });
    const { client, clock } = makeClient(api, { tokenStore: store });
    await client.depositStatus('x');
    clock.advance(900_000);
    await client.depositStatus('x');
    expect(api.calls.some((c) => c.path === 'v2/auth/refresh')).toBe(false);
    expect(api.apiCalls().at(-1)?.auth).toBe('Bearer from-other');
  });

  it('logout revokes the refresh token and clears the store', async () => {
    const store = new MemoryTokenStore();
    const api = fakeApi({ 'deposit-status': () => ok(DEPOSIT_STATUS) });
    const { client } = makeClient(api, { tokenStore: store });
    await client.logout(); // nothing to revoke yet
    await client.depositStatus('x');
    await client.logout(new AbortController().signal);
    expect(await store.get()).toBeNull();
    expect(api.calls.at(-1)).toMatchObject({
      path: 'v2/auth/logout',
      body: { refresh_token: 'refresh-1' },
    });
  });
});
