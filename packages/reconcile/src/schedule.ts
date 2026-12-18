import { cite } from '@depix-kit/sdk';
import { SETTLED } from './graph.js';
import type { EntityKind } from './types.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface ScheduleOptions {
  /** Stop polling settled items this long after their last change. Default 90 days. */
  watchHorizonDays?: number;
}

export const SCHEDULE_SOURCES = cite(['ST', 'LIM', 'WHM'], {
  assumption:
    'Polling intervals are a local policy. The MED window is not documented, so settled items are watched for 90 days by default.',
});

/** What the scheduler needs to know about one item. */
export interface ScheduleInput {
  entity: EntityKind;
  entityId: string;
  status: string | null;
  confirmed: boolean;
  needsReview: boolean;
  remoteNotFound: boolean;
  createdAt?: number | undefined;
  lastChangeAt?: number | undefined;
  lastPolledAt?: number | undefined;
  lastObservedAt: number;
  provisionalAt?: number | undefined;
  /** Deposit QR expiration (ms), when known. */
  expiresAt?: number | undefined;
  /**
   * False when only list rows were seen. `GET /deposits` rows carry just qrId,
   * status and bankTxId, so the amount and payer need one query by id.
   */
  detailsKnown?: boolean | undefined;
  /** When a MED was last opened; restarts the watch horizon of a settled deposit. */
  medOpenedAt?: number | undefined;
}

/** Interval between status queries for an item, or `null` to stop. */
export function pollInterval(
  item: ScheduleInput,
  now: number,
  options: ScheduleOptions = {},
): number | null {
  const changedAt = item.lastChangeAt ?? item.createdAt ?? item.lastObservedAt;
  const sinceChange = now - Math.max(changedAt, item.medOpenedAt ?? 0);
  if (item.remoteNotFound) return HOUR;
  if (item.status === 'under_bank_review') return 6 * HOUR; // "polling again changes nothing"
  if (item.needsReview) return 15 * MIN;
  if (item.status !== null && SETTLED[item.entity].has(item.status)) {
    if (sinceChange > (options.watchHorizonDays ?? 90) * DAY) return null;
    if (sinceChange < HOUR) return 15 * MIN;
    if (sinceChange < 7 * DAY) return 6 * HOUR;
    return DAY;
  }
  if (sinceChange < HOUR) return MIN;
  if (sinceChange < DAY) return 15 * MIN;
  return 6 * HOUR;
}

/** When the item should next be queried by id, or `null` when it no longer needs to be. */
export function nextPollAt(
  item: ScheduleInput,
  now: number,
  options: ScheduleOptions = {},
): number | null {
  if (item.entityId.startsWith('attempt:')) return null; // recovered via the list, not by id
  if (!item.confirmed && item.provisionalAt !== undefined) return item.provisionalAt;
  if (item.detailsKnown === false && !item.remoteNotFound) return item.lastObservedAt;
  const interval = pollInterval(item, now, options);
  if (interval === null) return null;
  const base = item.lastPolledAt ?? item.createdAt ?? item.lastObservedAt;
  let next = base + interval;
  if (item.status === 'pending' && item.expiresAt !== undefined) {
    // Look right after the QR expires instead of waiting for the next slot.
    const atExpiry = item.expiresAt + 30_000;
    if (atExpiry > base && atExpiry < next) next = atExpiry;
  }
  return next;
}

/** Lower is more urgent. Matches the planner order in the architecture notes. */
export function pollPriority(item: ScheduleInput, now: number): 1 | 2 | 3 | 4 | 5 {
  if (!item.confirmed && item.provisionalAt !== undefined) return 1;
  if (item.lastPolledAt === undefined || item.detailsKnown === false) return 2;
  if (item.status === 'pending' && item.expiresAt !== undefined && item.expiresAt - now < 10 * MIN)
    return 3;
  if (item.lastChangeAt !== undefined && now - item.lastChangeAt < HOUR) return 4;
  return 5;
}
