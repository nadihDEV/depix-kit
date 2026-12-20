import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  classifyDepositStatus,
  classifyWithdrawStatus,
  DepositRequestSchema,
  DepositWebhookSchema,
  isLoopbackHost,
  isProductionHost,
  MedWebhookSchema,
  maskTaxNumber,
  normalizeTaxNumber,
  redact,
  redactingLogger,
  resolveBaseUrl,
  SOURCES,
  SplitFeeSchema,
  systemClock,
  WithdrawStatusObjSchema,
} from '../src/index.js';
import * as schemas from '../src/schemas/index.js';

// Production host, base64-encoded so the repository never spells it out.
const PROD_HOST = atob('ZGVwaXguZXVsZW4uYXBw');

describe('open enums', () => {
  it('routes unknown and "unknown" statuses to manual review', () => {
    expect(classifyDepositStatus('approved')).toEqual({
      known: true,
      value: 'approved',
      needsReview: false,
    });
    expect(classifyDepositStatus('unknown').needsReview).toBe(true);
    expect(classifyDepositStatus('teleported')).toEqual({
      known: false,
      raw: 'teleported',
      needsReview: true,
    });
    expect(classifyWithdrawStatus('returned').needsReview).toBe(false);
    expect(classifyWithdrawStatus('x').needsReview).toBe(true);
  });
});

describe('schemas', () => {
  it('every exported schema cites the public docs', () => {
    const exported = Object.entries(schemas).filter(
      ([name, v]) => name.endsWith('Schema') && v instanceof z.ZodType,
    );
    expect(exported.length).toBeGreaterThan(15);
    for (const [name, schema] of exported) {
      const sources = ((schema as z.ZodType).meta() as { sources?: string[] } | undefined)?.sources;
      expect(sources, `${name} has no source`).toBeDefined();
      for (const s of sources ?? []) expect(Object.values(SOURCES)).toContain(s);
    }
  });

  it('validates splitFee formats', () => {
    for (const ok of ['2.5%', '2,5%', '20%', '0.01%'])
      expect(SplitFeeSchema.safeParse(ok).success).toBe(true);
    for (const bad of ['0%', '20.01%', '2.555%', '2', 'abc%'])
      expect(SplitFeeSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a taxNumber sent as a number', () => {
    expect(
      DepositRequestSchema.safeParse({ amountInCents: 1, endUserTaxNumber: 11111111111 }).success,
    ).toBe(false);
    expect(normalizeTaxNumber('111.111.111-11')).toBe('11111111111');
  });

  it('accepts webhook nulls and extra fields', () => {
    expect(
      DepositWebhookSchema.safeParse({
        webhookType: 'deposit',
        qrId: 'q',
        status: 'approved',
        valueInCents: 1,
        payerName: '',
        payerTaxNumber: '',
        payerEUID: '',
        pixKey: '',
        expiration: '',
        delayUntil: null,
        rejectionReasons: ['HIGH_VELOCITY'],
        extra: 1,
      }).success,
    ).toBe(true);
    expect(MedWebhookSchema.safeParse({ webhookType: 'med' }).success).toBe(false);
    expect(
      WithdrawStatusObjSchema.safeParse({
        id: 'w',
        pixKey: 'k',
        status: 'replaced',
        expiration: '',
        depositAddress: '',
        depositAmountInCents: 1,
        payoutAmountInCents: 1,
      }).success,
    ).toBe(true);
  });
});

describe('guard', () => {
  it('recognizes production and loopback hosts', () => {
    expect(isProductionHost(PROD_HOST)).toBe(true);
    expect(isProductionHost(`${PROD_HOST.split('.').slice(1).join('.')}.`)).toBe(true);
    expect(isProductionHost(`not${PROD_HOST.split('.').slice(1).join('.')}`)).toBe(false);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('sim.localhost')).toBe(true);
    expect(isLoopbackHost('example.com')).toBe(false);
    expect(resolveBaseUrl('http://localhost:4010/api///')).toBe('http://localhost:4010/api');
    expect(() => resolveBaseUrl('http://localhost/api#x')).toThrow(/query or fragment/);
  });
});

describe('redaction', () => {
  it('removes secrets and masks personal data', () => {
    const out = redact({
      authorization: 'Bearer abc',
      access_token: 'abc',
      client_secret: 's',
      nested: [
        {
          pixKey: 'pix@x',
          endUserTaxNumber: '11122233344',
          payerName: 'Maria',
          depixAddress: 'lq1qqqqqqqqqqqqqqqqqqqq',
          amountInCents: 100,
        },
      ],
      taxNumber: '11222333000144',
      receiverTaxNumber: 12,
      refundAddress: 'short',
    });
    const text = JSON.stringify(out);
    for (const leak of ['abc', '"s"', 'pix@x', '11122233344', 'Maria', '11222333000144'])
      expect(text).not.toContain(leak);
    expect(text).toContain('"amountInCents":100');
    expect(text).toContain('***.222.333-**');
    expect(text).toContain('**.***.333/0001-**');
    expect(text).toContain('lq1qqq…qqqq');
  });

  it('caps depth and masks odd tax numbers', () => {
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 12; i++) deep = { d: deep };
    expect(JSON.stringify(redact(deep))).toContain('[DEPTH]');
    expect(maskTaxNumber('123')).toBe('[REDACTED]');
  });

  it('wraps a logger', () => {
    const inner = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const log = redactingLogger(inner);
    log.info('x', { client_secret: 'y' });
    log.error('z');
    log.debug('d', {});
    log.warn('w', {});
    expect(inner.info).toHaveBeenCalledWith('x', { client_secret: '[REDACTED]' });
    expect(inner.error).toHaveBeenCalledWith('z', undefined);
  });
});

describe('systemClock', () => {
  it('sleeps and can be aborted', async () => {
    await systemClock.sleep(1);
    const c = new AbortController();
    const p = systemClock.sleep(10_000, c.signal);
    c.abort(new Error('stop'));
    await expect(p).rejects.toThrow('stop');
    const pre = new AbortController();
    pre.abort(new Error('pre'));
    await expect(systemClock.sleep(1, pre.signal)).rejects.toThrow('pre');
    expect(systemClock.now()).toBeGreaterThan(0);
  });
});

describe('host header helpers', () => {
  it('parses names and recognizes local hosts', async () => {
    const { hostHeaderName, isLocalHostHeader, parseHostList } = await import('../src/guard.js');
    expect(hostHeaderName('LocalHost:3000')).toBe('localhost');
    expect(hostHeaderName('[::1]:3000')).toBe('::1');
    expect(hostHeaderName(undefined)).toBe('');
    expect(isLocalHostHeader('127.0.0.1:3000')).toBe(true);
    expect(isLocalHostHeader('app.localhost')).toBe(true);
    expect(isLocalHostHeader('evil.example:3000')).toBe(false);
    expect(isLocalHostHeader('panel.test:3000', ['panel.test'])).toBe(true);
    expect(isLocalHostHeader('')).toBe(false);
    expect(parseHostList(' A.test, ,b.test ')).toEqual(['a.test', 'b.test']);
    expect(parseHostList(undefined)).toEqual([]);
  });
});
