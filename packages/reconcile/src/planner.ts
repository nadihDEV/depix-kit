import { cite, DEPOSITS_PAGE_CAP, type DepositListItem } from '@depix-kit/sdk';
import { divergence } from './divergences.js';
import { fromListAbsence, fromListItem, type ObserveOptions } from './observe.js';
import { pollPriority, type ScheduleInput } from './schedule.js';
import type { Divergence, EntityKind, NewObservation } from './types.js';

const MIN = 60_000;

/** Endpoints the reconciler polls, with their documented per-minute limits. */
export const DOCUMENTED_LIMITS = {
  deposits: 12,
  'deposit-status': 60,
  'withdraw-status': 60,
} as const;
export type PollEndpoint = keyof typeof DOCUMENTED_LIMITS;

export const LIMIT_SOURCES = cite(['LIM'], {
  assumption: 'The reconciler keeps a 20% margin (80% of each limit) for other calls you make.',
});

/** Token bucket as plain data, so it can be persisted. */
export interface Bucket {
  tokens: number;
  updatedAt: number;
  /** Set after a 429: no calls until then. */
  pausedUntil?: number | undefined;
}
export type Budgets = Record<PollEndpoint, Bucket>;

export function perMinute(endpoint: PollEndpoint, share = 0.8): number {
  return Math.max(1, Math.floor(DOCUMENTED_LIMITS[endpoint] * share));
}

export function initialBudgets(now: number, share = 0.8): Budgets {
  const b = (e: PollEndpoint): Bucket => ({ tokens: perMinute(e, share), updatedAt: now });
  return {
    deposits: b('deposits'),
    'deposit-status': b('deposit-status'),
    'withdraw-status': b('withdraw-status'),
  };
}

/** Refills a bucket for the time elapsed. Returns a new object. */
export function refill(bucket: Bucket, capacity: number, now: number): Bucket {
  const elapsed = Math.max(0, now - bucket.updatedAt);
  return {
    tokens: Math.min(capacity, bucket.tokens + (elapsed * capacity) / MIN),
    updatedAt: now,
    pausedUntil:
      bucket.pausedUntil !== undefined && bucket.pausedUntil > now ? bucket.pausedUntil : undefined,
  };
}

/** Empties the bucket after a 429 until `Retry-After` (or one minute) has passed. */
export function pause(_bucket: Bucket, now: number, retryAfterMs = MIN): Bucket {
  return { tokens: 0, updatedAt: now, pausedUntil: now + retryAfterMs };
}

export interface PollCandidate extends ScheduleInput {
  nextPollAt: number | null;
}

export interface PlannedPoll {
  entity: EntityKind;
  entityId: string;
  endpoint: 'deposit-status' | 'withdraw-status';
  priority: 1 | 2 | 3 | 4 | 5;
  dueAt: number;
}

export interface PollPlan {
  polls: PlannedPoll[];
  /** Due now but over budget; they stay due for the next round. */
  deferred: number;
  budgets: Budgets;
  /** When the next poll becomes due, or `null` if nothing is scheduled. */
  wakeAt: number | null;
}

/**
 * Picks which items to query by id now. Pure: returns the plan and the
 * updated buckets; a thin runner calls the SDK. Most urgent first (unconfirmed
 * webhooks, never-queried items, QR codes about to expire, recent changes,
 * then the slow tail), oldest due first within a priority.
 */
export function planPolls(
  now: number,
  candidates: readonly PollCandidate[],
  budgets: Budgets,
  share = 0.8,
): PollPlan {
  const next: Budgets = {
    deposits: refill(budgets.deposits, perMinute('deposits', share), now),
    'deposit-status': refill(budgets['deposit-status'], perMinute('deposit-status', share), now),
    'withdraw-status': refill(budgets['withdraw-status'], perMinute('withdraw-status', share), now),
  };
  const due = candidates
    .filter((c) => c.nextPollAt !== null && c.nextPollAt <= now)
    .map((c) => ({ c, priority: pollPriority(c, now), dueAt: c.nextPollAt as number }))
    .sort(
      (a, b) =>
        a.priority - b.priority || a.dueAt - b.dueAt || (a.c.entityId < b.c.entityId ? -1 : 1),
    );

  const polls: PlannedPoll[] = [];
  let deferred = 0;
  const starved = new Set<PlannedPoll['endpoint']>();
  for (const { c, priority, dueAt } of due) {
    const endpoint = c.entity === 'deposit' ? 'deposit-status' : 'withdraw-status';
    const bucket = next[endpoint];
    if (bucket.pausedUntil !== undefined || bucket.tokens < 1) {
      deferred++;
      starved.add(endpoint);
      continue;
    }
    bucket.tokens -= 1;
    polls.push({ entity: c.entity, entityId: c.entityId, endpoint, priority, dueAt });
  }

  let wakeAt: number | null = null;
  for (const c of candidates) {
    if (c.nextPollAt === null || c.nextPollAt <= now) continue;
    if (wakeAt === null || c.nextPollAt < wakeAt) wakeAt = c.nextPollAt;
  }
  for (const e of starved) {
    // When the starved endpoint has its next token.
    const b = next[e];
    const at = b.pausedUntil ?? now + Math.ceil(((1 - b.tokens) * MIN) / perMinute(e, share));
    wakeAt = wakeAt === null ? at : Math.min(wakeAt, at);
  }
  return { polls, deferred, budgets: next, wakeAt };
}

