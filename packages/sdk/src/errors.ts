import type { OperationAttempt } from './attempts.js';

/**
 * What the caller can conclude about a failed call.
 * - `not_created`: the API guarantees nothing was created; resending is safe.
 * - `indeterminate`: the operation may exist; check before resending.
 * - `final`: do not retry, the answer will not change.
 * - `retryable`: safe to retry (read-only call or documented as safe).
 */
export type ErrorOutcome = 'not_created' | 'indeterminate' | 'final' | 'retryable';

export type DepixErrorKind =
  | 'validation'
  | 'business_rejection'
  | 'not_found'
  | 'compliance_blocked'
  | 'unauthorized'
  | 'forbidden'
  | 'session_revoked'
  | 'auth'
  | 'rate_limited'
  | 'unavailable'
  | 'server'
  | 'network'
  | 'timeout'
  | 'edge_rejection'
  | 'response_shape'
  | 'indeterminate_operation'
  | 'local_validation'
  | 'config'
  | 'production_guard';

export interface DepixErrorInit {
  outcome: ErrorOutcome;
  httpStatus?: number | undefined;
  requestId?: string | undefined;
  nonce?: string | undefined;
  messageCode?: string | undefined;
  denialCode?: string | undefined;
  denialMessage?: string | undefined;
  retryAfterMs?: number | undefined;
  cause?: unknown;
}

/**
 * Base class of every error thrown by the SDK. Switch on `kind`; use `outcome`
 * to decide whether a retry is safe. Never branch on `message`: the API's
 * texts change (https://docs.eulen.app/%EF%B8%8F-errors-the-response-envelope-2298357m0).
 */
export class DepixError extends Error {
  readonly kind: DepixErrorKind;
  readonly outcome: ErrorOutcome;
  readonly httpStatus: number | undefined;
  readonly requestId: string | undefined;
  readonly nonce: string | undefined;
  readonly messageCode: string | undefined;
  readonly denialCode: string | undefined;
  readonly denialMessage: string | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(kind: DepixErrorKind, message: string, init: DepixErrorInit) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.kind = kind;
    this.outcome = init.outcome;
    this.httpStatus = init.httpStatus;
    this.requestId = init.requestId;
    this.nonce = init.nonce;
    this.messageCode = init.messageCode;
    this.denialCode = init.denialCode;
    this.denialMessage = init.denialMessage;
    this.retryAfterMs = init.retryAfterMs;
  }
}

/** 400 or 413: the request is malformed. Fix it. */
export class DepixValidationError extends DepixError {}
/** 520: business rejection. Final; do not retry. */
export class DepixBusinessRejectionError extends DepixError {}
/** 520 with `DEPOSIT_NOT_FOUND`, `WITHDRAW_NOT_FOUND` or `END_USER_NOT_FOUND`. */
export class DepixNotFoundError extends DepixBusinessRejectionError {}
/**
 * 422 `COMPLIANCE_BLOCKED`. Definitive: never retry. Quote `supportReference`
 * to support.
 */
export class DepixComplianceBlockedError extends DepixError {
  /** Support reference number extracted from `errorMessage`, when present. */
  readonly supportReference: string | undefined;
  constructor(message: string, init: DepixErrorInit & { supportReference?: string | undefined }) {
    super('compliance_blocked', message, init);
    this.supportReference = init.supportReference;
  }
}
/** 401: token missing, invalid, expired or revoked. */
export class DepixUnauthorizedError extends DepixError {}
/** 403: the token lacks the scope, or the partner is not permitted. */
export class DepixForbiddenError extends DepixError {}
/** `invalid_grant` on refresh: the session was revoked (possibly a refresh-token replay). */
export class DepixSessionRevokedError extends DepixError {}
/** Other auth endpoint failures (`invalid_client`, `too_many_clients`, ...). */
export class DepixAuthError extends DepixError {
  readonly authError: string | undefined;
  constructor(message: string, init: DepixErrorInit & { authError?: string | undefined }) {
    super('auth', message, init);
    this.authError = init.authError;
  }
}
/** 429. Wait `retryAfterMs` and retry. */
export class DepixRateLimitError extends DepixError {}
/** 503 with `Retry-After`: maintenance freeze, nothing was created. */
export class DepixUnavailableError extends DepixError {}
/** 500, 502, or 503 without `Retry-After`. */
export class DepixServerError extends DepixError {}
/** The connection failed before a response arrived. */
export class DepixNetworkError extends DepixError {}
/** The client-side timeout fired. */
export class DepixTimeoutError extends DepixError {}
/** A non-JSON response: the CDN rejected the request before the API saw it. */
export class DepixEdgeRejectionError extends DepixError {}
/** A 2xx response that does not match the documented schema. */
export class DepixResponseShapeError extends DepixError {}
/**
 * A `POST /deposit` or `POST /withdraw` ended without a definitive answer. The
 * operation may exist. The SDK never resends it on its own. See
 * `recoverDeposit()` for deposits; withdrawals cannot be listed, so wait for
 * the withdrawal timeout before creating a new one.
 */
export class DepixIndeterminateOperationError extends DepixError {
  readonly attempt: OperationAttempt;
  constructor(message: string, init: DepixErrorInit & { attempt: OperationAttempt }) {
    super('indeterminate_operation', message, init);
    this.attempt = init.attempt;
  }
}
/** The SDK refused the request locally, before any network call. */
export class DepixLocalValidationError extends DepixError {
  readonly issues: readonly { path: string; message: string }[];
  constructor(message: string, issues: readonly { path: string; message: string }[]) {
    const detail = issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
    super('local_validation', detail ? `${message}: ${detail}` : message, { outcome: 'final' });
    this.issues = issues;
  }
}
/** Invalid client configuration. */
export class DepixConfigError extends DepixError {
  constructor(message: string) {
    super('config', message, { outcome: 'final' });
  }
}
/** The configured base URL points at the production API and `allowProduction` is not set. */
export class DepixProductionGuardError extends DepixError {
  constructor(message: string) {
    super('production_guard', message, { outcome: 'final' });
  }
}
