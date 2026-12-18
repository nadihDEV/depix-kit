import {
  DepixComplianceBlockedError,
  DepixEdgeRejectionError,
  DepixIndeterminateOperationError,
  DepixRateLimitError,
} from '@depix-kit/sdk';
import { describe, expect, it } from 'vitest';
import { createRng, fakeAddress } from '../src/fixtures.js';
import { setup } from './helpers.js';

const rng = createRng(7);

describe('SDK ↔ simulator: deposit lifecycle', () => {
  it('creates, pays and settles a deposit; webhooks arrive authenticated and in order', async () => {
    const { client, events, control, run } = setup();
    const { data } = await client.deposit({
      amountInCents: 15000,
      depixAddress: fakeAddress.liquid(rng),
      timeout: 3600,
    });
    expect(data.qrCopyPaste).toContain('FICTICIO');
    expect((await client.depositStatus(data.id)).data.status).toBe('pending');
    await control(`/deposits/${data.id}/pay`, { customerMessage: '<script>alert(1)</script>' });
    await run(10_000);
    const status = await client.depositStatus(data.id);
    expect(status.data).toMatchObject({ status: 'depix_sent', valueInCents: 15000 });
    expect(status.data.payerName).toMatch(/^FICTÍCIO /);
    expect(status.data.payerTaxNumber).toMatch(/^(\d)\1{10}$/);
    expect(events.map((e) => e.event.webhookType === 'deposit' && e.event.status)).toEqual([
      'under_review',
      'approved',
      'depix_sent',
    ]);
    const list = await client.deposits({ start: '2026-01-10', end: '2026-01-11' });
    expect(list.data).toEqual([
      { qrId: data.id, status: 'depix_sent', bankTxId: expect.stringMatching(/^SIMFAKE/) },
    ]);
  });

  it('holds delayed deposits until delayUntil', async () => {
    const { client, control, run } = setup();
    const { data } = await client.deposit({ amountInCents: 5000, delayDepixInHours: 2 });
    expect(data.delayInHours).toBe(2);
    await control(`/deposits/${data.id}/pay`, {});
    await run(5000);
    const s = await client.depositStatus(data.id);
    expect(s.data.status).toBe('delayed');
    expect(s.data.delayUntil).toMatch(/-03:00$/);
    await run(2 * 3600_000, 600_000);
    await run(5000);
    expect((await client.depositStatus(data.id)).data.status).toBe('depix_sent');
  });

  it('expires unpaid QR codes and reports no_depix_to_send for tiny payments', async () => {
    const { client, control, run } = setup();
    const a = await client.deposit({ amountInCents: 5000, timeout: 1200 });
    await run(1_300_000, 100_000);
    expect((await client.depositStatus(a.data.id)).data.status).toBe('expired');
    const b = await client.deposit({ amountInCents: 5000 });
    await control(`/deposits/${b.data.id}/pay`, { amountInCents: 50 });
    expect((await client.depositStatus(b.data.id)).data.status).toBe('no_depix_to_send');
    const again = await control(`/deposits/${b.data.id}/pay`, {});
    expect(again.status).toBe(409);
  });

  it('MED: webhook for the open claim, then the deposit becomes refunded', async () => {
    const { client, events, control, run } = setup();
    const { data } = await client.deposit({ amountInCents: 20000 });
    expect((await control(`/deposits/${data.id}/med`, {})).status).toBe(409); // not paid yet
    await control(`/deposits/${data.id}/pay`, {});
    await run(10_000);
    await control(`/deposits/${data.id}/med`, { principalValueInCents: 12000 });
    await run(15_000);
    const med = events.find((e) => e.event.webhookType === 'med');
    expect(med?.event).toMatchObject({
      qrId: data.id,
      principalValueInCents: 12000,
      partnerId: 'partner-sim',
    });
    expect((await client.depositStatus(data.id)).data.status).toBe('refunded');
  });

  it('under_bank_review sends no webhook on entry', async () => {
    const { client, events, control, run } = setup({ scenario: 'under-bank-review' });
    const { data } = await client.deposit({ amountInCents: 3000 });
    await run(6000);
    expect((await client.depositStatus(data.id)).data.status).toBe('under_bank_review');
    expect(events).toHaveLength(0);
    await run(15_000);
    expect(events.map((e) => (e.event as { status: string }).status)).toEqual([
      'approved',
      'depix_sent',
    ]);
    expect((await control('/deposits')).body.deposits).toHaveLength(1);
  });
});