export interface SweepWindow {
  start: number;
  end: number;
}

export const SWEEP_SOURCES = cite(['DEPS', 'WH'], {
  assumption:
    'Window size and overlap are local choices; the docs name GET /deposits as the fallback sweep.',
});

/**
 * Windows for sweeping `GET /deposits` from `cursor` to `now`: one hour each,
 * each starting 10 minutes before the previous end so late rows are not lost.
 * The SDK `depositsAll` bisects any window that hits the 200-row cap.
 */
export function planSweep(
  cursor: number,
  now: number,
  { windowMs = 60 * MIN, overlapMs = 15 * MIN, maxWindows = 24 } = {},
): SweepWindow[] {
  const windows: SweepWindow[] = [];
  let start = cursor - overlapMs;
  while (start < now && windows.length < maxWindows) {
    const end = Math.min(start + windowMs, now);
    windows.push({ start, end });
    if (end >= now) break;
    start = end - overlapMs;
  }
  return windows;
}

export interface SweepResult {
  observations: NewObservation[];
  divergences: Divergence[];
  /** Creation times below this were checked for absences; pass it as `checkFrom` next time. */
  checkedTo: number;
}

/**
 * Turns one swept window into observations. Rows become `poll_list`
 * observations; known deposits created in `[checkFrom, window.end - marginMs)`
 * that the list did not return become absences, unless the list was
 * truncated. `checkFrom` defaults to `window.start + marginMs`; pass the
 * previous `checkedTo` so consecutive sweeps leave no unchecked gap. Keep
 * the sweep overlap larger than the margin so `checkFrom` stays inside the
 * window.
 */
export function checkSweep(input: {
  window: SweepWindow;
  items: readonly DepositListItem[];
  truncated: boolean;
  known: ReadonlyArray<{ qrId: string; createdAt: number }>;
  at: number;
  marginMs?: number;
  checkFrom?: number;
  redact?: ObserveOptions['redact'];
}): SweepResult {
  const o: ObserveOptions = { at: input.at, ...(input.redact ? { redact: input.redact } : {}) };
  const observations = input.items.map((i) => fromListItem(i, o));
  const divergences: Divergence[] = [];
  if (input.truncated || input.items.length >= DEPOSITS_PAGE_CAP) {
    divergences.push(
      divergence('LIST_TRUNCATED', {
        at: input.at,
        evidence: [],
        message: `GET /deposits still returned ${DEPOSITS_PAGE_CAP} rows for the smallest window; some deposits were not listed.`,
        details: { ...input.window },
      }),
    );
    return { observations, divergences, checkedTo: input.checkFrom ?? input.window.start };
  }
  const margin = input.marginMs ?? 10 * MIN;
  const from = Math.max(input.checkFrom ?? input.window.start + margin, input.window.start);
  const to = input.window.end - margin;
  const listed = new Set(input.items.map((i) => i.qrId));
  for (const k of input.known) {
    if (listed.has(k.qrId)) continue;
    if (k.createdAt < from || k.createdAt >= to) continue;
    observations.push(fromListAbsence(k.qrId, input.window, o));
  }
  // The first sweep has no previous mark: start the mark at `to` so the next sweep checks from there.
  return {
    observations,
    divergences,
    checkedTo: input.checkFrom === undefined ? to : Math.max(from, to),
  };
}

/** A webhook rejected before its body was read. */
export function webhookAuthFailed(at: number, reason: string): Divergence {
  return divergence('WEBHOOK_AUTH_FAILED', { at, evidence: [], details: { reason } });
}
