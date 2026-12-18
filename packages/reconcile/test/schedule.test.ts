import { describe, expect, it } from 'vitest';
import { nextPollAt, pollInterval, pollPriority, type ScheduleInput } from '../src/schedule.js';
import { HOUR, MIN, T0 } from './helpers.js';

const DAY = 24 * HOUR;
const item = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  entity: 'deposit',
  entityId: 'q1',
  status: 'pending',
  confirmed: true,
  needsReview: false,
  remoteNotFound: false,
  lastObservedAt: T0,
  lastPolledAt: T0,
  lastChangeAt: T0,
  ...over,
});

describe('schedule', () => {
  it('slows down active items as they age', () => {
    expect(pollInterval(item(), T0 + MIN)).toBe(MIN);
    expect(pollInterval(item(), T0 + 2 * HOUR)).toBe(15 * MIN);
    expect(pollInterval(item(), T0 + 2 * DAY)).toBe(6 * HOUR);
  });

  it('keeps watching settled items until the horizon', () => {
    const s = item({ status: 'depix_sent' });
    expect(pollInterval(s, T0 + MIN)).toBe(15 * MIN);
    expect(pollInterval(s, T0 + DAY)).toBe(6 * HOUR);
    expect(pollInterval(s, T0 + 30 * DAY)).toBe(DAY);
    expect(pollInterval(s, T0 + 91 * DAY)).toBeNull();
    expect(pollInterval(s, T0 + 8 * DAY, { watchHorizonDays: 7 })).toBeNull();
    expect(nextPollAt(s, T0 + 91 * DAY)).toBeNull();
  });

  it('uses fixed intervals for special cases', () => {
    expect(pollInterval(item({ remoteNotFound: true }), T0)).toBe(HOUR);
    expect(pollInterval(item({ status: 'under_bank_review' }), T0)).toBe(6 * HOUR);
    expect(pollInterval(item({ needsReview: true }), T0)).toBe(15 * MIN);
  });

  it('falls back to creation or observation time', () => {
    const fresh = item({
      lastPolledAt: undefined,
      lastChangeAt: undefined,
      createdAt: T0,
      status: null,
    });
    expect(nextPollAt(fresh, T0)).toBe(T0 + MIN);
    const bare = item({ lastPolledAt: undefined, lastChangeAt: undefined, status: null });
    expect(nextPollAt(bare, T0)).toBe(T0 + MIN);
    expect(nextPollAt(item({ entityId: 'attempt:1' }), T0)).toBeNull();
    expect(nextPollAt(item({ confirmed: false, provisionalAt: T0 + 5 }), T0)).toBe(T0 + 5);
  });

  it('ranks urgency', () => {
    expect(pollPriority(item({ confirmed: false, provisionalAt: T0 }), T0)).toBe(1);
    expect(pollPriority(item({ lastPolledAt: undefined }), T0)).toBe(2);
    expect(pollPriority(item({ expiresAt: T0 + 5 * MIN }), T0)).toBe(3);
    expect(pollPriority(item({ expiresAt: T0 + HOUR }), T0 + MIN)).toBe(4);
    expect(pollPriority(item(), T0 + 2 * HOUR)).toBe(5);
    expect(pollPriority(item({ lastChangeAt: undefined }), T0)).toBe(5);
  });
});

describe('list-only items', () => {
  it('are queried by id right away to fetch the amount and payer', () => {
    const item = {
      entity: 'deposit' as const,
      entityId: 'simqr-FICTICIO-list',
      status: 'depix_sent',
      confirmed: true,
      needsReview: false,
      remoteNotFound: false,
      lastPolledAt: 1_000,
      lastObservedAt: 1_000,
      detailsKnown: false,
    };
    expect(nextPollAt(item, 2_000)).toBe(1_000);
    expect(pollPriority(item, 2_000)).toBe(2);
    expect(nextPollAt({ ...item, detailsKnown: true }, 2_000)).toBeGreaterThan(1_000);
  });
});