describe('SDK ↔ simulator: withdrawals', () => {
  const base = { pixKey: 'ana.exemplo@exemplo.invalid', taxNumber: '22222222222', timeout: 3600 };

  it('funds within 5% and recalculates the payout', async () => {
    const { client, control, run, events } = setup();
    const { data } = await client.withdraw({
      ...base,
      payoutAmountInCents: 123400,
      refundAddress: fakeAddress.liquid(rng),
    });
    expect(data).toMatchObject({ depositAmountInCents: 124647, payoutAmountInCents: 123400 });
    expect(data.depositAddress).toMatch(/^lq1/);
    await control(`/withdrawals/${data.withdrawalId}/fund`, { amountInCents: 120000 });
    await run(5000);
    const s = await client.withdrawStatus(data.withdrawalId);
    expect(s.data).toMatchObject({
      status: 'sent',
      depositAmountInCents: 120000,
      payoutAmountInCents: 118800,
    });
    expect(s.data.receiverTaxNumber).toMatch(/^\*\*\*\./);
    expect(events.map((e) => (e.event as { status: string }).status)).toEqual(['sending', 'sent']);
  });

  it('beyond 5% the deposit is ignored and refunded without a webhook', async () => {
    const { client, control, run, events } = setup();
    const { data } = await client.withdraw({
      ...base,
      payoutAmountInCents: 10000,
      refundAddress: fakeAddress.liquid(rng),
    });
    const r = await control(`/withdrawals/${data.withdrawalId}/fund`, { amountInCents: 5000 });
    expect(r.body.result).toBe('ignored');
    await run(3000);
    const s = await client.withdrawStatus(data.withdrawalId);
    expect(s.data).toMatchObject({
      status: 'refunded',
      refund: { reason: 'deposit_dropped', feeInCents: 0, netAmountInCents: 5000 },
    });
    expect(events).toHaveLength(0);
  });

  it('error → sending → sent keeps the same id', async () => {
    const { client, run, events } = setup({ scenario: 'withdraw-error-then-sent' });
    const { data } = await client.withdraw({ ...base, depositAmountInCents: 5000 });
    await run(20_000);
    expect(events.map((e) => (e.event as { status: string }).status)).toEqual([
      'sending',
      'error',
      'sending',
      'sent',
    ]);
    expect(new Set(events.map((e) => (e.event as { id: string }).id))).toEqual(
      new Set([data.withdrawalId]),
    );
  });

  it('sent → returned → refunded with a refund object', async () => {
    const { client, run } = setup({ scenario: 'withdraw-returned' });
    const { data } = await client.withdraw({
      ...base,
      depositAmountInCents: 5000,
      refundAddress: fakeAddress.liquid(rng),
    });
    await run(30_000);
    const s = await client.withdrawStatus(data.withdrawalId);
    expect(s.data.status).toBe('refunded');
    expect(s.data.refund?.txId).toMatch(/^0{16}/);
  });
});

