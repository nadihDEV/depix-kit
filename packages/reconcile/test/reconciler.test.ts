import {
  createDepixClient,
  createWebhookHandler,
  DepixNotFoundError,
  DepixRateLimitError,
  DepixServerError,
  type OperationAttempt,
} from '@depix-kit/sdk';
import { FakeClock } from '@depix-kit/sdk/testing';
import { createSimulator } from '@depix-kit/simulator';
import { describe, expect, it } from 'vitest';
import { fromAttempt, fromDepositCreated, fromWebhook, manualNote } from '../src/observe.js';
import { type ReconcileClient, Reconciler } from '../src/reconciler.js';
import { MemoryObservationStore } from '../src/store.js';
import { codes, HOUR, MIN, T0 } from './helpers.js';

const SECRET = 'sim-webhook-secret-FICTICIO-test';

/** Simulator + SDK + webhook receiver feeding one observation store. */
function setup(scenario = 'manual') {
  const clock = new FakeClock(T0);
  const store = new MemoryObservationStore();
  const handler = createWebhookHandler({
    secrets: [SECRET],
    onEvent: async (event, ctx) => {
      await store.append(fromWebhook(event, ctx.webhookId, { at: clock.now() }));
    },
  });
  const sim = createSimulator({
    clock,
    scenario,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      handler(new Request(input, init))) as typeof fetch,
  });
  for (const t of ['deposit', 'withdraw', 'med'] as const)
    sim.registerWebhook(t, `http://127.0.0.1:3000/hooks/${t}`, SECRET);
  const attempts: OperationAttempt[] = [];
  const client = createDepixClient({
    baseUrl: 'http://127.0.0.1:4010/api',
    credentials: sim.credentials,
    fetch: sim.fetch,
    clock,
    retry: { random: () => 0.5 },
    onAttempt: (a) => {
      attempts.push({ ...a });
    },
  });
  const reconciler = new Reconciler({ store, client, now: () => clock.now() });
  const run = async (ms: number, step = 1000) => {
    for (let t = 0; t < ms; t += step) {
      clock.advance(step);
      await sim.tick();
    }
  };
  const control = (path: string, body: unknown = {}) =>
    sim.app.fetch(
      new Request(`http://127.0.0.1:4010/_sim${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  return { clock, store, sim, client, reconciler, run, control, attempts };
}

describe('Reconciler against the simulator', () => {
  it('confirms a paid deposit from webhook and status query', async () => {
    const t = setup();
    const { data } = await t.client.deposit({ amountInCents: 1500, timeout: 3600 });
    for (const a of t.attempts) await t.store.append(fromAttempt(a));
    await t.store.append(fromDepositCreated(data, { at: t.clock.now() }));
    let state = t.reconciler.initialState();
    let report = await t.reconciler.runOnce(state);
    // The create response is fresh: the first status query waits a minute.
    expect(report.polled).toBe(0);
    expect(report.errors).toEqual([]);
    state = report.state;

    expect((await t.control(`/deposits/${data.id}/pay`)).status).toBe(200);
    await t.run(30_000);
    const before = await t.reconciler.projectOne('deposit', data.id);
    expect(before?.history.some((h) => h.kind === 'webhook')).toBe(true);

    report = await t.reconciler.runOnce(state);
    expect(report.polled).toBe(1);
    expect(report.errors).toEqual([]);
    const p = await t.reconciler.projectOne('deposit', data.id);
    expect(['approved', 'depix_sent']).toContain(p?.status);
    expect(p?.confirmed).toBe(true);
    expect(p?.divergences.filter((d) => d.severity !== 'info')).toEqual([]);
    expect(report.wakeAt).toBeGreaterThan(t.clock.now());
    // The write-ahead record made before the id was known is folded away.
    expect(t.attempts.length).toBeGreaterThan(1);
    expect((await t.reconciler.projectAll()).map((x) => x.entityId)).toEqual([data.id]);
  });

  it('keeps an attempt that never got an id', async () => {
    const t = setup();
    await t.store.append(
      fromAttempt({
        attemptId: 'lost',
        op: 'deposit',
        startedAt: T0,
        request: {},
        match: {},
        outcome: 'indeterminate',
      }),
    );
    expect((await t.reconciler.projectAll()).map((x) => [x.entityId, codes(x)])).toEqual([
      ['attempt:lost', ['INDETERMINATE_CREATE']],
    ]);
  });

  it('flags ids the simulator does not know', async () => {
    const t = setup();
    await t.store.append(
      manualNote(
        'withdraw',
        'simwd-does-not-exist',
        { text: 'from a spreadsheet' },
        { at: t.clock.now() },
      ),
    );
    t.clock.advance(2 * MIN);
    const report = await t.reconciler.runOnce();
    expect(report.polled).toBe(1);
    const p = await t.reconciler.projectOne('withdraw', 'simwd-does-not-exist');
    expect(codes(p)).toEqual(['REMOTE_NOT_FOUND']);
  });

  it('sweeps the seeded demo history from GET /deposits', async () => {
    const t = setup('demo');
    const report = await t.reconciler.runOnce(t.reconciler.initialState(t.clock.now()));
    expect(report.sweptWindows).toBeGreaterThan(0);
    expect(report.appended).toBeGreaterThan(0);
    const all = await t.reconciler.projectAll();
    expect(all.length).toBeGreaterThan(3);
    expect(all.every((p) => p.entity === 'deposit')).toBe(true);
  });
});

describe('Reconciler error handling', () => {
  const stub = (over: Partial<ReconcileClient>): ReconcileClient => ({
    depositStatus: async () => {
      throw new Error('unused');
    },
    withdrawStatus: async () => {
      throw new Error('unused');
    },
    depositsAll: async () => ({ items: [], truncated: false, queries: 1 }),
    ...over,
  });
  const seeded = async (n: number) => {
    const store = new MemoryObservationStore();
    for (let i = 0; i < n; i++)
      await store.append(manualNote('deposit', `q${i}`, { text: 'seed' }, { at: T0 }));
    return store;
  };

  it('pauses the bucket on 429 and records other errors', async () => {
    const store = await seeded(3);
    let calls = 0;
    const client = stub({
      depositStatus: async (id) => {
        calls++;
        if (id === 'q0') throw new DepixServerError('server', 'boom', { outcome: 'retryable' });
        throw new DepixRateLimitError('rate_limited', 'slow down', {
          outcome: 'retryable',
          retryAfterMs: 30_000,
        });
      },
    });
    const r = new Reconciler({ store, client, now: () => T0 + 2 * MIN, sweepEveryMs: HOUR });
    const report = await r.runOnce(r.initialState(T0));
    expect(calls).toBe(2);
    expect(report.errors.map((e) => e.message)).toEqual(['boom', 'slow down']);
    expect(report.state.budgets['deposit-status'].pausedUntil).toBe(T0 + 2 * MIN + 30_000);
    expect(report.state.nextSweepAt).toBe(T0 + 2 * MIN + HOUR);
  });

  it('marks not-found withdrawals and stops sweeping on errors', async () => {
    const store = new MemoryObservationStore();
    await store.append(manualNote('withdraw', 'w1', {}, { at: T0 }));
    const client = stub({
      withdrawStatus: async () => {
        throw new DepixNotFoundError('not_found', 'nope', { outcome: 'final' });
      },
      depositsAll: async () => {
        throw new DepixRateLimitError('rate_limited', 'list limit', { outcome: 'retryable' });
      },
    });
    const r = new Reconciler({ store, client, now: () => T0 + 2 * MIN, redact: (p) => p });
    const report = await r.runOnce();
    expect(report.sweptWindows).toBe(0);
    expect(report.errors.map((e) => e.message)).toEqual(['list limit']);
    expect(report.state.budgets.deposits.pausedUntil).toBe(T0 + 3 * MIN);
    expect(codes(await r.projectOne('withdraw', 'w1'))).toEqual(['REMOTE_NOT_FOUND']);
  });

  it('skips the sweep when not due or out of budget, and reports truncation', async () => {
    const store = await seeded(0);
    const client = stub({ depositsAll: async () => ({ items: [], truncated: true, queries: 20 }) });
    const r = new Reconciler({ store, client, now: () => T0, initialLookbackMs: 3 * HOUR });
    const report = await r.runOnce();
    expect(report.sweptWindows).toBe(1);
    expect(report.global.map((d) => d.code)).toEqual(['LIST_TRUNCATED']);
    expect(report.state.budgets.deposits.tokens).toBe(0);
    const again = await r.runOnce({ ...report.state, nextSweepAt: T0 });
    expect(again.sweptWindows).toBe(0);
    const notDue = await r.runOnce({ ...report.state, nextSweepAt: T0 + HOUR });
    expect(notDue.wakeAt).toBe(T0 + HOUR);
  });
});

describe('Reconciler rate limits per endpoint', () => {
  it('keeps polling withdrawals when only deposit-status is rate-limited', async () => {
    const store = new MemoryObservationStore();
    await store.append(manualNote('deposit', 'd1', {}, { at: T0 }));
    await store.append(manualNote('deposit', 'd2', {}, { at: T0 }));
    await store.append(manualNote('withdraw', 'w1', {}, { at: T0 }));
    const seen: string[] = [];
    const client: ReconcileClient = {
      depositStatus: async (id) => {
        seen.push(id);
        throw new DepixRateLimitError('rate_limited', 'slow down', { outcome: 'retryable' });
      },
      withdrawStatus: async (id) => {
        seen.push(id);
        throw new DepixNotFoundError('not_found', 'nope', { outcome: 'final' });
      },
      depositsAll: async () => ({ items: [], truncated: false, queries: 1 }),
    };
    const r = new Reconciler({ store, client, now: () => T0 + 2 * MIN, sweepEveryMs: HOUR });
    const report = await r.runOnce(r.initialState(T0));
    expect(seen).toContain('w1');
    expect(seen.filter((id) => id.startsWith('d'))).toHaveLength(1);
    expect(report.polled).toBe(2);
  });
});

describe('Reconciler without a client', () => {
  it('projects the store but refuses to run', async () => {
    const store = new MemoryObservationStore();
    await store.append(manualNote('deposit', 'd1', { text: 'seed' }, { at: T0 }));
    const r = new Reconciler({ store, now: () => T0 });
    expect((await r.projectAll()).map((p) => p.entityId)).toEqual(['d1']);
    await expect(r.runOnce()).rejects.toThrow(/needs a client/);
  });
});
