import { detectNetwork, isLoopbackHost, normalizeTaxNumber, validateAddress } from '@depix-kit/sdk';
import { type Context, Hono } from 'hono';
import type { SimAuth } from './auth.js';
import { withdrawFee } from './config.js';
import type { SimEngine } from './engine.js';
import { type DOCUMENTED_LIMITS, RateLimiter } from './rate-limit.js';
import { type FaultKind, getScenario, type Route, SCENARIOS } from './scenarios.js';
import type { WebhookType } from './webhooks.js';

export interface AppOptions {
  engine: SimEngine;
  auth: SimAuth;
  /** Real wall-clock latency from the scenario (off in tests). */
  latency?: boolean;
  /** Called after a scenario switch so the host can reseed. */
  onScenarioChange?: (name: string) => void;
}

type Json = Record<string, unknown>;
const env = (response: unknown) => ({ response, async: false as const });

/** Business refusal: HTTP 520 with a messageCode [ERR]. */
function refuse(c: Context, messageCode: string, errorMessage: string, extra: Json = {}) {
  return c.json(env({ errorMessage, messageCode, ...extra }), 520 as never);
}

const SCOPES: Record<string, string[]> = {
  deposit: ['deposit'],
  'deposit-status': ['deposit'],
  deposits: ['deposit'],
  withdraw: ['withdrawal', 'withdraw'],
  'withdraw-status': ['withdrawal', 'withdraw'],
  'user-info': ['user'],
};

const INT = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

