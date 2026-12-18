import {
  DepixAuthError,
  DepixBusinessRejectionError,
  DepixComplianceBlockedError,
  DepixEdgeRejectionError,
  type DepixError,
  type DepixErrorInit,
  DepixForbiddenError,
  DepixNotFoundError,
  DepixRateLimitError,
  DepixServerError,
  DepixSessionRevokedError,
  DepixUnauthorizedError,
  DepixUnavailableError,
  DepixValidationError,
  type ErrorOutcome,
} from './errors.js';
import type { MethodClass } from './retry.js';
import { AuthErrorSchema, ErrorEnvelopeSchema, FlatErrorSchema } from './schemas/errors.js';

const NOT_FOUND_CODES = new Set(['DEPOSIT_NOT_FOUND', 'WITHDRAW_NOT_FOUND', 'END_USER_NOT_FOUND']);

export interface ErrorContext {
  status: number;
  text: string;
  contentType: string | null;
  method: MethodClass;
  requestId?: string | undefined;
  nonce?: string | undefined;
  retryAfterMs?: number | undefined;
}

/**
 * Extracts the support reference from a compliance-block message.
 * @assumption The docs say the message "contains a support reference number"
 * but do not give its format; this looks for a token with a digit after
 * "reference", "ref", "protocolo" or "#".
 */
export function extractSupportReference(message: string | undefined): string | undefined {
  if (!message) return undefined;
  const m =
    /(?:reference|ref\.?|protocolo|#)\s*(?:number|n[ºo°.]?)?\s*[:#]?\s*([A-Za-z0-9-]{4,})/i.exec(
      message,
    );
  return m?.[1] && /\d/.test(m[1]) ? m[1] : undefined;
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Turns a non-2xx response into a typed error. Handles the three body shapes
 * the API uses: the standard envelope, the flat body of 401/403/429, and the
 * `{error, errorMessage}` body of the auth endpoints.
 * @see https://docs.eulen.app/%EF%B8%8F-errors-the-response-envelope-2298357m0
 */
export function parseErrorResponse(ctx: ErrorContext): DepixError {
  const json = tryJson(ctx.text);
  const base = {
    httpStatus: ctx.status,
    requestId: ctx.requestId,
    nonce: ctx.nonce,
    retryAfterMs: ctx.retryAfterMs,
  };
  const isWrite = ctx.method === 'write';

  if (json === undefined || typeof json !== 'object' || json === null) {
    return new DepixEdgeRejectionError(
      'edge_rejection',
      `Non-JSON response (HTTP ${ctx.status}): the request was likely rejected by the CDN before reaching the API. Retrying it unchanged gives the same result.`,
      {
        ...base,
        // A non-JSON 5xx from the edge may hide an origin timeout.
        outcome: ctx.status >= 500 ? (isWrite ? 'indeterminate' : 'retryable') : 'final',
      },
    );
  }

  if (ctx.method === 'auth') {
    const a = AuthErrorSchema.safeParse(json);
    const code = a.success ? a.data.error : undefined;
    const message =
      (a.success ? a.data.errorMessage : undefined) ?? `Auth request failed (HTTP ${ctx.status})`;
    if (code === 'invalid_grant') {
      return new DepixSessionRevokedError('session_revoked', message, {
        ...base,
        outcome: 'final',
      });
    }
    const outcome: ErrorOutcome = ctx.status === 429 || ctx.status === 503 ? 'retryable' : 'final';
    return new DepixAuthError(message, { ...base, outcome, authError: code });
  }

  const env = ErrorEnvelopeSchema.safeParse(json);
  const flat = FlatErrorSchema.safeParse(json);
  const obj = env.success ? env.data.response : undefined;
  const message =
    obj?.errorMessage ??
    (flat.success ? flat.data.errorMessage : undefined) ??
    `HTTP ${ctx.status}`;
  const init: DepixErrorInit = {
    ...base,
    outcome: 'final',
    messageCode: obj?.messageCode,
    denialCode: obj?.denialCode,
    denialMessage: obj?.denialMessage,
  };

  switch (ctx.status) {
    case 400:
    case 404:
    case 413:
    case 415:
      return new DepixValidationError('validation', message, init);
    case 401:
      return new DepixUnauthorizedError('unauthorized', message, { ...init, outcome: 'retryable' });
    case 403:
      return new DepixForbiddenError('forbidden', message, init);
    case 422:
      return new DepixComplianceBlockedError(message, {
        ...init,
        supportReference: extractSupportReference(message),
      });
    case 429:
      return new DepixRateLimitError('rate_limited', message, { ...init, outcome: 'retryable' });
    case 520:
      return obj?.messageCode && NOT_FOUND_CODES.has(obj.messageCode)
        ? new DepixNotFoundError('not_found', message, init)
        : new DepixBusinessRejectionError('business_rejection', message, init);
    case 503:
      if (ctx.retryAfterMs !== undefined) {
        return new DepixUnavailableError('unavailable', message, {
          ...init,
          outcome: 'not_created',
        });
      }
      return new DepixServerError('server', message, {
        ...init,
        outcome: isWrite ? 'indeterminate' : 'retryable',
      });
    default:
      if (ctx.status >= 500) {
        return new DepixServerError('server', message, {
          ...init,
          outcome: isWrite ? 'indeterminate' : 'retryable',
        });
      }
      return new DepixValidationError('validation', message, init);
  }
}
