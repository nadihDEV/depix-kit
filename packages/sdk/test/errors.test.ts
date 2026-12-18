import { describe, expect, it } from 'vitest';
import {
  actionFor,
  backoffDelay,
  DEFAULT_RETRY,
  DepixAuthError,
  DepixBusinessRejectionError,
  DepixComplianceBlockedError,
  DepixEdgeRejectionError,
  DepixForbiddenError,
  DepixNotFoundError,
  DepixRateLimitError,
  DepixServerError,
  DepixSessionRevokedError,
  DepixUnauthorizedError,
  DepixUnavailableError,
  DepixValidationError,
  extractSupportReference,
  parseErrorResponse,
  parseRetryAfter,
  RETRY_RULES,
  ruleForStatus,
} from '../src/index.js';

const env = (response: Record<string, unknown>) => JSON.stringify({ response, async: false });

describe('parseErrorResponse (three envelope shapes)', () => {
  it('maps 422 COMPLIANCE_BLOCKED to a final compliance error with the support reference', () => {
    const e = parseErrorResponse({
      status: 422,
      text: env({
        errorMessage:
          'After a compliance review, we are unable to process deposits for this payer at this time. Reference: AB12CD34.',
        denialCode: 'COMPLIANCE_BLOCKED',
        statusCode: 422,
      }),
      contentType: 'application/json',
      method: 'write',
    });
    expect(e).toBeInstanceOf(DepixComplianceBlockedError);
    expect(e).toMatchObject({
      kind: 'compliance_blocked',
      outcome: 'final',
      denialCode: 'COMPLIANCE_BLOCKED',
    });
    expect((e as DepixComplianceBlockedError).supportReference).toBe('AB12CD34');
  });

  it('reads the flat body of 401/403/429', () => {
    const e401 = parseErrorResponse({
      status: 401,
      text: '{"errorMessage":"invalid token"}',
      contentType: null,
      method: 'read',
    });
    expect(e401).toBeInstanceOf(DepixUnauthorizedError);
    expect(e401.message).toBe('invalid token');
    const e403 = parseErrorResponse({
      status: 403,
      text: '{"errorMessage":"token missing required scope"}',
      contentType: null,
      method: 'read',
    });
    expect(e403).toBeInstanceOf(DepixForbiddenError);
    const e429 = parseErrorResponse({
      status: 429,
      text: '{"errorMessage":"rate limit exceeded, slow down"}',
      contentType: null,
      method: 'read',
      retryAfterMs: 4000,
    });
    expect(e429).toBeInstanceOf(DepixRateLimitError);
    expect(e429.retryAfterMs).toBe(4000);
  });

  it('reads the auth endpoint shape and flags invalid_grant as a revoked session', () => {
    const revoked = parseErrorResponse({
      status: 401,
      text: '{"error":"invalid_grant","errorMessage":"replayed"}',
      contentType: null,
      method: 'auth',
    });
    expect(revoked).toBeInstanceOf(DepixSessionRevokedError);
    const client = parseErrorResponse({
      status: 401,
      text: '{"error":"invalid_client"}',
      contentType: null,
      method: 'auth',
    });
    expect(client).toBeInstanceOf(DepixAuthError);
    expect((client as DepixAuthError).authError).toBe('invalid_client');
    const limited = parseErrorResponse({
      status: 429,
      text: '{"error":"rate_limited"}',
      contentType: null,
      method: 'auth',
    });
    expect(limited.outcome).toBe('retryable');
    const garbled = parseErrorResponse({
      status: 500,
      text: '{"weird":true}',
      contentType: null,
      method: 'auth',
    });
    expect(garbled.message).toMatch(/HTTP 500/);
  });

  it('520 is a final business rejection; *_NOT_FOUND is a not-found', () => {
    const nf = parseErrorResponse({
      status: 520,
      text: env({ errorMessage: 'x', messageCode: 'DEPOSIT_NOT_FOUND' }),
      contentType: null,
      method: 'read',
    });
    expect(nf).toBeInstanceOf(DepixNotFoundError);
    const br = parseErrorResponse({
      status: 520,
      text: env({ errorMessage: 'Invalid tax-number: 123.', messageCode: 'INVALID_PARAMETER' }),
      contentType: null,
      method: 'write',
    });
    expect(br).toBeInstanceOf(DepixBusinessRejectionError);
    expect(br).toMatchObject({ outcome: 'final', messageCode: 'INVALID_PARAMETER' });
  });

  it('503 with Retry-After means nothing was created; without it a write is indeterminate', () => {
    const maint = parseErrorResponse({
      status: 503,
      text: env({ errorMessage: 'frozen' }),
      contentType: null,
      method: 'write',
      retryAfterMs: 300000,
    });
    expect(maint).toBeInstanceOf(DepixUnavailableError);
    expect(maint.outcome).toBe('not_created');
    const timeout = parseErrorResponse({
      status: 503,
      text: env({ errorMessage: 'Service temporarily unavailable' }),
      contentType: null,
      method: 'write',
    });
    expect(timeout).toBeInstanceOf(DepixServerError);
    expect(timeout.outcome).toBe('indeterminate');
    const readTimeout = parseErrorResponse({
      status: 503,
      text: env({}),
      contentType: null,
      method: 'read',
    });
    expect(readTimeout.outcome).toBe('retryable');
    expect(readTimeout.message).toBe('HTTP 503');
  });

  it('other 5xx follow the method; 4xx become validation errors', () => {
    expect(
      parseErrorResponse({ status: 502, text: env({}), contentType: null, method: 'write' })
        .outcome,
    ).toBe('indeterminate');
    expect(
      parseErrorResponse({ status: 500, text: env({}), contentType: null, method: 'read' }).outcome,
    ).toBe('retryable');
    for (const status of [400, 404, 413, 415, 418]) {
      expect(
        parseErrorResponse({ status, text: env({}), contentType: null, method: 'read' }),
      ).toBeInstanceOf(DepixValidationError);
    }
  });

  it('non-JSON bodies are edge rejections; a 5xx one keeps the write indeterminate', () => {
    const e = parseErrorResponse({
      status: 403,
      text: '<html>blocked</html>',
      contentType: 'text/html',
      method: 'write',
    });
    expect(e).toBeInstanceOf(DepixEdgeRejectionError);
    expect(e.outcome).toBe('final');
    expect(
      parseErrorResponse({
        status: 504,
        text: '<html/>',
        contentType: 'text/html',
        method: 'write',
      }).outcome,
    ).toBe('indeterminate');
    expect(
      parseErrorResponse({ status: 502, text: 'null', contentType: null, method: 'read' }).outcome,
    ).toBe('retryable');
  });
});