function parseApiDate(v: string | undefined): number | undefined {
  if (!v) return undefined;
  // @assumption Date-only values are read as UTC midnight; the docs do not give the time zone.
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

export function createApp(opts: AppOptions): Hono {
  const { auth } = opts;
  const eng = () => opts.engine;
  const app = new Hono();
  let limiter: RateLimiter | null = null;
  let limiterMode = '';
  const counters = new Map<string, number>();

  const limiterFor = () => {
    const mode = eng().scenario.rateLimits;
    if (mode === 'off') return null;
    if (mode !== limiterMode) {
      limiter = new RateLimiter(mode);
      limiterMode = mode;
    }
    return limiter;
  };

  /** Decides whether a scenario fault hits this call. */
  const faultFor = (route: Route): FaultKind | undefined => {
    const n = (counters.get(route) ?? 0) + 1;
    counters.set(route, n);
    for (const f of eng().scenario.faults ?? []) {
      if (f.route !== route && f.route !== '*') continue;
      if (f.nth?.includes(n)) return f.kind;
      if (f.probability !== undefined && eng().rng() < f.probability) return f.kind;
    }
    return undefined;
  };

  // Correlation headers on every API response [RETRY].
  app.use('/api/*', async (c, next) => {
    if (opts.latency && eng().scenario.latencyMs) {
      const [a, b] = eng().scenario.latencyMs as [number, number];
      await new Promise((r) => setTimeout(r, a + eng().rng() * (b - a)));
    }
    await next();
    c.header('X-Request-ID', crypto.randomUUID());
    if (c.req.method !== 'OPTIONS') c.header('X-Nonce', crypto.randomUUID());
  });

  // X-Async was removed: rejected up front with 400 [RETRY][CL 2026-06-12].
  app.use('/api/*', async (c, next) => {
    const xa = c.req.header('x-async');
    if (xa === 'true' || xa === '1')
      return c.json(env({ errorMessage: 'X-Async: true is no longer supported' }), 400);
    await next();
  });

  // ---------------- auth v2 [AUTH] ----------------
  const authBody = async (c: Context, allowed: string[]) => {
    if (!(c.req.header('content-type') ?? '').startsWith('application/json')) {
      return {
        error: c.json(
          { error: 'invalid_request', errorMessage: 'Content-Type must be application/json' },
          415,
        ),
      };
    }
    const text = await c.req.text();
    if (text.length > 4096)
      return { error: c.json({ error: 'invalid_request', errorMessage: 'body too large' }, 400) };
    let body: Json;
    try {
      body = JSON.parse(text);
    } catch {
      return { error: c.json({ error: 'invalid_request', errorMessage: 'malformed JSON' }, 400) };
    }
    const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
    if (unknown.length)
      return {
        error: c.json(
          { error: 'invalid_request', errorMessage: `unknown field: ${unknown[0]}` },
          400,
        ),
      };
    return { body };
  };

  app.post('/api/v2/auth/login', async (c) => {
    const r = await authBody(c, ['client_id', 'client_secret', 'grant_type']);
    if (r.error) return r.error;
    const { client_id, client_secret, grant_type } = r.body as Record<string, string>;
    if (grant_type !== undefined && grant_type !== 'client_credentials') {
      return c.json({ error: 'invalid_request', errorMessage: 'unsupported grant_type' }, 400);
    }
    const tokens = await auth.login(String(client_id ?? ''), String(client_secret ?? ''));
    if (!tokens)
      return c.json({ error: 'invalid_client', errorMessage: 'invalid client credentials' }, 401);
    return c.json(tokens);
  });

  app.post('/api/v2/auth/refresh', async (c) => {
    const r = await authBody(c, ['refresh_token']);
    if (r.error) return r.error;
    const res = await auth.refresh(String((r.body as Json).refresh_token ?? ''));
    if (!res.ok) {
      return c.json(
        {
          error: 'invalid_grant',
          errorMessage: res.replay
            ? 'refresh token reuse detected; session revoked'
            : 'invalid refresh token',
        },
        401,
      );
    }
    return c.json(res.body);
  });

  app.post('/api/v2/auth/logout', async (c) => {
    const r = await authBody(c, ['refresh_token']);
    if (!r.error) auth.logout(String((r.body as Json).refresh_token ?? ''));
    return c.body(null, 204);
  });

  // ---------------- API guard: auth, scope, rate limit, faults ----------------
  const guard = async (c: Context, route: Exclude<Route, '*'>) => {
    const info = auth.check(c.req.header('authorization'));
    if (!info) return c.json({ errorMessage: 'invalid token' }, 401);
    const need = SCOPES[route];
    if (need && !need.some((s) => info.scope.includes(s))) {
      return c.json(
        { errorMessage: `token missing required scope (one of: ${need.join(', ')})` },
        403,
      );
    }
    const wait =
      limiterFor()?.take(route as keyof typeof DOCUMENTED_LIMITS, eng().clock.now()) ?? 0;
    if (wait > 0) {
      c.header('Retry-After', String(wait));
      return c.json({ errorMessage: 'rate limit exceeded, slow down' }, 429);
    }
    const fault = faultFor(route);
    if (fault && fault !== 'timeout_after_create') return faultResponse(c, fault);
    c.set('fault' as never, fault as never);
    return null;
  };

  const faultResponse = (c: Context, kind: FaultKind) => {
    switch (kind) {
      case 'maintenance':
        c.header('Retry-After', '30');
        return c.json(env({ errorMessage: 'Service temporarily unavailable' }), 503);
      case 'timeout_after_create':
        return c.json(env({ errorMessage: 'Service temporarily unavailable' }), 503);
      case 'server_error':
        return c.json(env({ errorMessage: 'internal error' }), 500);
      case 'bad_gateway':
        return c.json(env({ errorMessage: 'invalid upstream response' }), 502);
      case 'edge_html':
        return c.html(
          '<!doctype html><title>403 Forbidden</title><h1>Request blocked (simulated CDN)</h1>',
          403,
        );
      case 'compliance': {
        const ref = `SIM-${Math.floor(eng().rng() * 1e8)}`;
        const kindWord = c.req.path.endsWith('withdraw') ? 'withdrawal' : 'deposits for this payer';
        return c.json(
          env({
            errorMessage: `After a compliance review, we are unable to process ${kindWord} at this time. Reference: ${ref}.`,
            denialCode: 'COMPLIANCE_BLOCKED',
            statusCode: 422,
          }),
          422,
        );
      }
      case 'rate_limit':
        c.header('Retry-After', '5');
        return c.json({ errorMessage: 'rate limit exceeded, slow down' }, 429);
    }
  };

  const readBody = async (c: Context): Promise<Json | Response> => {
    const text = await c.req.text();
    if (text.length > 16_384) return c.json(env({ errorMessage: 'request body too large' }), 413);
    try {
      const b = JSON.parse(text || '{}');
      if (b === null || typeof b !== 'object' || Array.isArray(b)) throw new Error('not an object');
      return b as Json;
    } catch {
      return c.json(env({ errorMessage: 'malformed JSON body' }), 400);
    }
  };

  // ---------------- endpoints ----------------
  app.get('/api/ping', async (c) => {
    const g = await guard(c, 'ping');
    if (g) return g;
    const info = auth.check(c.req.header('authorization'));
    return c.json(env({ msg: 'Pong!', claims_for_token_debug: info?.claims }));
  });

  app.post('/api/deposit', async (c) => {
    const g = await guard(c, 'deposit');
    if (g) return g;
    const b = await readBody(c);
    if (b instanceof Response) return b;
    const e = eng();
    if (b.amountInCents === undefined)
      return refuse(c, 'MISSING_PARAMETER', "Missing 'amountInCents' parameter.");
    if (!INT(b.amountInCents) || b.amountInCents < 1 || b.amountInCents > 10_000_000) {
      return refuse(c, 'INVALID_PARAMETER', "Invalid 'amountInCents' parameter.");
    }
    for (const k of [
      'endUserTaxNumber',
      'euid',
      'endUserFullName',
      'depixAddress',
      'depixSplitAddress',
      'splitFee',
      'merchantId',
    ] as const) {
      if (b[k] !== undefined && typeof b[k] !== 'string')
        return refuse(c, 'INVALID_PARAMETER', `'${k}' should be a string.`);
    }
    if (b.whitelist === true)
      return c.json(
        env({
          errorMessage: 'Permission qrcodewhitelist not enabled for partner',
          messageCode: 'PERMISSION_NOT_ENABLED',
        }),
        520 as never,
      );
    if (
      b.delayDepixInHours !== undefined &&
      (!INT(b.delayDepixInHours) || b.delayDepixInHours < 1 || b.delayDepixInHours > 720)
    ) {
      return refuse(c, 'INVALID_PARAMETER', "'delayDepixInHours' must be between 1 and 720.");
    }
    if (b.timeout !== undefined && (!INT(b.timeout) || b.timeout < 1200 || b.timeout > 86_400)) {
      return refuse(c, 'INVALID_PARAMETER', "'timeout' must be between 1200 and 86400 seconds.");
    }
    const payout = (b.depixAddress as string | undefined) ?? e.defaultAddress;
    const network = detectNetwork(payout);
    if (!network) {
      return refuse(
        c,
        'DEPOSIT_ADDRESS_NETWORK_UNKNOWN',
        `'${payout}' is not a Liquid, Arkade or Spark address.`,
      );
    }
    if (!validateAddress(payout, { checksum: 'strict' }).valid) {
      return refuse(
        c,
        'INVALID_DEPOSIT_ADDRESS',
        'The network wallet did not accept the deposit address.',
      );
    }
    const split = b.depixSplitAddress as string | undefined;
    const fee = b.splitFee as string | undefined;
    if (fee !== undefined && split === undefined)
      return refuse(
        c,
        'SPLIT_ADDRESS_REQUIRED',
        "'depixSplitAddress' is required with 'splitFee'.",
      );
    if (split !== undefined && fee === undefined)
      return refuse(c, 'SPLIT_FEE_REQUIRED', "'splitFee' is required with 'depixSplitAddress'.");
    let splitCents = 0;
    if (split !== undefined && fee !== undefined) {
      if (split === payout)
        return refuse(
          c,
          'SPLIT_ADDRESS_CONFLICT',
          "'depixSplitAddress' must be different from 'depixAddress'.",
        );
      const sn = detectNetwork(split);
      if (sn !== network)
        return refuse(
          c,
          'SPLIT_ADDRESS_NETWORK_MISMATCH',
          'The split address must be on the same network as the payout address.',
        );
      if (!validateAddress(split, { checksum: 'strict' }).valid)
        return refuse(
          c,
          'INVALID_SPLIT_ADDRESS',
          'The network wallet did not accept the split address.',
        );
      const m = /^(\d{1,2}(?:[.,]\d{1,2})?)%$/.exec(fee);
      const pct = m?.[1] ? Number(m[1].replace(',', '.')) : Number.NaN;
      if (!(pct > 0 && pct <= 20))
        return refuse(
          c,
          'INVALID_PARAMETER',
          'Invalid \'splitFee\': use a percentage greater than 0% and at most 20%, e.g. "2.5%".',
        );
      splitCents = Math.ceil((b.amountInCents * pct) / 100);
    }
    // The docs do not say whether punctuation is allowed; accept both forms.
    const rawTax = b.endUserTaxNumber as string | undefined;
    const tax = rawTax === undefined ? undefined : normalizeTaxNumber(rawTax);
    if (tax !== undefined && !/^\d{11}$|^\d{14}$/.test(tax))
      return refuse(c, 'INVALID_PARAMETER', `Invalid tax-number: ${rawTax}.`);
    if (b.euid !== undefined && tax !== undefined) {
      const u = e.state.users.get(b.euid as string);
      if (u && normalizeTaxNumber(u.taxNumber) !== tax)
        return refuse(c, 'CONFLICTING_PARAMETERS', 'endUserTaxNumber does not match the EUID.');
    }
    if (b.amountInCents > e.cfg.depositPerTxLimitCents) {
      return refuse(
        c,
        'END_USER_DEPOSIT_PER_TX_LIMIT_REACHED',
        'The amount is above the per-transaction deposit limit.',
        {
          perTransactionLimitInCents: e.cfg.depositPerTxLimitCents,
        },
      );
    }
    const depositFee = e.cfg.depositFeeCents[network];
    if (splitCents > 0 && b.amountInCents - splitCents - depositFee < 1) {
      return refuse(
        c,
        'SPLIT_PORTION_TOO_LARGE',
        'The split portion exceeds the maximum allowed for this amount. Increase the deposit amount or reduce the split percentage.',
      );
    }
    if (b.amountInCents - depositFee < 1) {
      return refuse(
        c,
        'INVALID_PARAMETER',
        'The amount provided is too low: the deposit fee would leave no DePix to send.',
      );
    }
    const d = e.createDeposit(b as never);
    if (c.get('fault' as never) === 'timeout_after_create')
      return faultResponse(c, 'timeout_after_create');
    return c.json(
      env({
        qrCopyPaste: `00020101021226SIMULADOR-DEPIX-KIT-FICTICIO-NAO-PAGAR|${d.id}`,
        qrImageUrl: '',
        id: d.id,
        ...(d.delayInHours ? { delayInHours: d.delayInHours } : {}),
      }),
    );
  });

  app.get('/api/deposit-status', async (c) => {
    const g = await guard(c, 'deposit-status');
    if (g) return g;
    const id = c.req.query('id');
    if (!id) return refuse(c, 'MISSING_PARAMETER', "Missing 'id' parameter.");
    const d = eng().state.deposits.get(id);
    if (!d) return refuse(c, 'DEPOSIT_NOT_FOUND', `Deposit ${id} not found.`);
    return c.json(env(eng().depositView(d)));
  });

  app.get('/api/deposits', async (c) => {
    const g = await guard(c, 'deposits');
    if (g) return g;
    const start = parseApiDate(c.req.query('start'));
    const end = parseApiDate(c.req.query('end'));
    if (start === undefined || end === undefined)
      return refuse(
        c,
        'INVALID_PARAMETER',
        "'start' and 'end' are required (YYYY-MM-DD or RFC3339).",
      );
    const status = c.req.query('status');
    const rows = [...eng().state.deposits.values()]
      .filter((d) => d.createdAt >= start && d.createdAt < end && (!status || d.status === status))
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, 200)
      .map((d) => ({ qrId: d.id, status: d.status, bankTxId: d.bankTxId ?? null }));
    return c.json(env(rows));
  });

  app.get('/api/user-info', async (c) => {
    const g = await guard(c, 'user-info');
    if (g) return g;
    const euid = c.req.query('euid');
    const u = euid ? eng().state.users.get(euid) : undefined;
    if (!u) return refuse(c, 'END_USER_NOT_FOUND', `End user ${euid ?? ''} not found.`);
    const now = eng().clock.now();
    const reset = new Date(now);
    reset.setUTCHours(27, 0, 0, 0);
    return c.json(
      env({
        dailyVolumeInCents: u.dailyVolumeInCents,
        maxDailyInCents: u.maxDailyInCents,
        isBlocked: u.isBlocked,
        dailyLimitResetTime: `${new Date(reset.getTime() - 3 * 3600_000).toISOString().slice(0, 19)}-03:00`,
      }),
    );
  });

  app.post('/api/withdraw', async (c) => {
    const g = await guard(c, 'withdraw');
    if (g) return g;
    const b = await readBody(c);
    if (b instanceof Response) return b;
    const e = eng();
    if (typeof b.pixKey !== 'string' || !b.pixKey)
      return refuse(c, 'MISSING_PARAMETER', "Missing 'pixKey' parameter.");
    const hasDep = b.depositAmountInCents !== undefined;
    const hasPay = b.payoutAmountInCents !== undefined;
    if (hasDep && hasPay)
      return refuse(
        c,
        'CONFLICTING_PARAMETERS',
        "Send only one of 'depositAmountInCents' or 'payoutAmountInCents'.",
      );
    if (!hasDep && !hasPay)
      return refuse(
        c,
        'MISSING_PARAMETER',
        "Send 'depositAmountInCents' or 'payoutAmountInCents'.",
      );
    const key = hasDep ? 'depositAmountInCents' : 'payoutAmountInCents';
    const amount = b[key];
    if (!INT(amount) || amount < 200 || amount > 600_000) {
      return refuse(
        c,
        'INVALID_PARAMETER',
        `'${key}' must be between the allowed min (200) and max (600000) withdrawal amounts`,
      );
    }
    if (b.taxNumber === undefined && b.euid === undefined) {
      return refuse(
        c,
        'IDENTIFICATION_REQUIRED',
        "Identify the Pix key owner with 'taxNumber' and/or 'euid'.",
      );
    }
    if (
      b.taxNumber !== undefined &&
      (typeof b.taxNumber !== 'string' ||
        !/^\d{11}$|^\d{14}$/.test(normalizeTaxNumber(b.taxNumber)))
    ) {
      return refuse(c, 'INVALID_PARAMETER', `Invalid tax-number: ${String(b.taxNumber)}.`);
    }
    if (b.refundAddress !== undefined) {
      if (typeof b.refundAddress !== 'string')
        return refuse(c, 'INVALID_PARAMETER', "'refundAddress' should be a string.");
      if (
        b.refundAddress.length > 128 ||
        /\s/.test(b.refundAddress) ||
        !validateAddress(b.refundAddress, { purpose: 'refund', checksum: 'strict' }).valid
      ) {
        return refuse(c, 'INVALID_PARAMETER', "invalid 'refundAddress' param");
      }
    }
    if (b.timeout !== undefined && (!INT(b.timeout) || b.timeout < 1200 || b.timeout > 86_400)) {
      return refuse(c, 'INVALID_PARAMETER', "'timeout' must be between 1200 and 86400 seconds.");
    }
    const payout = hasPay
      ? (amount as number)
      : (amount as number) - withdrawFee(amount as number, e.cfg);
    if (payout < e.cfg.withdrawMinPayoutCents) {
      return refuse(
        c,
        'INVALID_PARAMETER',
        `Withdrawal amount (${payout} cents) is below the allowed per-transaction minimum of ${e.cfg.withdrawMinPayoutCents} cents.`,
      );
    }
    const w = e.createWithdraw(b as never);
    if (c.get('fault' as never) === 'timeout_after_create')
      return faultResponse(c, 'timeout_after_create');
    return c.json(
      env({
        withdrawalId: w.id,
        depositAddress: w.depositAddress,
        depositAmountInCents: w.depositAmountInCents,
        payoutAmountInCents: w.payoutAmountInCents,
      }),
    );
  });

  app.get('/api/withdraw-status', async (c) => {
    const g = await guard(c, 'withdraw-status');
    if (g) return g;
    const id = c.req.query('id');
    if (!id) return refuse(c, 'MISSING_PARAMETER', "Missing 'id' parameter.");
    const w = eng().state.withdrawals.get(id);
    if (!w) return refuse(c, 'WITHDRAW_NOT_FOUND', `Withdrawal ${id} not found.`);
    return c.json(env(eng().withdrawView(w)));
  });

  // ---------------- control API (simulator only) ----------------
  const ctl = new Hono();
  // Local-only guard: any web page can send "simple" cross-site requests to
  // 127.0.0.1. Requiring a JSON content type forces a CORS preflight (which
  // fails), and the Host check blocks DNS rebinding.
  ctl.use('*', async (c, next) => {
    const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase();
    const name = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
    if (!isLoopbackHost(name ?? '')) return c.json({ ok: false, error: 'host not allowed' }, 421);
    if (
      c.req.method === 'POST' &&
      !(c.req.header('content-type') ?? '').includes('application/json')
    )
      return c.json({ ok: false, error: 'content-type must be application/json' }, 415);
    await next();
  });
  const notFound = (c: Context, what: string) =>
    c.json({ ok: false, error: `${what} not found` }, 404);
  const run = async (c: Context, fn: () => unknown) => {
    try {
      const result = await fn();
      await eng().tick();
      return c.json({ ok: true, ...(result && typeof result === 'object' ? result : {}) });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 409);
    }
  };

  ctl.get('/health', (c) =>
    c.json({ ok: true, scenario: eng().scenario.name, now: eng().clock.now() }),
  );
  ctl.get('/scenarios', (c) =>
    c.json({
      current: eng().scenario.name,
      scenarios: Object.values(SCENARIOS).map((s) => ({
        name: s.name,
        description: s.description,
      })),
    }),
  );
  ctl.post('/scenario', async (c) => {
    const { name } = (await c.req.json()) as { name: string };
    return run(c, () => {
      eng().scenario = getScenario(name);
      opts.onScenarioChange?.(name);
      return { scenario: name };
    });
  });
  ctl.get('/deposits', (c) =>
    c.json({
      deposits: [...eng().state.deposits.values()].map((d) => ({
        ...eng().depositView(d),
        createdAt: d.createdAt,
        network: d.network,
        history: d.history,
        meds: d.meds,
      })),
    }),
  );
  ctl.get('/withdrawals', (c) =>
    c.json({
      withdrawals: [...eng().state.withdrawals.values()].map((w) => ({
        ...eng().withdrawView(w),
        createdAt: w.createdAt,
        history: w.history,
      })),
    }),
  );
  ctl.post('/deposits/:id/pay', async (c) => {
    const d = eng().state.deposits.get(c.req.param('id') as string);
    if (!d) return notFound(c, 'deposit');
    const body = (await c.req.json().catch(() => ({}))) as {
      amountInCents?: number;
      customerMessage?: string;
    };
    return run(c, () => eng().payDeposit(d, body));
  });
  ctl.post('/deposits/:id/med', async (c) => {
    const d = eng().state.deposits.get(c.req.param('id') as string);
    if (!d) return notFound(c, 'deposit');
    const body = (await c.req.json().catch(() => ({}))) as { principalValueInCents?: number };
    return run(c, () => eng().openMed(d, body.principalValueInCents));
  });
  ctl.post('/deposits/:id/status', async (c) => {
    const d = eng().state.deposits.get(c.req.param('id') as string);
    if (!d) return notFound(c, 'deposit');
    const body = (await c.req.json()) as { status: string; silent?: boolean };
    return run(c, () =>
      eng().setDepositStatus(d, body.status, {
        note: 'forced via control API',
        silent: body.silent ?? false,
      }),
    );
  });
  ctl.post('/withdrawals/:id/fund', async (c) => {
    const w = eng().state.withdrawals.get(c.req.param('id') as string);
    if (!w) return notFound(c, 'withdrawal');
    const body = (await c.req.json().catch(() => ({}))) as { amountInCents?: number };
    return run(c, () => ({ result: eng().fundWithdraw(w, body.amountInCents) }));
  });
  ctl.post('/withdrawals/:id/return', (c) => {
    const w = eng().state.withdrawals.get(c.req.param('id') as string);
    if (!w) return notFound(c, 'withdrawal');
    return run(c, () => eng().returnWithdraw(w));
  });
  ctl.post('/withdrawals/:id/status', async (c) => {
    const w = eng().state.withdrawals.get(c.req.param('id') as string);
    if (!w) return notFound(c, 'withdrawal');
    const body = (await c.req.json()) as { status: string; silent?: boolean };
    return run(c, () =>
      eng().setWithdrawStatus(w, body.status, {
        note: 'forced via control API',
        silent: body.silent ?? false,
      }),
    );
  });
  ctl.post('/clock/advance', async (c) => {
    const { ms } = (await c.req.json()) as { ms: number };
    const clock = eng().clock as { advance?: (ms: number) => void };
    if (!clock.advance) return c.json({ ok: false, error: 'clock cannot advance' }, 409);
    return run(c, () => clock.advance?.(ms));
  });
  ctl.post('/tick', (c) => run(c, () => undefined));
  ctl.get('/webhooks', (c) =>
    c.json({
      registrations: Object.fromEntries(
        [...eng().webhooks.registrations].map(([t, r]) => [t, { url: r.url }]),
      ),
      outbox: eng().webhooks.outbox,
    }),
  );
  ctl.post('/webhooks', async (c) => {
    const { type, url, secret } = (await c.req.json()) as {
      type: WebhookType;
      url: string;
      secret: string;
    };
    if (!['deposit', 'withdraw', 'med'].includes(type))
      return c.json({ ok: false, error: 'type must be deposit, withdraw or med' }, 400);
    const r = eng().webhooks.register(type, url, secret);
    return r.ok ? c.json({ ok: true }) : c.json(r, 400);
  });
  ctl.delete('/webhooks/:type', (c) => {
    eng().webhooks.unregister(c.req.param('type') as WebhookType);
    return c.json({ ok: true });
  });
  ctl.post('/webhooks/:id/redeliver', (c) =>
    eng().webhooks.redeliver(c.req.param('id') as string)
      ? run(c, () => undefined)
      : notFound(c, 'webhook'),
  );
  app.route('/_sim', ctl);

  app.notFound((c) => c.json(env({ errorMessage: 'not found' }), 404));
  app.onError((err, c) => c.json(env({ errorMessage: `internal error: ${err.message}` }), 500));
  return app;
}