describe('SDK ↔ simulator: failure scenarios', () => {
  it('post-timeout-created: indeterminate error, then recoverDeposit finds the deposit', async () => {
    const { client } = setup({ scenario: 'post-timeout-created' });
    const err = await client.deposit({ amountInCents: 7700, timeout: 3600 }).catch((e) => e);
    expect(err).toBeInstanceOf(DepixIndeterminateOperationError);
    const found = await client.recoverDeposit(err.attempt);
    expect(found.kind).toBe('found');
    // the second call works normally
    expect((await client.deposit({ amountInCents: 7700 })).data.id).toBeTruthy();

    const wErr = await client
      .withdraw({
        pixKey: 'k@exemplo.invalid',
        euid: 'EUSIM1',
        depositAmountInCents: 5000,
        timeout: 1200,
      })
      .catch((e) => e);
    expect(wErr).toBeInstanceOf(DepixIndeterminateOperationError);
  });

  it('maintenance: 503 + Retry-After twice, nothing created, then the SDK gives up after one resend', async () => {
    const { client, sim } = setup({ scenario: 'maintenance' });
    const err = await client.deposit({ amountInCents: 5000 }).catch((e) => e);
    expect(err.kind).toBe('unavailable');
    expect(sim.engine.state.deposits.size).toBe(0);
    expect((await client.deposit({ amountInCents: 5000 })).meta.attempts).toBe(1);
  });

  it('compliance-blocked and edge-rejection are final', async () => {
    const c1 = setup({ scenario: 'compliance-blocked' }).client;
    const e1 = await c1
      .withdraw({
        pixKey: 'k',
        taxNumber: '33333333333',
        depositAmountInCents: 5000,
        timeout: 1200,
      })
      .catch((e) => e);
    expect(e1).toBeInstanceOf(DepixComplianceBlockedError);
    expect(e1.supportReference).toMatch(/^SIM-/);
    const c2 = setup({ scenario: 'edge-rejection' }).client;
    await expect(c2.deposit({ amountInCents: 5000 })).rejects.toBeInstanceOf(
      DepixEdgeRejectionError,
    );
  });

  it('rate-limited: the SDK waits Retry-After on reads', async () => {
    const { client, clock } = setup({
      scenario: 'rate-limited',
      client: { retry: { maxReadAttempts: 3, random: () => 0.5 } },
    });
    await client.ping();
    await client.ping(); // 1/min: the second call waits Retry-After, then succeeds
    expect(clock.slept).toContain(60_000);
    const strict = setup({
      scenario: 'rate-limited',
      client: { retry: { maxRetryAfterMs: 1000 } },
    }).client;
    await strict.ping();
    await expect(strict.ping()).rejects.toBeInstanceOf(DepixRateLimitError);
  });

  it('flaky-network: reads succeed through retries', async () => {
    const { client } = setup({ scenario: 'flaky-network' });
    const { data } = await client.deposit({ amountInCents: 5000 });
    for (let i = 0; i < 10; i++)
      expect((await client.depositStatus(data.id)).data.qrId).toBe(data.id);
  });

  it('deposits-overflow: depositsAll splits windows past the 200-row cap', async () => {
    const { client, clock } = setup({ scenario: 'deposits-overflow' });
    const raw = await client.deposits({
      start: new Date(clock.now() - 3600_000),
      end: new Date(clock.now() + 1),
    });
    expect(raw.data).toHaveLength(200);
    const all = await client.depositsAll({
      start: new Date(clock.now() - 3600_000),
      end: new Date(clock.now() + 1),
    });
    expect(all.items).toHaveLength(260);
    expect(all.truncated).toBe(false);
  });
});

describe('webhook delivery policies (docs conflict, both simulated)', () => {
  it('backoff-24h: retries with the same X-Webhook-Id until the receiver answers 200', async () => {
    let down = true;
    const { client, control, run, deliveries, events } = setup({
      receiverStatus: () => (down ? 503 : 200),
    });
    const { data } = await client.deposit({ amountInCents: 5000 });
    await control(`/deposits/${data.id}/pay`, {});
    await run(20_000);
    const first = deliveries[0];
    expect(first?.status).toBe(503);
    down = false;
    await run(120_000, 2000);
    const sameId = deliveries.filter((d) => d.webhookId === first?.webhookId);
    expect(sameId.length).toBeGreaterThan(1);
    expect(sameId.at(-1)?.status).toBe(200);
    expect(events.length).toBe(3);
  });

  it('single-attempt: a failed delivery is never retried', async () => {
    let down = true;
    const { client, run, deliveries, events, control } = setup({
      scenario: 'webhooks-single-attempt',
      receiverStatus: () => (down ? 500 : 200),
    });
    await client.deposit({ amountInCents: 5000 });
    await run(12_000);
    down = false;
    await run(60_000, 5000);
    expect(events).toHaveLength(0);
    expect(new Set(deliveries.map((d) => d.webhookId)).size).toBe(deliveries.length);
    const outbox = (await control('/webhooks')).body.outbox as {
      state: string;
      webhookId: string;
    }[];
    expect(outbox.every((o) => o.state === 'failed')).toBe(true);
    const re = await control(`/webhooks/${outbox[0]?.webhookId}/redeliver`, {});
    expect(re.status).toBe(200);
    expect(events).toHaveLength(1);
    expect((await control('/webhooks/none/redeliver', {})).status).toBe(404);
  });

  it('chaos: duplicates are flagged by X-Webhook-Id, dropped ones never arrive', async () => {
    const { client, run, events, deliveries, control } = setup({
      scenario: 'webhooks-chaos',
      seed: 3,
    });
    for (let i = 0; i < 8; i++) await client.deposit({ amountInCents: 5000 + i });
    await run(120_000, 2000);
    const outbox = (await control('/webhooks')).body.outbox as { state: string; note?: string }[];
    expect(outbox.some((o) => o.state === 'dropped')).toBe(true);
    expect(outbox.some((o) => o.note?.startsWith('duplicate'))).toBe(true);
    expect(deliveries.length).toBeGreaterThan(events.length);
  });
});
