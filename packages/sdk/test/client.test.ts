import { describe, expect, it, vi } from 'vitest';
import {
  createDepixClient,
  DepixComplianceBlockedError,
  DepixConfigError,
  DepixEdgeRejectionError,
  DepixIndeterminateOperationError,
  DepixLocalValidationError,
  DepixNotFoundError,
  DepixProductionGuardError,
  DepixRateLimitError,
  DepixResponseShapeError,
  DepixServerError,
  DepixTimeoutError,
  DepixUnavailableError,
  type OperationAttempt,
} from '../src/index.js';
import { FakeClock } from '../src/testing.js';
import { ADDR } from './fixtures.js';
import {
  apiError,
  BASE,
  CREDS,
  DEPOSIT_STATUS,
  fakeApi,
  json,
  makeClient,
  ok,
  WITHDRAW_STATUS,
} from './helpers.js';

// Production host, base64-encoded so the repository never spells it out.
const PROD_HOST = atob('ZGVwaXguZXVsZW4uYXBw');

const CREATED = { id: 'sim-qr-0001', qrCopyPaste: '000201-FICTICIO', qrImageUrl: '' };

describe('configuration and production guard', () => {
  it('requires a base URL and refuses the production host', () => {
    expect(() => createDepixClient({ baseUrl: 'not a url', credentials: CREDS })).toThrow(
      DepixConfigError,
    );
    const prod = `https://${PROD_HOST}/api`;
    expect(() => createDepixClient({ baseUrl: prod, credentials: CREDS })).toThrow(
      DepixProductionGuardError,
    );
    expect(() =>
      createDepixClient({ baseUrl: 'http://example.com/api', credentials: CREDS }),
    ).toThrow(/https/);
    expect(() => createDepixClient({ baseUrl: `${BASE}?x=1`, credentials: CREDS })).toThrow(
      /query/,
    );
    expect(() =>
      createDepixClient({ baseUrl: BASE, credentials: { clientId: '', clientSecret: 'x' } }),
    ).toThrow(DepixConfigError);
  });

  it('allows production only with an explicit opt-in (never used by depix-kit tools)', () => {
    const prod = `https://${PROD_HOST}/api/`;
    expect(() =>
      createDepixClient({ baseUrl: prod, credentials: CREDS, allowProduction: true }),
    ).not.toThrow();
  });

  it('refuses to run in a browser unless explicitly allowed', () => {
    const g = globalThis as Record<string, unknown>;
    g.window = {};
    g.document = {};
    try {
      expect(() => createDepixClient({ baseUrl: BASE, credentials: CREDS })).toThrow(/server/);
      expect(() =>
        createDepixClient({ baseUrl: BASE, credentials: CREDS, dangerouslyAllowBrowser: true }),
      ).not.toThrow();
    } finally {
      delete g.window;
      delete g.document;
    }
  });
});

