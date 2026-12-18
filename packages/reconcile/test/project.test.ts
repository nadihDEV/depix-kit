import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { project } from '../src/project.js';
import { codes, HOUR, MIN, T0, timeline } from './helpers.js';

const at = (minutes: number) => ({ now: T0 + minutes * MIN });

describe('project', () => {
  it('returns null for no observations', () => {
    expect(project([], at(0))).toBeNull();
  });

  it('confirms a webhook with a matching status query', () => {
    const t = timeline().created(0).hook(1, 'approved', 'wh-1').poll(1.5, 'approved');
    const p = project(t.list, at(10));
    expect(p?.status).toBe('approved');
    expect(p?.confirmed).toBe(true);
    expect(p?.confirmedStatus).toBe('approved');
    expect(codes(p)).toEqual([]);
    expect(p?.history.map((h) => h.kind)).toEqual(['created', 'webhook', 'status']);
    expect(p?.history[1]?.provisional).toBe(false);
    expect(p?.createdAt).toBe(T0);
  });

  it('keeps a webhook provisional until the grace period, then flags it', () => {
    const t = timeline().created(0).poll(0.5, 'pending').hook(1, 'approved', 'wh-1');
    const early = project(t.list, at(2));
    expect(early?.status).toBe('approved');
    expect(early?.confirmed).toBe(false);
    expect(early?.provisional?.webhookId).toBe('wh-1');
    expect(early?.nextPollAt).toBe(T0 + MIN);
    expect(codes(early)).toEqual([]);
    expect(codes(project(t.list, at(4)))).toEqual(['WEBHOOK_NOT_CONFIRMED']);
  });

  it('flags repeated webhook ids as info and identical content as warn', () => {
    const t = timeline()
      .hookSame(1, 'approved', 'wh-1')
      .hookSame(2, 'approved', 'wh-1')
      .hookSame(3, 'approved', 'wh-2')
      .poll(3, 'approved');
    const p = project(t.list, at(10));
    expect(codes(p)).toEqual(['DUPLICATE_WEBHOOK', 'DUPLICATE_PAYLOAD']);
    expect(p?.divergences[0]?.severity).toBe('info');
    expect(p?.divergences[1]?.severity).toBe('warn');
    expect(p?.history.filter((h) => h.kind === 'webhook_duplicate')).toHaveLength(2);
  });

  it('flags a webhook that the status query contradicts', () => {
    const t = timeline().poll(0, 'pending').hook(1, 'approved', 'wh-1').poll(2, 'expired');
    const p = project(t.list, at(3));
    expect(codes(p)).toContain('STATUS_MISMATCH');
    expect(p?.status).toBe('expired');
    expect(p?.needsReview).toBe(true);
    expect(p?.divergences.find((d) => d.code === 'STATUS_MISMATCH')?.evidence).toEqual([2, 3]);
  });

  it('keeps the webhook when the query is merely behind it', () => {
    const t = timeline().poll(0, 'pending').hook(1, 'approved', 'wh-1').poll(1.2, 'pending');
    const p = project(t.list, at(2));
    expect(p?.status).toBe('approved');
    expect(p?.confirmed).toBe(false);
    expect(codes(p)).toEqual([]);
  });

  it('accepts a query that is ahead of the webhook', () => {
    const t = timeline().hook(1, 'approved', 'wh-1').poll(2, 'depix_sent');
    const p = project(t.list, at(2.5));
    expect(p?.status).toBe('depix_sent');
    expect(p?.confirmed).toBe(true);
  });

  it('does not apply a webhook older than the confirmed status', () => {
    const t = timeline().poll(0, 'depix_sent').hook(1, 'approved', 'wh-1');
    const p = project(t.list, at(2));
    expect(codes(p)).toEqual(['OUT_OF_ORDER']);
    expect(p?.status).toBe('depix_sent');
    expect(p?.confirmed).toBe(true);
  });

  it('ignores a late webhook equal to the confirmed status', () => {
    const t = timeline().poll(0, 'approved').hook(1, 'approved', 'wh-1');
    const p = project(t.list, at(10));
    expect(codes(p)).toEqual([]);
    expect(p?.confirmed).toBe(true);
  });

  it('flags status changes without a webhook after the grace period', () => {
    const t = timeline().poll(0, 'pending').poll(1, 'approved');
    expect(codes(project(t.list, at(2)))).toEqual([]);
    const p = project(t.list, at(5));
    expect(codes(p)).toEqual(['MISSING_WEBHOOK']);
    expect(p?.divergences[0]?.at).toBe(T0 + 3 * MIN);
  });

  it('marks under_bank_review without a webhook as documented (info)', () => {
    const t = timeline().poll(0, 'pending').poll(1, 'under_bank_review');
    const p = project(t.list, at(10));
    expect(p?.divergences.map((d) => [d.code, d.severity])).toEqual([['MISSING_WEBHOOK', 'info']]);
    expect(p?.nextPollAt).toBe(T0 + MIN + 6 * HOUR);
  });

  it('honours a custom set of expected webhooks', () => {
    const t = timeline().poll(0, 'pending').poll(1, 'approved').poll(2, 'depix_sent');
    const p = project(t.list, { ...at(10), expectWebhooks: { deposit: ['depix_sent'] } });
    expect(p?.divergences.map((d) => d.details?.status)).toEqual(['depix_sent']);
  });

  it('flags transitions the lifecycle does not lead to', () => {
    const t = timeline().poll(0, 'expired').poll(1, 'approved');
    expect(codes(project(t.list, at(1.5)))).toEqual(['UNEXPECTED_TRANSITION']);
  });

  it('flags a refund after approval once', () => {
    const t = timeline()
      .hook(0, 'approved', 'wh-0')
      .poll(0.5, 'approved')
      .hook(1, 'refunded', 'wh-1')
      .poll(2, 'refunded');
    const p = project(t.list, at(3));
    expect(codes(p)).toEqual(['POST_TERMINAL_CHANGE']);
    expect(p?.divergences[0]?.details).toEqual({ from: 'approved', to: 'refunded' });
  });

  it('sends unknown statuses to review and resolves them when readable again', () => {
    const t = timeline().poll(0, 'pending').poll(1, 'unknown').poll(2, 'unknown');
    const p = project(t.list, at(3));
    expect(codes(p)).toEqual(['UNKNOWN_STATUS']);
    expect(p?.divergences[0]?.evidence).toEqual([2, 3]);
    expect(p?.needsReview).toBe(true);
    expect(p?.status).toBe('pending');
    expect(p?.nextPollAt).toBe(T0 + 2 * MIN + 15 * MIN);
    t.poll(4, 'approved');
    const later = project(t.list, at(5));
    expect(codes(later)).toEqual([]);
    expect(later?.divergences[0]?.resolved?.note).toMatch(/readable/);
  });

  it('opens a new review for a different unknown value, also from webhooks', () => {
    const t = timeline().poll(0, 'mystery').hook(1, 'other_new', 'wh-1');
    const p = project(t.list, at(2));
    expect(codes(p)).toEqual(['UNKNOWN_STATUS', 'UNKNOWN_STATUS']);
    expect(p?.divergences[0]?.message).toMatch(/not in the documented list/);
  });

  it('records a MED and checks its amount', () => {
    const t = timeline()
      .poll(0, 'depix_sent', { valueInCents: 1500 })
      .med(10, 'med-1', { principalValueInCents: 1200 });
    const p = project(t.list, at(11));
    expect(p?.medOpened).toBe(true);
    expect(codes(p)).toEqual(['AMOUNT_MISMATCH']);
    expect(p?.history.at(-1)?.kind).toBe('med');
  });

  it('accepts a MED with the same amount and ignores its repeats', () => {
    const t = timeline()
      .poll(0, 'depix_sent', { valueInCents: 1500 })
      .med(10, 'med-1', { principalValueInCents: 1500 })
      .med(11, 'med-1', { principalValueInCents: 1500 });
    expect(codes(project(t.list, at(12)))).toEqual(['DUPLICATE_WEBHOOK']);
  });

  it('flags a MED for a deposit we never saw', () => {
    const t = timeline().med(0, 'med-1', { principalValueInCents: 100 });
    const p = project(t.list, at(1));
    expect(codes(p)).toEqual(['ORPHAN_MED']);
    expect(p?.status).toBeNull();
  });

  it('flags a deposit still pending after it expired', () => {
    const expiration = new Date(T0 + 70 * MIN).toISOString();
    const t = timeline()
      .created(0)
      .poll(1, 'pending', { expiration })
      .poll(61, 'pending', { expiration });
    expect(codes(project(t.list, at(71)))).toEqual([]);
    // Polls every 15 min after the first hour, but looks right after expiry.
    expect(project(t.list, at(62))?.nextPollAt).toBe(T0 + 70.5 * MIN);
    expect(codes(project(t.list, at(80)))).toEqual(['STALE_PENDING']);
  });

  it('flags an indeterminate POST until the deposit is seen', () => {
    const t = timeline('deposit', 'attempt:a1').attempt(0, 'indeterminate');
    const p = project(t.list, at(1));
    expect(codes(p)).toEqual(['INDETERMINATE_CREATE']);
    expect(p?.nextPollAt).toBeNull();
    expect(p?.attempt).toEqual({ outcome: 'indeterminate', at: T0 });
    const linked = timeline().attempt(0, 'indeterminate').poll(5, 'pending');
    expect(codes(project(linked.list, at(6)))).toEqual([]);
  });

  it('flags ids the API does not know', () => {
    const t = timeline('withdraw', 'simwd-x').notFound(0).notFound(1);
    const p = project(t.list, at(2));
    expect(codes(p)).toEqual(['REMOTE_NOT_FOUND']);
    expect(p?.remoteNotFound).toBe(true);
    expect(p?.nextPollAt).toBe(T0 + MIN + HOUR);
  });

  it('flags a deposit missing from a complete list and clears it when seen again', () => {
    const t = timeline().created(0).absent(30).absent(40);
    const p = project(t.list, at(41));
    expect(codes(p)).toEqual(['NOT_IN_LIST']);
    expect(p?.divergences[0]?.evidence).toEqual([2, 3]);
    t.listed(50, 'pending');
    expect(codes(project(t.list, at(51)))).toEqual([]);
  });

  it('handles withdrawal retries, returns and payout changes', () => {
    const t = timeline('withdraw', 'simwd-1')
      .created(0, { payoutAmountInCents: 10_000 })
      .poll(1, 'error', { payoutAmountInCents: 9_900 })
      .poll(2, 'sending', { payoutAmountInCents: 9_900 })
      .hook(3, 'sent', 'wh-1')
      .poll(3.5, 'sent', { payoutAmountInCents: 9_900 })
      .hook(60, 'returned', 'wh-2')
      .poll(61, 'returned', { payoutAmountInCents: 9_900 });
    const p = project(t.list, at(62));
    expect(codes(p).sort()).toEqual(['AMOUNT_MISMATCH', 'POST_TERMINAL_CHANGE']);
    expect(p?.status).toBe('returned');
  });

  it('lets an operator resolve divergences', () => {
    const t = timeline()
      .poll(0, 'expired')
      .poll(1, 'approved')
      .manual(2, { note: 'Checked with support', resolves: ['UNEXPECTED_TRANSITION'] });
    const p = project(t.list, at(10));
    expect(codes(p)).toEqual(['MISSING_WEBHOOK']);
    expect(p?.divergences.find((d) => d.code === 'UNEXPECTED_TRANSITION')?.resolved).toMatchObject({
      by: 3,
      note: 'Checked with support',
    });
    t.manual(11, { resolves: 'all' }).manual(12, { note: 'just a note' });
    const all = project(t.list, at(13));
    expect(codes(all)).toEqual([]);
    expect(all?.history.filter((h) => h.kind === 'note')).toHaveLength(3);
  });

  it('ignores webhooks without a status', () => {
    const tl = timeline().poll(0, 'pending');
    const base = tl.list[0];
    if (!base) throw new Error('missing');
    const { rawStatus: _drop, ...rest } = base;
    tl.list.push({
      ...rest,
      seq: 2,
      observedAt: T0 + MIN,
      source: 'webhook',
      webhookId: 'x',
      payloadHash: 'h',
    });
    const p = project(tl.list, at(2));
    expect(p?.status).toBe('pending');
    expect(p?.history.at(-1)?.kind).toBe('webhook');
  });

  it('does not depend on the order observations are passed in', () => {
    const t = timeline()
      .created(0)
      .poll(1, 'pending')
      .hook(2, 'approved', 'wh-1')
      .poll(3, 'approved')
      .hook(4, 'depix_sent', 'wh-2')
      .med(30, 'med-1', { principalValueInCents: 1 });
    const expected = project(t.list, at(60));
    fc.assert(
      fc.property(fc.shuffledSubarray(t.list, { minLength: t.list.length }), (shuffled) => {
        expect(project(shuffled, at(60))).toEqual(expected);
      }),
    );
  });
});

