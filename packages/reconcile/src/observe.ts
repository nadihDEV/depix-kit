import {
  DepixNotFoundError,
  type DepositCreated,
  type DepositListItem,
  type DepositStatusObj,
  type OperationAttempt,
  redact as sdkRedact,
  type WebhookEvent,
  type WithdrawCreated,
  type WithdrawStatusObj,
} from '@depix-kit/sdk';
import { payloadHash } from './hash.js';
import type { DivergenceCode, EntityKind, NewObservation, ObservationSource } from './types.js';

export type Redactor = (payload: Record<string, unknown>) => Record<string, unknown>;

export interface ObserveOptions {
  /** Receive time in ms. */
  at: number;
  /** Applied to the stored payload. Defaults to the SDK redaction (masks PII and secrets). */
  redact?: Redactor;
}

const defaultRedact: Redactor = (p) => sdkRedact(p) as Record<string, unknown>;

function build(
  entity: EntityKind,
  entityId: string,
  source: ObservationSource,
  raw: Record<string, unknown>,
  options: ObserveOptions,
  extra: { rawStatus?: string | undefined; webhookId?: string | undefined } = {},
): NewObservation {
  return {
    entity,
    entityId,
    source,
    observedAt: options.at,
    ...(extra.rawStatus !== undefined ? { rawStatus: extra.rawStatus } : {}),
    ...(extra.webhookId !== undefined ? { webhookId: extra.webhookId } : {}),
    payload: (options.redact ?? defaultRedact)(raw),
    payloadHash: payloadHash(raw),
  };
}

const plain = (v: object) => v as Record<string, unknown>;

export function fromDepositCreated(created: DepositCreated, o: ObserveOptions): NewObservation {
  return build('deposit', created.id, 'create_response', plain(created), o);
}

export function fromWithdrawCreated(created: WithdrawCreated, o: ObserveOptions): NewObservation {
  return build('withdraw', created.withdrawalId, 'create_response', plain(created), o);
}

export function fromDepositStatus(obj: DepositStatusObj, o: ObserveOptions): NewObservation {
  return build('deposit', obj.qrId, 'poll_status', plain(obj), o, { rawStatus: obj.status });
}

export function fromWithdrawStatus(obj: WithdrawStatusObj, o: ObserveOptions): NewObservation {
  return build('withdraw', obj.id, 'poll_status', plain(obj), o, { rawStatus: obj.status });
}

export function fromListItem(item: DepositListItem, o: ObserveOptions): NewObservation {
  return build('deposit', item.qrId, 'poll_list', plain(item), o, { rawStatus: item.status });
}

/** A known deposit that a complete (not truncated) list window did not return. */
export function fromListAbsence(
  qrId: string,
  window: { start: number; end: number },
  o: ObserveOptions,
): NewObservation {
  return build('deposit', qrId, 'poll_list', { absent: true, ...window }, o);
}

/** A status query answered "not found" (HTTP 520). */
export function fromNotFound(entity: EntityKind, id: string, o: ObserveOptions): NewObservation {
  return build(entity, id, 'poll_not_found', { notFound: true }, o);
}

/** An accepted webhook. Pass the `X-Webhook-Id` header. */
export function fromWebhook(
  event: WebhookEvent,
  webhookId: string | undefined,
  o: ObserveOptions,
): NewObservation {
  const raw = plain(event);
  switch (event.webhookType) {
    case 'deposit':
      return build('deposit', event.qrId, 'webhook', raw, o, {
        rawStatus: event.status,
        webhookId,
      });
    case 'withdraw':
      return build('withdraw', event.id, 'webhook', raw, o, { rawStatus: event.status, webhookId });
    case 'med':
      return build('deposit', event.qrId, 'med_webhook', raw, o, { webhookId });
  }
}

const ATTEMPT_PREFIX = 'attempt:';

/** Entity id of an attempt: the API id once known, else a local placeholder. */
export function attemptEntityId(attempt: Pick<OperationAttempt, 'attemptId' | 'remoteId'>): string {
  return attempt.remoteId ?? `${ATTEMPT_PREFIX}${attempt.attemptId}`;
}

/** True for the local placeholder id of an attempt whose API id is unknown. */
export const isAttemptEntityId = (id: string): boolean => id.startsWith(ATTEMPT_PREFIX);

/** The attempt id inside a placeholder entity id. */
export const attemptIdOf = (entityId: string): string => entityId.slice(ATTEMPT_PREFIX.length);

/**
 * Queries one item by id and returns what to record: its status, or a
 * not-found marker. Other errors (rate limits, network) are thrown.
 */
export async function pollOnce(
  client: {
    depositStatus(id: string): Promise<{ data: DepositStatusObj }>;
    withdrawStatus(id: string): Promise<{ data: WithdrawStatusObj }>;
  },
  entity: EntityKind,
  id: string,
  o: ObserveOptions,
): Promise<NewObservation> {
  try {
    return entity === 'deposit'
      ? fromDepositStatus((await client.depositStatus(id)).data, o)
      : fromWithdrawStatus((await client.withdrawStatus(id)).data, o);
  } catch (err) {
    if (err instanceof DepixNotFoundError) return fromNotFound(entity, id, o);
    throw err;
  }
}

/**
 * The SDK write-ahead record of a POST. `match` (raw amounts used by
 * recovery) is left out on purpose.
 */
export function fromAttempt(
  attempt: OperationAttempt,
  o?: Partial<ObserveOptions>,
): NewObservation {
  const raw: Record<string, unknown> = {
    attemptId: attempt.attemptId,
    op: attempt.op,
    outcome: attempt.outcome,
    startedAt: attempt.startedAt,
    request: attempt.request,
    ...(attempt.finishedAt !== undefined ? { finishedAt: attempt.finishedAt } : {}),
    ...(attempt.requestId !== undefined ? { requestId: attempt.requestId } : {}),
    ...(attempt.error !== undefined ? { error: attempt.error } : {}),
  };
  return build(attempt.op, attemptEntityId(attempt), 'attempt', raw, {
    at: o?.at ?? attempt.finishedAt ?? attempt.startedAt,
    ...(o?.redact ? { redact: o.redact } : {}),
  });
}

/** An operator note, optionally resolving divergences raised before it. */
export function manualNote(
  entity: EntityKind,
  id: string,
  note: { text?: string; resolves?: readonly DivergenceCode[] | 'all'; by?: string },
  o: ObserveOptions,
): NewObservation {
  const raw: Record<string, unknown> = {
    ...(note.text !== undefined ? { note: note.text } : {}),
    ...(note.resolves !== undefined ? { resolves: note.resolves } : {}),
    ...(note.by !== undefined ? { by: note.by } : {}),
  };
  return build(entity, id, 'manual', raw, { ...o, redact: (p) => p });
}