describe('support reference extraction', () => {
  it.each([
    ['... Reference: XK-99812', 'XK-99812'],
    ['protocolo nº 123456', '123456'],
    ['ref #ABCD1', 'ABCD1'],
    ['no reference here at all', undefined],
    [undefined, undefined],
  ])('%s', (msg, ref) => {
    expect(extractSupportReference(msg)).toBe(ref);
  });
});

describe('retry table', () => {
  it('every rule cites at least one source', () => {
    for (const rule of Object.values(RETRY_RULES)) {
      expect(rule.sources.length).toBeGreaterThan(0);
      for (const s of rule.sources) expect(s).toMatch(/^https:\/\/docs\.[removido]\.app\//);
    }
  });

  it.each([
    [401, false, 'unauthorized'],
    [429, true, 'rate_limited'],
    [503, true, 'maintenance'],
    [503, false, 'server_error'],
    [500, false, 'server_error'],
    [502, false, 'server_error'],
    [504, false, 'server_error'],
    [422, false, 'final'],
    [520, false, 'final'],
  ] as const)('HTTP %i (Retry-After: %s) → %s', (status, ra, rule) => {
    expect(ruleForStatus(status, ra)).toBe(rule);
  });

  it('never blindly repeats a write', () => {
    expect(actionFor('server_error', 'write')).toBe('indeterminate');
    expect(actionFor('network', 'write')).toBe('indeterminate');
    expect(actionFor('server_error', 'read')).toBe('backoff');
    expect(actionFor('maintenance', 'write')).toBe('retry_after');
  });

  it('backoff is capped full jitter', () => {
    const opts = { ...DEFAULT_RETRY, random: () => 0.999 };
    expect(backoffDelay(1, opts)).toBe(499);
    expect(backoffDelay(20, opts)).toBe(29970);
  });

  it('parses Retry-After in seconds or as a date', () => {
    expect(parseRetryAfter('300', 0)).toBe(300000);
    expect(parseRetryAfter(null, 0)).toBeUndefined();
    expect(parseRetryAfter('', 0)).toBeUndefined();
    expect(parseRetryAfter('garbage', 0)).toBeUndefined();
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', now)).toBe(10000);
    expect(parseRetryAfter('Wed, 31 Dec 2025 23:00:00 GMT', now)).toBe(0);
  });
});