describe('reads', () => {
  it('logs in once and sends the bearer token, returning data and correlation meta', async () => {
    const api = fakeApi({
      ping: () =>
        ok({
          msg: 'Pong!',
          claims_for_token_debug: {
            jti: 'j',
            sub: 'partner-sim',
            exp: 1,
            iat: 1,
            scope: ['deposit'],
            typ: 'JWT',
            alg: 'RS256',
            env: 'simulated',
          },
        }),
      'deposit-status': () => ok(DEPOSIT_STATUS),
    });
    const { client } = makeClient(api);
    const ping = await client.ping();
    expect(ping.data.msg).toBe('Pong!');
    expect(ping.meta).toMatchObject({ requestId: 'req-200', nonce: 'nonce-1', attempts: 1 });
    await client.depositStatus('sim-qr-0001');
    expect(api.calls.filter((c) => c.path === 'v2/auth/login')).toHaveLength(1);
    expect(api.apiCalls().every((c) => c.auth === 'Bearer access-1')).toBe(true);
  });

  it('passes query parameters for user-info, withdraw-status and deposits', async () => {
    const seen: string[] = [];
    const record = (res: unknown) => (_r: Request, u: URL) => {
      seen.push(u.search);
      return ok(res);
    };
    const api = fakeApi({
      'user-info': record({
        dailyVolumeInCents: 0,
        maxDailyInCents: 500000,
        isBlocked: false,
        dailyLimitResetTime: '2026-01-02T00:00:00-03:00',
      }),
      'withdraw-status': record(WITHDRAW_STATUS),
      deposits: record([{ qrId: 'a', status: 'pending', bankTxId: null }]),
    });
    const { client } = makeClient(api);
    await client.userInfo({ euid: 'EU0FICTICIO' });
    await client.withdrawStatus('sim-wd-0001');
    const list = await client.deposits({
      start: '2026-01-01',
      end: new Date('2026-01-02T00:00:00Z'),
      status: 'pending',
    });
    expect(list.data[0]?.bankTxId).toBeNull();
    expect(seen).toEqual([
      '?euid=EU0FICTICIO',
      '?id=sim-wd-0001',
      '?start=2026-01-01&end=2026-01-02T00%3A00%3A00.000Z&status=pending',
    ]);
  });

  it('retries reads with backoff on 5xx and network errors, then gives up', async () => {
    let n = 0;
    const api = fakeApi({
      'deposit-status': () => {
        n++;
        if (n === 1) throw new TypeError('fetch failed');
        if (n === 2) return apiError(502, { errorMessage: 'invalid upstream response' });
        return ok(DEPOSIT_STATUS);
      },
    });
    const { client, clock } = makeClient(api);
    const res = await client.depositStatus('x');
    expect(res.meta.attempts).toBe(3);
    expect(clock.slept).toEqual([250, 500]);

    const always = fakeApi({
      'deposit-status': () => apiError(500, { errorMessage: 'internal error' }),
    });
    const c2 = makeClient(always).client;
    await expect(c2.depositStatus('x')).rejects.toBeInstanceOf(DepixServerError);
    expect(always.apiCalls()).toHaveLength(4);
  });

  it('waits Retry-After on 429 but not beyond the cap', async () => {
    const api = fakeApi({
      ping: [
        () => json({ errorMessage: 'rate limit exceeded, slow down' }, 429, { 'retry-after': '2' }),
        () =>
          ok({
            msg: 'Pong!',
            claims_for_token_debug: {
              jti: 'j',
              sub: 's',
              exp: 1,
              iat: 1,
              scope: [],
              typ: 'JWT',
              alg: 'RS256',
              env: 'x',
            },
          }),
      ],
    });
    const { client, clock } = makeClient(api);
    await client.ping();
    expect(clock.slept).toEqual([2000]);

    const slow = fakeApi({
      ping: () =>
        json({ errorMessage: 'rate limit exceeded, slow down' }, 429, { 'retry-after': '600' }),
    });
    await expect(makeClient(slow).client.ping()).rejects.toBeInstanceOf(DepixRateLimitError);
  });

  it('refreshes the token once on 401 and retries', async () => {
    const api = fakeApi({
      'deposit-status': [
        () => json({ errorMessage: 'invalid token' }, 401),
        () => ok(DEPOSIT_STATUS),
      ],
    });
    const { client } = makeClient(api);
    await client.depositStatus('x');
    const auth = api.calls.filter((c) => c.path.startsWith('v2/auth')).map((c) => c.path);
    expect(auth).toEqual(['v2/auth/login', 'v2/auth/refresh']);
    expect(api.apiCalls().map((c) => c.auth)).toEqual(['Bearer access-1', 'Bearer access-2']);
  });

  it('surfaces 520 not-found and schema mismatches as typed errors', async () => {
    const api = fakeApi({
      'deposit-status': () =>
        apiError(520, { errorMessage: 'not found', messageCode: 'DEPOSIT_NOT_FOUND' }),
      'withdraw-status': () => ok({ id: 'only-id' }),
      ping: () => new Response('not json', { status: 200 }),
    });
    const { client } = makeClient(api);
    await expect(client.depositStatus('nope')).rejects.toBeInstanceOf(DepixNotFoundError);
    await expect(client.withdrawStatus('x')).rejects.toBeInstanceOf(DepixResponseShapeError);
    await expect(client.ping()).rejects.toBeInstanceOf(DepixResponseShapeError);
  });

  it('times out with a typed error and honors caller aborts', async () => {
    const hang = (_r: Request) =>
      new Promise<Response>((_res, rej) =>
        _r.signal.addEventListener('abort', () => rej(_r.signal.reason)),
      );
    const api = fakeApi({ ping: hang });
    const { client } = makeClient(api, { timeouts: { readMs: 5 }, retry: { maxReadAttempts: 1 } });
    await expect(client.ping()).rejects.toBeInstanceOf(DepixTimeoutError);

    const ctrl = new AbortController();
    const p = makeClient(fakeApi({ ping: hang })).client.ping(ctrl.signal);
    setTimeout(() => ctrl.abort(new Error('user abort')), 5);
    await expect(p).rejects.toThrow('user abort');
  });

  it('reports a dropped connection while reading the body', async () => {
    const broken = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.error(new Error('socket hang up'));
          },
        }),
        { status: 200 },
      );
    const api = fakeApi({ deposit: broken });
    const { client } = makeClient(api);
    await expect(client.deposit({ amountInCents: 100 })).rejects.toBeInstanceOf(
      DepixIndeterminateOperationError,
    );
  });

  it('bisects /deposits windows that hit the 200-row cap', async () => {
    const rows = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        qrId: `${prefix}-${i}`,
        status: 'depix_sent',
        bankTxId: 'SIMFAKE',
      }));
    const api = fakeApi({
      deposits: (_r, url) => {
        const start = Date.parse(url.searchParams.get('start') ?? '');
        const end = Date.parse(url.searchParams.get('end') ?? '');
        const span = end - start;
        if (span > 30 * 60_000) return ok(rows('big', 200));
        return ok(rows(`w${start}`, span <= 60_000 ? 200 : 10));
      },
    });
    const { client } = makeClient(api);
    const start = new Date('2026-01-01T00:00:00Z');
    const res = await client.depositsAll({
      start,
      end: new Date(start.getTime() + 3600_000),
      status: 'depix_sent',
    });
    expect(res.queries).toBe(3);
    expect(res.truncated).toBe(false);
    expect(res.items.some((i) => i.qrId.startsWith('big'))).toBe(false);

    const tiny = await client.depositsAll({ start, end: new Date(start.getTime() + 60_000) });
    expect(tiny.truncated).toBe(true);
  });
});

