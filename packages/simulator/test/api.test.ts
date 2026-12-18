import { describe, expect, it } from 'vitest';
import { createRng, fakeAddress } from '../src/fixtures.js';
import { createSimulator, DEFAULT_CONFIG, depositForPayout, withdrawFee } from '../src/index.js';
import { raw, setup, token } from './helpers.js';

const json = (body: unknown, auth?: string): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(auth ? { authorization: `Bearer ${auth}` } : {}),
  },
  body: JSON.stringify(body),
});

describe('auth v2', () => {
  it('logs in, refreshes once, and revokes the session on replay', async () => {
    const sim = createSimulator();
    const t = await token(sim);
    expect(t.access_token.split('.')).toHaveLength(3);
    const ping = await raw(sim, '/api/ping', {
      headers: { authorization: `Bearer ${t.access_token}` },
    });
    expect(ping.json.response.claims_for_token_debug).toMatchObject({
      alg: 'RS256',
      env: 'simulated',
      sub: 'partner-sim',
    });
    const r1 = await raw(sim, '/api/v2/auth/refresh', json({ refresh_token: t.refresh_token }));
    expect(r1.status).toBe(200);
    const replay = await raw(sim, '/api/v2/auth/refresh', json({ refresh_token: t.refresh_token }));
    expect(replay.json).toMatchObject({ error: 'invalid_grant' });
    // the whole family is revoked, including the token issued by r1
    const after = await raw(sim, '/api/ping', {
      headers: { authorization: `Bearer ${r1.json.access_token}` },
    });
    expect(after.status).toBe(401);
    expect(after.json).toEqual({ errorMessage: 'invalid token' });
  });

  it('validates the login request like the docs describe', async () => {
    const sim = createSimulator();
    expect(
      (await raw(sim, '/api/v2/auth/login', { method: 'POST', body: 'client_id=x' })).status,
    ).toBe(415);
    expect(
      (
        await raw(
          sim,
          '/api/v2/auth/login',
          json({ client_id: 'a', client_secret: 'b', scope: 'x' }),
        )
      ).json.error,
    ).toBe('invalid_request');
    expect(
      (
        await raw(
          sim,
          '/api/v2/auth/login',
          json({ client_id: 'a', client_secret: 'b', grant_type: 'password' }),
        )
      ).status,
    ).toBe(400);
    expect(
      (await raw(sim, '/api/v2/auth/login', json({ client_id: 'a', client_secret: 'b' }))).json
        .error,
    ).toBe('invalid_client');
    expect(
      (
        await raw(sim, '/api/v2/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{',
        })
      ).status,
    ).toBe(400);
    expect(
      (await raw(sim, '/api/v2/auth/login', json({ client_id: 'x'.repeat(5000) }))).status,
    ).toBe(400);
    const t = await token(sim);
    expect(
      (await raw(sim, '/api/v2/auth/logout', json({ refresh_token: t.refresh_token }))).status,
    ).toBe(204);
    expect(
      (await raw(sim, '/api/v2/auth/refresh', json({ refresh_token: t.refresh_token }))).status,
    ).toBe(401);
  });
});

