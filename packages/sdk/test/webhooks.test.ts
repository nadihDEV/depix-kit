import { describe, expect, it, vi } from 'vitest';
import {
  createWebhookHandler,
  MemoryDedupeStore,
  timingSafeEqualString,
  verifyWebhook,
} from '../src/index.js';
import { DEPOSIT_STATUS, WITHDRAW_STATUS } from './helpers.js';

const SECRET = 'whsec-FICTICIO-0123456789abcdef';
const deposit = { webhookType: 'deposit', ...DEPOSIT_STATUS, status: 'approved', delayUntil: null };
const med = {
  webhookType: 'med',
  qrId: 'sim-qr-0001',
  bankTxId: 'SIMFAKE-1',
  creationDateReport: '2026-01-03T10:00:00-03:00',
  euid: 'EU0FICTICIO',
  name: 'FICTÍCIO Maria Exemplo',
  partnerId: 'partner-sim',
  principalValueInCents: 15000,
  taxNumber: '11111111111',
};
const withdraw = {
  webhookType: 'withdraw',
  ...WITHDRAW_STATUS,
  refund: {
    reason: 'invalid_pix_key',
    txId: 'tx',
    feeInCents: 100,
    netAmountInCents: 9900,
    initiatedBy: 'automatic',
  },
};

const headers = (auth: string | undefined, id?: string) => ({
  ...(auth === undefined ? {} : { Authorization: auth }),
  ...(id ? { 'X-Webhook-Id': id } : {}),
});

describe('verifyWebhook', () => {
  it('accepts the verbatim secret after "Basic " (not base64 user:pass)', async () => {
    for (const body of [deposit, med, withdraw]) {
      const r = await verifyWebhook({
        headers: headers(`Basic ${SECRET}`, 'wh-1'),
        rawBody: JSON.stringify(body),
        secrets: [SECRET],
      });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.event.webhookType).toBe(body.webhookType);
    }
  });

  it('supports secret rotation', async () => {
    const r = await verifyWebhook({
      headers: new Headers({ authorization: 'Basic new-secret-FICTICIO-xx' }),
      rawBody: JSON.stringify(med),
      secrets: [SECRET, 'new-secret-FICTICIO-xx'],
    });
    expect(r.ok).toBe(true);
  });

  it.each([
    [undefined, 'missing_auth'],
    ['Bearer abc', 'bad_scheme'],
    ['Basic ', 'bad_scheme'],
    ['Basic wrong-secret', 'bad_secret'],
  ])('refuses Authorization %s', async (auth, reason) => {
    const r = await verifyWebhook({ headers: headers(auth), rawBody: '{}', secrets: [SECRET] });
    expect(r).toEqual({ ok: false, reason });
  });

  it('refuses invalid JSON, unknown types, wrong type and bad schema', async () => {
    const h = headers(`Basic ${SECRET}`);
    expect(await verifyWebhook({ headers: h, rawBody: 'nope', secrets: [SECRET] })).toMatchObject({
      reason: 'invalid_json',
    });
    expect(await verifyWebhook({ headers: h, rawBody: 'null', secrets: [SECRET] })).toMatchObject({
      reason: 'schema_mismatch',
    });
    expect(
      await verifyWebhook({ headers: h, rawBody: '{"webhookType":"other"}', secrets: [SECRET] }),
    ).toMatchObject({ reason: 'schema_mismatch' });
    expect(
      await verifyWebhook({
        type: 'withdraw',
        headers: h,
        rawBody: JSON.stringify(deposit),
        secrets: [SECRET],
      }),
    ).toMatchObject({ reason: 'type_mismatch' });
    const bad = await verifyWebhook({
      headers: h,
      rawBody: JSON.stringify({ ...med, principalValueInCents: 'x' }),
      secrets: [SECRET],
    });
    expect(bad).toMatchObject({ ok: false, reason: 'schema_mismatch' });
  });

  it('keeps unknown statuses and extra fields (open enums, append-only API)', async () => {
    const r = await verifyWebhook({
      headers: headers(`Basic ${SECRET}`),
      rawBody: JSON.stringify({ ...deposit, status: 'brand_new_status', newField: 1 }),
      secrets: [SECRET],
    });
    expect(r.ok && r.event.webhookType === 'deposit' && r.event.status).toBe('brand_new_status');
  });

  it('flags duplicates by X-Webhook-Id', async () => {
    const dedupe = new MemoryDedupeStore();
    const input = {
      headers: headers(`Basic ${SECRET}`, 'wh-42'),
      rawBody: JSON.stringify(deposit),
      secrets: [SECRET],
      dedupe,
    };
    expect(await verifyWebhook(input)).toMatchObject({
      ok: true,
      duplicate: false,
      webhookId: 'wh-42',
    });
    expect(await verifyWebhook(input)).toMatchObject({ ok: true, duplicate: true });
  });

  it('constant-time comparison works for different lengths', async () => {
    expect(await timingSafeEqualString('a', 'a')).toBe(true);
    expect(await timingSafeEqualString('a', 'ab')).toBe(false);
  });
});

describe('MemoryDedupeStore', () => {
  it('expires entries after the TTL and caps its size', async () => {
    let now = 0;
    const store = new MemoryDedupeStore({ ttlMs: 10, maxEntries: 2, now: () => now });
    expect(await store.seen('a')).toBe(false);
    expect(await store.seen('a')).toBe(true);
    now = 11;
    expect(await store.seen('a')).toBe(false);
    await store.seen('b');
    await store.seen('c');
    expect(await store.seen('a')).toBe(false); // evicted
  });
});

describe('createWebhookHandler', () => {
  const req = (body: unknown, auth = `Basic ${SECRET}`, id = 'wh-1') =>
    new Request('http://127.0.0.1/api/webhooks/deposit', {
      method: 'POST',
      headers: { authorization: auth, 'x-webhook-id': id },
      body: JSON.stringify(body),
    });

  it('answers 200 (never 202/204), calls onEvent once per webhook id', async () => {
    const onEvent = vi.fn();
    const handler = createWebhookHandler({
      secrets: [SECRET],
      dedupe: new MemoryDedupeStore(),
      onEvent,
    });
    const r1 = await handler(req(deposit));
    const r2 = await handler(req(deposit));
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(await r2.json()).toEqual({ ok: true, duplicate: true });
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('answers 401 on bad auth and 400 on bad payloads', async () => {
    const onRejected = vi.fn();
    const handler = createWebhookHandler({ secrets: [SECRET], onEvent: vi.fn(), onRejected });
    expect((await handler(req(deposit, 'Basic nope'))).status).toBe(401);
    expect((await handler(req({ webhookType: 'deposit' }))).status).toBe(400);
    expect(onRejected).toHaveBeenCalledWith('bad_secret', undefined);
  });
});
