import type { OperationAttempt } from '@depix-kit/sdk';
import { describe, expect, it } from 'vitest';
import {
  attemptEntityId,
  fromAttempt,
  fromDepositCreated,
  fromDepositStatus,
  fromListAbsence,
  fromNotFound,
  fromWebhook,
  fromWithdrawCreated,
  fromWithdrawStatus,
  manualNote,
} from '../src/observe.js';
import { MemoryObservationStore } from '../src/store.js';
import { T0 } from './helpers.js';

const deposit = {
  qrId: 'simqr-FAKE-1',
  status: 'approved',
  valueInCents: 1500,
  payerName: 'FULANO FICTÍCIO',
  payerTaxNumber: '111.111.111-11',
  payerEUID: 'EUSIM0001',
  pixKey: 'pix-fake',
  expiration: '2026-01-10T09:20:00-03:00',
};

describe('observation builders', () => {
  it('redacts personal data by default but hashes the raw payload', () => {
    const a = fromDepositStatus(deposit, { at: T0 });
    expect(a).toMatchObject({
      entity: 'deposit',
      entityId: 'simqr-FAKE-1',
      source: 'poll_status',
      rawStatus: 'approved',
    });
    expect(a.payload.payerName).toBe('[REDACTED]');
    expect(a.payload.payerTaxNumber).toBe('***.111.111-**');
    const other = fromDepositStatus({ ...deposit, payerName: 'OUTRO FICTÍCIO' }, { at: T0 });
    expect(other.payloadHash).not.toBe(a.payloadHash);
    const kept = fromDepositStatus(deposit, { at: T0, redact: (p) => p });
    expect(kept.payload.payerName).toBe('FULANO FICTÍCIO');
  });

  it('maps every webhook type to its entity', () => {
    expect(fromWebhook({ ...deposit, webhookType: 'deposit' }, 'wh-1', { at: T0 })).toMatchObject({
      entity: 'deposit',
      source: 'webhook',
      webhookId: 'wh-1',
      rawStatus: 'approved',
    });
    const w = fromWebhook(
      {
        webhookType: 'withdraw',
        id: 'simwd-1',
        status: 'sent',
        pixKey: 'k',
        expiration: 'x',
        depositAddress: 'lq1fake',
        depositAmountInCents: 1,
        payoutAmountInCents: 1,
      },
      undefined,
      { at: T0 },
    );
    expect(w).toMatchObject({ entity: 'withdraw', entityId: 'simwd-1' });
    expect(w).not.toHaveProperty('webhookId');
    const med = fromWebhook(
      {
        webhookType: 'med',
        qrId: 'simqr-FAKE-1',
        bankTxId: 'b',
        creationDateReport: 'd',
        euid: 'e',
        name: 'n',
        partnerId: 'p',
        principalValueInCents: 10,
        taxNumber: '111.111.111-11',
      },
      'm-1',
      { at: T0 },
    );
    expect(med).toMatchObject({ entity: 'deposit', source: 'med_webhook' });
    expect(med).not.toHaveProperty('rawStatus');
  });

  it('builds create, status, absence and not-found observations', () => {
    expect(
      fromDepositCreated({ id: 'q', qrCopyPaste: 'secret-qr', qrImageUrl: '' }, { at: T0 }).payload
        .qrCopyPaste,
    ).toBe('[REDACTED]');
    expect(
      fromWithdrawCreated(
        {
          withdrawalId: 'w',
          depositAddress: 'lq1fakeaddress000',
          depositAmountInCents: 1,
          payoutAmountInCents: 1,
        },
        { at: T0 },
      ).entityId,
    ).toBe('w');
    expect(
      fromWithdrawStatus(
        {
          id: 'w',
          status: 'sent',
          pixKey: 'k',
          expiration: 'x',
          depositAddress: 'a',
          depositAmountInCents: 1,
          payoutAmountInCents: 1,
        },
        { at: T0 },
      ).rawStatus,
    ).toBe('sent');
    expect(fromListAbsence('q', { start: 1, end: 2 }, { at: T0 }).payload).toEqual({
      absent: true,
      start: 1,
      end: 2,
    });
    expect(fromNotFound('withdraw', 'w', { at: T0 }).source).toBe('poll_not_found');
  });

  it('records attempts without the raw match values', () => {
    const attempt: OperationAttempt = {
      attemptId: 'a1',
      op: 'deposit',
      startedAt: T0,
      request: { amountInCents: 1500 },
      match: { amountInCents: 1500, timeoutSeconds: 3600 },
      outcome: 'indeterminate',
      error: { kind: 'timeout', message: 'timed out' },
    };
    const o = fromAttempt(attempt);
    expect(o.entityId).toBe('attempt:a1');
    expect(o.observedAt).toBe(T0);
    expect(o.payload).not.toHaveProperty('match');
    expect(o.payload.error).toEqual({ kind: 'timeout', message: 'timed out' });
    const done = fromAttempt(
      { ...attempt, outcome: 'created', remoteId: 'q', finishedAt: T0 + 5, requestId: 'r' },
      { redact: (p) => p },
    );
    expect(done).toMatchObject({ entityId: 'q', observedAt: T0 + 5 });
    expect(done.payload.requestId).toBe('r');
    expect(attemptEntityId({ attemptId: 'x' })).toBe('attempt:x');
  });

  it('keeps manual notes verbatim', () => {
    expect(
      manualNote('deposit', 'q', { text: 'ok', resolves: 'all', by: 'ops' }, { at: T0 }).payload,
    ).toEqual({
      note: 'ok',
      resolves: 'all',
      by: 'ops',
    });
    expect(manualNote('deposit', 'q', {}, { at: T0 }).payload).toEqual({});
  });
});

describe('MemoryObservationStore', () => {
  it('appends, indexes and pages', async () => {
    const store = new MemoryObservationStore();
    const a = await store.append(fromDepositStatus(deposit, { at: T0 }));
    await store.append(fromNotFound('withdraw', 'w', { at: T0 }));
    await store.append(fromDepositStatus(deposit, { at: T0 + 1 }));
    expect(a.seq).toBe(1);
    expect(Object.isFrozen(a)).toBe(true);
    expect((await store.byEntity('deposit', 'simqr-FAKE-1')).map((o) => o.seq)).toEqual([1, 3]);
    expect(await store.byEntity('deposit', 'none')).toEqual([]);
    expect(await store.entities()).toEqual([
      { entity: 'deposit', entityId: 'simqr-FAKE-1' },
      { entity: 'withdraw', entityId: 'w' },
    ]);
    expect((await store.since(1)).map((o) => o.seq)).toEqual([2, 3]);
    expect((await store.since(0, 1)).map((o) => o.seq)).toEqual([1]);
  });
});