describe('API surface', () => {
  it('adds correlation headers, rejects X-Async and answers 404 only for unknown routes', async () => {
    const sim = createSimulator();
    const t = await token(sim);
    const ok = await raw(sim, '/api/ping', {
      headers: { authorization: `Bearer ${t.access_token}` },
    });
    expect(ok.headers.get('x-request-id')).toMatch(/[0-9a-f-]{36}/);
    expect(ok.headers.get('x-nonce')).toBeTruthy();
    const async = await raw(sim, '/api/ping', { headers: { 'x-async': 'true' } });
    expect(async.status).toBe(400);
    expect(async.json.response.errorMessage).toBe('X-Async: true is no longer supported');
    expect((await raw(sim, '/deposit')).status).toBe(404);
    expect((await raw(sim, '//api/deposit')).status).toBe(404);
    const missing = await raw(sim, '/api/deposit-status?id=nope', {
      headers: { authorization: `Bearer ${t.access_token}` },
    });
    expect(missing.status).toBe(520);
    expect(missing.json.response.messageCode).toBe('DEPOSIT_NOT_FOUND');
    expect((await raw(sim, '/api/deposits')).status).toBe(401);
  });

  it('refuses invalid deposits with the documented message codes', async () => {
    const sim = createSimulator();
    const t = (await token(sim)).access_token;
    const rng = createRng(1);
    const liquid = fakeAddress.liquid(rng);
    const cases: [Record<string, unknown>, string][] = [
      [{}, 'MISSING_PARAMETER'],
      [{ amountInCents: 1.5 }, 'INVALID_PARAMETER'],
      [{ amountInCents: 100, endUserTaxNumber: 11111111111 }, 'INVALID_PARAMETER'],
      [{ amountInCents: 100, endUserTaxNumber: '123' }, 'INVALID_PARAMETER'],
      [{ amountInCents: 100, whitelist: true }, 'PERMISSION_NOT_ENABLED'],
      [{ amountInCents: 100, delayDepixInHours: 721 }, 'INVALID_PARAMETER'],
      [{ amountInCents: 100, timeout: 60 }, 'INVALID_PARAMETER'],
      [
        { amountInCents: 100, depixAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' },
        'DEPOSIT_ADDRESS_NETWORK_UNKNOWN',
      ],
      [
        {
          amountInCents: 100,
          depixAddress: `${liquid.slice(0, -1)}${liquid.endsWith('q') ? 'p' : 'q'}`,
        },
        'INVALID_DEPOSIT_ADDRESS',
      ],
      [{ amountInCents: 1000, splitFee: '2%' }, 'SPLIT_ADDRESS_REQUIRED'],
      [{ amountInCents: 1000, depixSplitAddress: liquid }, 'SPLIT_FEE_REQUIRED'],
      [
        { amountInCents: 1000, depixAddress: liquid, depixSplitAddress: liquid, splitFee: '2%' },
        'SPLIT_ADDRESS_CONFLICT',
      ],
      [
        {
          amountInCents: 1000,
          depixAddress: liquid,
          depixSplitAddress: fakeAddress.spark(rng),
          splitFee: '2%',
        },
        'SPLIT_ADDRESS_NETWORK_MISMATCH',
      ],
      [
        {
          amountInCents: 1000,
          depixAddress: liquid,
          depixSplitAddress: fakeAddress.liquid(rng),
          splitFee: '25%',
        },
        'INVALID_PARAMETER',
      ],
      [
        {
          amountInCents: 110,
          depixAddress: liquid,
          depixSplitAddress: fakeAddress.liquid(rng),
          splitFee: '20%',
        },
        'SPLIT_PORTION_TOO_LARGE',
      ],
      [{ amountInCents: 600_001 }, 'END_USER_DEPOSIT_PER_TX_LIMIT_REACHED'],
      [{ amountInCents: 99 }, 'INVALID_PARAMETER'],
    ];
    for (const [body, code] of cases) {
      const r = await raw(sim, '/api/deposit', json(body, t));
      expect([r.status, r.json.response.messageCode], JSON.stringify(body)).toEqual([520, code]);
    }
    const big = await raw(sim, '/api/deposit', json({ amountInCents: 600_001 }, t));
    expect(big.json.response.perTransactionLimitInCents).toBe(600_000);
    expect((await raw(sim, '/api/deposit', { ...json({}, t), body: '[1]' })).status).toBe(400);
    expect(
      (await raw(sim, '/api/deposit', { ...json({}, t), body: 'x'.repeat(20_000) })).status,
    ).toBe(413);
  });

  it('refuses invalid withdrawals', async () => {
    const sim = createSimulator();
    const t = (await token(sim)).access_token;
    const base = { pixKey: 'pix@exemplo.invalid', taxNumber: '11111111111' };
    const cases: [Record<string, unknown>, string][] = [
      [{ payoutAmountInCents: 1000, taxNumber: '11111111111' }, 'MISSING_PARAMETER'],
      [{ ...base }, 'MISSING_PARAMETER'],
      [
        { ...base, payoutAmountInCents: 1000, depositAmountInCents: 1100 },
        'CONFLICTING_PARAMETERS',
      ],
      [{ ...base, payoutAmountInCents: 100 }, 'INVALID_PARAMETER'],
      [{ pixKey: 'k', payoutAmountInCents: 1000 }, 'IDENTIFICATION_REQUIRED'],
      [{ ...base, taxNumber: 11111111111, payoutAmountInCents: 1000 }, 'INVALID_PARAMETER'],
      [
        { ...base, payoutAmountInCents: 1000, refundAddress: fakeAddress.spark(createRng(2)) },
        'INVALID_PARAMETER',
      ],
      [{ ...base, payoutAmountInCents: 1000, refundAddress: 5 }, 'INVALID_PARAMETER'],
      [{ ...base, payoutAmountInCents: 1000, timeout: 5 }, 'INVALID_PARAMETER'],
      [{ ...base, depositAmountInCents: 250 }, 'INVALID_PARAMETER'],
    ];
    for (const [body, code] of cases) {
      const r = await raw(sim, '/api/withdraw', json(body, t));
      expect([r.status, r.json.response.messageCode], JSON.stringify(body)).toEqual([520, code]);
    }
    expect(
      (await raw(sim, '/api/withdraw-status', { headers: { authorization: `Bearer ${t}` } })).json
        .response.messageCode,
    ).toBe('MISSING_PARAMETER');
    expect(
      (await raw(sim, '/api/withdraw-status?id=x', { headers: { authorization: `Bearer ${t}` } }))
        .json.response.messageCode,
    ).toBe('WITHDRAW_NOT_FOUND');
    expect(
      (await raw(sim, '/api/deposit-status', { headers: { authorization: `Bearer ${t}` } })).json
        .response.messageCode,
    ).toBe('MISSING_PARAMETER');
    expect(
      (await raw(sim, '/api/deposits?start=x&end=y', { headers: { authorization: `Bearer ${t}` } }))
        .json.response.messageCode,
    ).toBe('INVALID_PARAMETER');
    expect(
      (await raw(sim, '/api/user-info?euid=nobody', { headers: { authorization: `Bearer ${t}` } }))
        .json.response.messageCode,
    ).toBe('END_USER_NOT_FOUND');
  });

  it('reproduces the docs withdrawal example: 124647 → 123400', () => {
    expect(124647 - withdrawFee(124647, DEFAULT_CONFIG)).toBe(123400);
    expect(depositForPayout(123400, DEFAULT_CONFIG)).toBe(124647);
    expect(withdrawFee(5000, DEFAULT_CONFIG)).toBe(100);
  });

  it('serves user-info for seeded end users', async () => {
    const { sim, client } = setup({ scenario: 'demo' });
    const euid = [...sim.engine.state.users.keys()][0] as string;
    const r = await client.userInfo({ euid });
    expect(r.data).toMatchObject({ maxDailyInCents: 500_000, isBlocked: false });
    expect(r.data.dailyLimitResetTime).toMatch(/-03:00$/);
  });
});

describe('control API is local-only', () => {
  it('refuses cross-site simple requests and rebinding hosts', async () => {
    const { sim } = setup();
    const post = (url: string, headers: Record<string, string>) =>
      sim.app.fetch(new Request(url, { method: 'POST', headers, body: '{"name":"demo"}' }));
    // text/plain is what a no-cors fetch from another site sends.
    expect(
      (await post('http://127.0.0.1:4010/_sim/scenario', { 'content-type': 'text/plain' })).status,
    ).toBe(415);
    expect(
      (
        await post('http://127.0.0.1:4010/_sim/scenario', {
          'content-type': 'application/json',
          host: 'evil.example:4010',
        })
      ).status,
    ).toBe(421);
    expect(
      (await post('http://127.0.0.1:4010/_sim/scenario', { 'content-type': 'application/json' }))
        .status,
    ).toBe(200);
  });
});
