/** The two independent lifecycles of the API. */
export type EntityKind = 'deposit' | 'withdraw';

/**
 * Where an observation came from.
 * - `create_response`: the answer to `POST /deposit` or `POST /withdraw`.
 * - `webhook` / `med_webhook`: a delivery we accepted (auth already checked).
 * - `poll_status`: `GET /deposit-status` or `GET /withdraw-status`.
 * - `poll_list`: one row of `GET /deposits`.
 * - `poll_not_found`: a status query answered "not found" (520).
 * - `attempt`: the SDK write-ahead record of a POST.
 * - `manual`: an operator note or resolution.
 */
export type ObservationSource =
  | 'create_response'
  | 'webhook'
  | 'med_webhook'
  | 'poll_status'
  | 'poll_list'
  | 'poll_not_found'
  | 'attempt'
  | 'manual';

/** One immutable fact. The store only ever appends them. */
export interface Observation {
  /** Monotonic local sequence number assigned by the store. */
  seq: number;
  entity: EntityKind;
  /** `qrId` for deposits, withdrawal `id` for withdrawals, `attempt:<id>` for an unlinked attempt. */
  entityId: string;
  source: ObservationSource;
  /** Local receive time (ms since epoch). The API sends no event timestamp. */
  observedAt: number;
  rawStatus?: string;
  /** `X-Webhook-Id` of a delivery. */
  webhookId?: string;
  /** Redacted payload. */
  payload: Record<string, unknown>;
  /** Hash of the canonical, unredacted payload (minus `webhookType`). */
  payloadHash: string;
}

export type NewObservation = Omit<Observation, 'seq'>;

export type Severity = 'info' | 'warn' | 'error' | 'review';

export type DivergenceCode =
  | 'DUPLICATE_WEBHOOK'
  | 'DUPLICATE_PAYLOAD'
  | 'WEBHOOK_NOT_CONFIRMED'
  | 'STATUS_MISMATCH'
  | 'MISSING_WEBHOOK'
  | 'NOT_IN_LIST'
  | 'UNEXPECTED_TRANSITION'
  | 'OUT_OF_ORDER'
  | 'POST_TERMINAL_CHANGE'
  | 'UNKNOWN_STATUS'
  | 'AMOUNT_MISMATCH'
  | 'ORPHAN_MED'
  | 'STALE_PENDING'
  | 'INDETERMINATE_CREATE'
  | 'REMOTE_NOT_FOUND'
  | 'LIST_TRUNCATED'
  | 'WEBHOOK_AUTH_FAILED';

export interface Divergence {
  code: DivergenceCode;
  severity: Severity;
  /** When the divergence became true (ms). */
  at: number;
  entity?: EntityKind;
  entityId?: string;
  /** Plain-English explanation. UIs may translate by `code`. */
  message: string;
  details?: Record<string, unknown>;
  /** Observations that prove it. */
  evidence: number[];
  /** Set when a `manual` observation resolved it. */
  resolved?: { at: number; by: number; note?: string };
}

export type TimelineKind =
  'created' | 'status' | 'webhook' | 'webhook_duplicate' | 'med' | 'attempt' | 'not_found' | 'note';

export interface TimelineEntry {
  at: number;
  seq: number;
  kind: TimelineKind;
  source: ObservationSource;
  status?: string;
  /** True for a webhook status not yet confirmed by a GET. */
  provisional?: boolean;
  webhookId?: string;
  note?: string;
}
