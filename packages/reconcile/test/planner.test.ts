import { DEPOSITS_PAGE_CAP } from '@depix-kit/sdk';
import { describe, expect, it } from 'vitest';
import {
  checkSweep,
  initialBudgets,
  type PollCandidate,
  pause,
  perMinute,
  planPolls,
  planSweep,
  refill,
  webhookAuthFailed,
} from '../src/planner.js';
import { HOUR, MIN, T0 } from './helpers.js';

const cand = (id: string, over: Partial<PollCandidate> = {}): PollCandidate => ({
  entity: 'deposit',
  entityId: id,
  status: 'pending',
  confirmed: true,
  needsReview: false,
  remoteNotFound: false,
  lastObservedAt: T0 - 2 * HOUR,
  lastPolledAt: T0 - 2 * HOUR,
  lastChangeAt: T0 - 2 * HOUR,
  nextPollAt: T0 - MIN,
  ...over,
});

describe('budgets', () => {
  it('runs at 80% of the documented limits', () => {
    expect(perMinute('deposits')).toBe(9);
    expect(perMinute('deposit-status')).toBe(48);
    expect(perMinute('deposits', 0.01)).toBe(1);
    expect(initialBudgets(T0)['withdraw-status']).toEqual({ tokens: 48, updatedAt: T0 });
  });

  it('refills over time and honours pauses', () => {
    const empty = { tokens: 0, updatedAt: T0 };
    expect(refill(empty, 48, T0 + 30_000).tokens).toBe(24);
    expect(refill(empty, 48, T0 + 10 * MIN).tokens).toBe(48);
    expect(refill(empty, 48, T0 - 1).tokens).toBe(0);
    const paused = pause({ tokens: 10, updatedAt: T0 }, T0, 5_000);
    expect(paused).toEqual({ tokens: 0, updatedAt: T0, pausedUntil: T0 + 5_000 });
    expect(refill(paused, 48, T0 + 1_000).pausedUntil).toBe(T0 + 5_000);
    expect(refill(paused, 48, T0 + 6_000).pausedUntil).toBeUndefined();
    expect(pause(empty, T0).pausedUntil).toBe(T0 + MIN);
  });
});

describe('planPolls', () => {
  it('orders by priority and due time, within budget', () => {
    const budgets = initialBudgets(T0);
    budgets['deposit-status'].tokens = 2;
    const plan = planPolls(
      T0,
      [
        cand('slow', { nextPollAt: T0 - 10 * MIN }),
        cand('webhook', { confirmed: false, provisionalAt: T0 - 1, nextPollAt: T0 - 1 }),
        cand('later', { nextPollAt: T0 + 5 * MIN }),
        cand('never', { nextPollAt: null }),
        cand('w', { entity: 'withdraw' }),
        cand('fresh', { lastPolledAt: undefined }),
      ],
      budgets,
    );
    expect(plan.polls.map((p) => p.entityId)).toEqual(['webhook', 'fresh', 'w']);
    expect(plan.polls[2]?.endpoint).toBe('withdraw-status');
    expect(plan.deferred).toBe(1);
    expect(plan.budgets['deposit-status'].tokens).toBe(0);
    expect(plan.wakeAt).toBeLessThan(T0 + 5 * MIN);
    expect(plan.wakeAt).toBeGreaterThan(T0);
  });

  it('defers everything while paused and wakes when the pause ends', () => {
    const budgets = initialBudgets(T0);
    budgets['deposit-status'] = pause(budgets['deposit-status'], T0, 20_000);
    const plan = planPolls(T0, [cand('a')], budgets);
    expect(plan.polls).toEqual([]);
    expect(plan.deferred).toBe(1);
    expect(plan.wakeAt).toBe(T0 + 20_000);
  });

  it('reports the next due time when nothing is due', () => {
    expect(planPolls(T0, [cand('a', { nextPollAt: T0 + MIN })], initialBudgets(T0)).wakeAt).toBe(
      T0 + MIN,
    );
    expect(planPolls(T0, [], initialBudgets(T0)).wakeAt).toBeNull();
  });
});

describe('sweep', () => {
  it('plans overlapping windows up to now', () => {
    expect(planSweep(T0 - 2 * HOUR, T0)).toEqual([
      { start: T0 - 2 * HOUR - 15 * MIN, end: T0 - HOUR - 15 * MIN },
      { start: T0 - HOUR - 30 * MIN, end: T0 - 30 * MIN },
      { start: T0 - 45 * MIN, end: T0 },
    ]);
    expect(planSweep(T0 - 100 * HOUR, T0, { maxWindows: 2 })).toHaveLength(2);
    expect(planSweep(T0 + MIN, T0, { overlapMs: 0 })).toEqual([]);
  });

  const window = { start: T0 - HOUR, end: T0 };
  const item = (qrId: string) => ({ qrId, status: 'pending', bankTxId: null });

  it('turns rows into observations and flags missing known deposits', () => {
    const r = checkSweep({
      window,
      items: [item('a')],
      truncated: false,
      known: [
        { qrId: 'a', createdAt: T0 - 30 * MIN },
        { qrId: 'b', createdAt: T0 - 30 * MIN },
        { qrId: 'edge', createdAt: T0 - 5 * MIN },
        { qrId: 'old', createdAt: T0 - 2 * HOUR },
      ],
      at: T0,
    });
    expect(r.divergences).toEqual([]);
    expect(
      r.observations.map((o) => [o.entityId, o.source, o.payload.absent ?? o.rawStatus]),
    ).toEqual([
      ['a', 'poll_list', 'pending'],
      ['b', 'poll_list', true],
    ]);
  });

  it('flags a truncated list and skips absence checks', () => {
    const r = checkSweep({
      window,
      items: [item('a')],
      truncated: true,
      known: [{ qrId: 'b', createdAt: T0 - 30 * MIN }],
      at: T0,
      redact: (p) => p,
    });
    expect(r.divergences.map((d) => d.code)).toEqual(['LIST_TRUNCATED']);
    expect(r.observations).toHaveLength(1);
    const full = Array.from({ length: DEPOSITS_PAGE_CAP }, (_, i) => item(`q${i}`));
    expect(
      checkSweep({ window, items: full, truncated: false, known: [], at: T0 }).divergences,
    ).toHaveLength(1);
  });

  it('builds a webhook auth divergence without entity', () => {
    expect(webhookAuthFailed(T0, 'bad_secret')).toMatchObject({
      code: 'WEBHOOK_AUTH_FAILED',
      severity: 'warn',
      details: { reason: 'bad_secret' },
    });
  });
});

describe('consecutive sweeps', () => {
  it('leave no unchecked gap between short windows', () => {
    const first = checkSweep({
      window: { start: T0 - 15 * MIN, end: T0 },
      items: [],
      truncated: false,
      known: [],
      at: T0,
    });
    // Next sweep 5 minutes later: a deposit created right where the first check stopped.
    const missed = { qrId: 'gap', createdAt: first.checkedTo };
    const second = checkSweep({
      window: { start: T0 - 15 * MIN, end: T0 + 5 * MIN },
      items: [],
      truncated: false,
      known: [missed],
      at: T0 + 5 * MIN,
      checkFrom: first.checkedTo,
    });
    expect(second.observations.map((o) => o.entityId)).toEqual(['gap']);
    expect(second.checkedTo).toBe(T0 - 5 * MIN);
  });
});