describe('review fixes', () => {
  it('applies a status that returns with a body identical to an earlier webhook', () => {
    const t = timeline()
      .hookSame(1, 'delayed', 'wh-1')
      .hookSame(2, 'under_review', 'wh-2')
      .hookSame(3, 'delayed', 'wh-3');
    const p = project(t.list, at(4));
    expect(codes(p)).not.toContain('DUPLICATE_PAYLOAD');
    expect(p?.status).toBe('delayed');
  });

  it('does not let a late webhook move a provisional status backwards', () => {
    const t = timeline('withdraw', 'simwd-FAKE-1')
      .hook(1, 'sent', 'wh-1')
      .hook(2, 'sending', 'wh-2');
    const p = project(t.list, at(3));
    expect(p?.status).toBe('sent');
    expect(codes(p)).toContain('OUT_OF_ORDER');
    expect(codes(p)).not.toContain('UNEXPECTED_TRANSITION');
  });

  it('keeps the latest payload when a webhook is not applied', () => {
    const t = timeline()
      .poll(0, 'depix_sent', { bankTxId: 'SIMFAKE-1', valueInCents: 500 })
      .hook(1, 'pending', 'wh-1', { bankTxId: null, valueInCents: 1 });
    const p = project(t.list, at(2));
    expect(p?.latest?.bankTxId).toBe('SIMFAKE-1');
  });

  it('knows the creation time only from our own POST', () => {
    expect(project(timeline().listed(0, 'pending').list, at(1))?.createdKnown).toBe(false);
    expect(project(timeline().created(0).list, at(1))?.createdKnown).toBe(true);
    expect(project(timeline().attempt(0, 'pending').list, at(1))?.createdKnown).toBe(true);
  });

  it('keeps watching a settled deposit after a late MED', () => {
    const DAY = 24 * HOUR;
    const t = timeline()
      .poll(0, 'depix_sent')
      .med((89 * DAY) / MIN, 'wh-med');
    const p = project(t.list, { now: T0 + 91 * DAY });
    expect(p?.nextPollAt).not.toBeNull();
  });
});
