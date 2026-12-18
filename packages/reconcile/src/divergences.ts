import { cite, type SourceMeta } from '@depix-kit/sdk';
import type { Divergence, DivergenceCode, Severity } from './types.js';

export interface DivergenceInfo {
  severity: Severity;
  title: string;
  /** What an operator should do. */
  action: string;
  meta: SourceMeta;
}

/** Taxonomy of everything the reconciler can flag, with the docs each rule rests on. */
export const DIVERGENCES: Record<DivergenceCode, DivergenceInfo> = {
  DUPLICATE_WEBHOOK: {
    severity: 'info',
    title: 'Webhook delivered more than once',
    action: 'Nothing. Repeats carry the same X-Webhook-Id and were ignored.',
    meta: cite(['WH']),
  },
  DUPLICATE_PAYLOAD: {
    severity: 'warn',
    title: 'Same webhook content under a different id',
    action: 'Make sure the event was not applied twice on your side.',
    meta: cite(['WH'], { assumption: 'The docs only promise a stable id for retries.' }),
  },
  WEBHOOK_NOT_CONFIRMED: {
    severity: 'warn',
    title: 'Webhook not confirmed by a status query',
    action: 'Query the status endpoint before acting on the webhook.',
    meta: cite(['WH', 'BP']),
  },
  STATUS_MISMATCH: {
    severity: 'error',
    title: 'Webhook and status query disagree',
    action: 'Trust the status query and review what the webhook triggered.',
    meta: cite(['WH', 'DST', 'WST']),
  },
  MISSING_WEBHOOK: {
    severity: 'warn',
    title: 'Status changed without a webhook',
    action: 'Check the webhook registration and your endpoint logs.',
    meta: cite(['WH', 'ST'], {
      assumption:
        'Which statuses always send a webhook is not fully documented; the expected set is configurable.',
    }),
  },
  NOT_IN_LIST: {
    severity: 'error',
    title: 'Deposit missing from GET /deposits',
    action: 'Query the deposit by id and contact support if it is gone.',
    meta: cite(['DEPS'], {
      assumption: 'The date range of GET /deposits is assumed to filter on creation time.',
    }),
  },
  UNEXPECTED_TRANSITION: {
    severity: 'warn',
    title: 'Status moved in an unexpected direction',
    action: 'Review the timeline and ask support if it looks wrong.',
    meta: cite(['ST']),
  },
  OUT_OF_ORDER: {
    severity: 'warn',
    title: 'Webhook older than the confirmed status',
    action: 'Nothing. It was not applied because a status query already showed a later state.',
    meta: cite(['WH'], {
      conflict: 'The docs disagree on whether webhooks arrive in order.',
    }),
  },
  POST_TERMINAL_CHANGE: {
    severity: 'warn',
    title: 'Change after a final-looking state',
    action: 'A deposit was refunded (MED) or a withdrawal was returned. Adjust the balance.',
    meta: cite(['ST', 'WHM']),
  },
  UNKNOWN_STATUS: {
    severity: 'review',
    title: 'Status needs manual review',
    action: 'Query again later; if it persists, contact support with the id.',
    meta: cite(['ST']),
  },
  AMOUNT_MISMATCH: {
    severity: 'warn',
    title: 'Amounts do not match',
    action: 'Check the amount; a MED principal is not always the disputed amount.',
    meta: cite(['WHM', 'WD']),
  },
  ORPHAN_MED: {
    severity: 'error',
    title: 'MED for a deposit we do not know',
    action: 'Look the deposit up by qrId; it may predate your records.',
    meta: cite(['WHM']),
  },
  STALE_PENDING: {
    severity: 'warn',
    title: 'Still pending after expiration',
    action: 'Query the deposit; the expired status may not have been seen yet.',
    meta: cite(['ST', 'DST']),
  },
  INDETERMINATE_CREATE: {
    severity: 'error',
    title: 'POST without a known outcome',
    action: 'Run recovery before creating another one: there is no idempotency key.',
    meta: cite(['RETRY', 'TS']),
  },
  REMOTE_NOT_FOUND: {
    severity: 'error',
    title: 'The API does not know this id',
    action: 'Check the id and contact support with it.',
    meta: cite(['ERR', 'WST']),
  },
  LIST_TRUNCATED: {
    severity: 'error',
    title: 'Deposit list still capped at 200 rows',
    action: 'Some deposits could not be listed; query them by id.',
    meta: cite(['DEPS']),
  },
  WEBHOOK_AUTH_FAILED: {
    severity: 'warn',
    title: 'Webhook rejected by authentication',
    action: 'Check the shared secret; the body was discarded unread.',
    meta: cite(['WH']),
  },
};

export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, review: 2, error: 3 };

export function divergence(
  code: DivergenceCode,
  init: Omit<Divergence, 'code' | 'severity' | 'message'> & {
    message?: string;
    /** Overrides the default severity of the code. */
    severity?: Severity;
  },
): Divergence {
  const info = DIVERGENCES[code];
  return {
    ...init,
    code,
    severity: init.severity ?? info.severity,
    message: init.message ?? info.title,
  };
}

/** Highest severity among unresolved divergences, or `null`. */
export function worstSeverity(list: readonly Divergence[]): Severity | null {
  let worst: Severity | null = null;
  for (const d of list) {
    if (d.resolved) continue;
    if (worst === null || SEVERITY_RANK[d.severity] > SEVERITY_RANK[worst]) worst = d.severity;
  }
  return worst;
}