describe('writes (no idempotency key: never resend blindly)', () => {
  it('validates deposits locally before any network call', async () => {
    const api = fakeApi({});
    const { client } = makeClient(api);
    await expect(client.deposit({ amountInCents: 0 })).rejects.toBeInstanceOf(
      DepixLocalValidationError,
    );
    await expect(client.deposit({ amountInCents: 100, splitFee: '2%' })).rejects.toThrow(
      /together/,
    );
    await expect(
      client.deposit({ amountInCents: 100, splitFee: '25%', depixSplitAddress: ADDR.liquid }),
    ).rejects.toThrow();
    await expect(
      client.deposit({
        amountInCents: 100,
        depixAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      }),
    ).rejects.toThrow(DepixLocalValidationError);
    await expect(
      client.deposit({
        amountInCents: 100,
        depixAddress: ADDR.liquid,
        depixSplitAddress: ADDR.spark,
        splitFee: '2,5%',
      }),
    ).rejects.toThrow(/same network/);
    await expect(
      client.deposit({
        amountInCents: 100,
        depixAddress: ADDR.liquid,
        depixSplitAddress: ADDR.liquid,
        splitFee: '1%',
      }),
    ).rejects.toThrow(/different/);
    // @ts-expect-error unknown fields are rejected
    await expect(client.deposit({ amountInCents: 100, amount: 1 })).rejects.toThrow(
      DepixLocalValidationError,
    );
    expect(api.calls).toHaveLength(0);
  });

  it('creates a deposit and records the attempt before and after', async () => {
    const attempts: OperationAttempt[] = [];
    const warn = vi.fn();
    const api = fakeApi({ deposit: () => ok({ ...CREATED, delayInHours: 24 }) });
    const { client } = makeClient(api, {
      onAttempt: (a) => void attempts.push(a),
      logger: { debug() {}, info() {}, warn, error() {} },
      newId: () => 'attempt-1',
    });
    const res = await client.deposit({
      amountInCents: 15000,
      depixAddress: ADDR.arkade,
      endUserTaxNumber: '11111111111',
      endUserFullName: 'FICTÍCIO Maria Exemplo',
      delayDepixInHours: 24,
    });
    expect(res.data.id).toBe('sim-qr-0001');
    expect(attempts.map((a) => a.outcome)).toEqual(['pending', 'created']);
    expect(attempts[1]).toMatchObject({
      attemptId: 'attempt-1',
      remoteId: 'sim-qr-0001',
      requestId: 'req-200',
    });
    expect(JSON.stringify(attempts)).not.toContain('11111111111');
    expect(JSON.stringify(attempts)).not.toContain('Maria');
    expect(warn).toHaveBeenCalledWith(
      'depix.address.warning',
      expect.objectContaining({ field: 'depixAddress' }),
    );
  });

  it('turns a 503 without Retry-After into an indeterminate error and does NOT resend', async () => {
    const attempts: OperationAttempt[] = [];
    const api = fakeApi({
      deposit: () => apiError(503, { errorMessage: 'Service temporarily unavailable' }),
    });
    const { client } = makeClient(api, { onAttempt: (a) => void attempts.push(a) });
    const err = await client.deposit({ amountInCents: 15000, timeout: 3600 }).catch((e) => e);
    expect(err).toBeInstanceOf(DepixIndeterminateOperationError);
    expect(err.attempt).toMatchObject({
      op: 'deposit',
      outcome: 'indeterminate',
      match: { amountInCents: 15000, timeoutSeconds: 3600 },
    });
    expect(err.cause).toBeInstanceOf(DepixServerError);
    expect(api.apiCalls()).toHaveLength(1);
    expect(attempts.at(-1)?.outcome).toBe('indeterminate');
  });

  it('a network failure on a write is indeterminate too', async () => {
    const api = fakeApi({ withdraw: () => Promise.reject(new TypeError('ECONNRESET')) });
    const { client } = makeClient(api);
    const err = await client
      .withdraw({
        pixKey: 'pix@exemplo.invalid',
        payoutAmountInCents: 10000,
        taxNumber: '11111111111',
        timeout: 1200,
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(DepixIndeterminateOperationError);
    expect(err.message).toMatch(/cannot be listed/);
    expect(api.apiCalls()).toHaveLength(1);
  });

  it('resends a write once after 503 + Retry-After (maintenance: nothing created)', async () => {
    const api = fakeApi({
      deposit: [
        () => apiError(503, { errorMessage: 'frozen' }, { 'retry-after': '5' }),
        () => ok(CREATED),
      ],
    });
    const { client, clock } = makeClient(api);
    const res = await client.deposit({ amountInCents: 100 });
    expect(res.meta.attempts).toBe(2);
    expect(clock.slept).toEqual([5000]);

    const stuck = fakeApi({
      deposit: () => apiError(503, { errorMessage: 'frozen' }, { 'retry-after': '5' }),
    });
    const attempts: OperationAttempt[] = [];
    const c2 = makeClient(stuck, { onAttempt: (a) => void attempts.push(a) }).client;
    await expect(c2.deposit({ amountInCents: 100 })).rejects.toBeInstanceOf(DepixUnavailableError);
    expect(stuck.apiCalls()).toHaveLength(2);
    expect(attempts.at(-1)?.outcome).toBe('not_created');
  });

  it('never retries COMPLIANCE_BLOCKED or edge rejections', async () => {
    const attempts: OperationAttempt[] = [];
    const api = fakeApi({
      deposit: () =>
        apiError(422, {
          errorMessage: 'After a compliance review... Reference: Z9Z9Z9',
          denialCode: 'COMPLIANCE_BLOCKED',
          statusCode: 422,
        }),
      withdraw: () =>
        new Response('<html>Access denied</html>', {
          status: 403,
          headers: { 'content-type': 'text/html' },
        }),
    });
    const { client } = makeClient(api, { onAttempt: (a) => void attempts.push(a) });
    const e = await client.deposit({ amountInCents: 100 }).catch((x) => x);
    expect(e).toBeInstanceOf(DepixComplianceBlockedError);
    expect(e.supportReference).toBe('Z9Z9Z9');
    expect(attempts.at(-1)).toMatchObject({
      outcome: 'failed',
      error: { kind: 'compliance_blocked', httpStatus: 422 },
    });
    await expect(
      client.withdraw({
        pixKey: 'k',
        depositAmountInCents: 1000,
        euid: 'EU0FICTICIO',
        timeout: 1200,
      }),
    ).rejects.toBeInstanceOf(DepixEdgeRejectionError);
    expect(api.apiCalls()).toHaveLength(2);
  });

  it('wraps a caller abort on a write as indeterminate', async () => {
    const ctrl = new AbortController();
    const api = fakeApi({
      deposit: (r) =>
        new Promise((_res, rej) => r.signal.addEventListener('abort', () => rej(r.signal.reason))),
    });
    const { client } = makeClient(api);
    const p = client.deposit({ amountInCents: 100 }, ctrl.signal);
    setTimeout(() => ctrl.abort(new Error('stop')), 5);
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(DepixIndeterminateOperationError);
    expect(err.attempt.error.kind).toBe('aborted');
  });

  it('validates withdrawals: one amount, identification, Liquid-only refund', async () => {
    const api = fakeApi({
      withdraw: () =>
        ok({
          withdrawalId: 'sim-wd-0001',
          depositAddress: ADDR.liquid,
          depositAmountInCents: 124647,
          payoutAmountInCents: 123400,
        }),
    });
    const warn = vi.fn();
    const { client } = makeClient(api, { logger: { debug() {}, info() {}, warn, error() {} } });
    const base = { pixKey: 'pix@exemplo.invalid', taxNumber: '11111111111' };
    const both = { ...base, depositAmountInCents: 1000, payoutAmountInCents: 900 };
    // @ts-expect-error both amounts are not allowed
    await expect(client.withdraw(both)).rejects.toThrow(/exactly one/);
    await expect(client.withdraw({ pixKey: 'k', payoutAmountInCents: 1000 })).rejects.toThrow(
      /taxNumber/,
    );
    await expect(client.withdraw({ ...base, payoutAmountInCents: 100 })).rejects.toThrow(
      DepixLocalValidationError,
    );
    await expect(
      client.withdraw({ ...base, payoutAmountInCents: 1000, refundAddress: ADDR.spark }),
    ).rejects.toThrow(/Liquid only/);
    const res = await client.withdraw({
      ...base,
      depositAmountInCents: 124647,
      refundAddress: ADDR.liquid,
    });
    expect(res.attempt.remoteId).toBe('sim-wd-0001');
    expect(warn).toHaveBeenCalledWith('depix.withdraw.no_timeout', expect.anything());
    expect(api.apiCalls()).toHaveLength(1);
  });
});

describe('recoverDeposit', () => {
  const attempt: OperationAttempt = {
    attemptId: 'a1',
    op: 'deposit',
    startedAt: Date.parse('2026-01-01T03:00:00Z'),
    finishedAt: Date.parse('2026-01-01T03:00:45Z'),
    request: {},
    match: { amountInCents: 15000, timeoutSeconds: 3600 },
    outcome: 'indeterminate',
  };
  const expiration = new Date(attempt.startedAt + 3600_000 + 2000).toISOString();

  function api(statuses: Record<string, Partial<typeof DEPOSIT_STATUS>>) {
    return fakeApi({
      deposits: () =>
        ok(Object.keys(statuses).map((qrId) => ({ qrId, status: 'pending', bankTxId: null }))),
      'deposit-status': (_r, u) => {
        const id = u.searchParams.get('id') ?? '';
        return ok({ ...DEPOSIT_STATUS, expiration, ...statuses[id], qrId: id });
      },
    });
  }

  it('finds the single matching deposit and skips known ids', async () => {
    const a = api({ known: {}, other: { valueInCents: 999 }, lost: {} });
    const { client } = makeClient(a);
    const r = await client.recoverDeposit(attempt, { knownIds: ['known'] });
    expect(r).toMatchObject({ kind: 'found', deposit: { qrId: 'lost' }, scanned: 2 });
    expect(a.apiCalls().some((c) => c.path === 'deposit' && c.method === 'POST')).toBe(false);
  });

  it('reports ambiguity, expiration mismatches and not-found', async () => {
    const amb = await makeClient(api({ x: {}, y: {} })).client.recoverDeposit(attempt);
    expect(amb.kind).toBe('ambiguous');
    const far = await makeClient(
      api({ z: { expiration: '2026-02-01T00:00:00Z' } }),
    ).client.recoverDeposit(attempt);
    expect(far).toMatchObject({ kind: 'not_found', truncated: false });
    const { client } = makeClient(api({}));
    await expect(client.recoverDeposit({ ...attempt, op: 'withdraw' })).rejects.toBeInstanceOf(
      DepixConfigError,
    );
    const noMatch = await makeClient(api({ q: {} })).client.recoverDeposit({
      ...attempt,
      finishedAt: undefined as never,
      match: {},
    });
    expect(noMatch.kind).toBe('found');
  });
});

describe('FakeClock', () => {
  it('can hold sleeps until advanced', async () => {
    const clock = new FakeClock(0, { autoAdvance: false });
    let done = false;
    const p = clock.sleep(100).then(() => {
      done = true;
    });
    clock.advance(50);
    await Promise.resolve();
    expect(done).toBe(false);
    clock.advance(50);
    await p;
    expect(done).toBe(true);
    const ctrl = new AbortController();
    ctrl.abort(new Error('x'));
    await expect(clock.sleep(1, ctrl.signal)).rejects.toThrow('x');
  });
});
