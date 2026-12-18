import { payloadHash } from '../src/hash.js';
import type { EntityKind, Observation, ObservationSource } from '../src/types.js';

export const T0 = Date.UTC(2026, 0, 10, 12);
export const MIN = 60_000;
export const HOUR = 60 * MIN;

/** Builds a sequence of observations for one entity with auto-increment seq. */
export function timeline(entity: EntityKind = 'deposit', entityId = 'simqr-FAKE-0001') {
  let seq = 0;
  const list: Observation[] = [];
  const push = (
    source: ObservationSource,
    atMin: number,
    extra: { status?: string; webhookId?: string; payload?: Record<string, unknown> } = {},
  ) => {
    const payload = {
      ...(extra.status !== undefined ? { status: extra.status } : {}),
      ...extra.payload,
    };
    const o: Observation = {
      seq: ++seq,
      entity,
      entityId,
      source,
      observedAt: T0 + atMin * MIN,
      payload,
      payloadHash: payloadHash({ ...payload, _id: extra.webhookId ?? seq }),
      ...(extra.status !== undefined ? { rawStatus: extra.status } : {}),
      ...(extra.webhookId !== undefined ? { webhookId: extra.webhookId } : {}),
    };
    list.push(o);
    return api;
  };
  const api = {
    list,
    created: (at: number, payload: Record<string, unknown> = {}) =>
      push('create_response', at, { payload }),
    poll: (at: number, status: string, payload: Record<string, unknown> = {}) =>
      push('poll_status', at, { status, payload }),
    listed: (at: number, status: string) => push('poll_list', at, { status }),
    hook: (at: number, status: string, webhookId: string, payload: Record<string, unknown> = {}) =>
      push('webhook', at, { status, webhookId, payload }),
    /** Webhook with an explicit payload hash, to simulate identical content. */
    hookSame: (at: number, status: string, webhookId: string) => {
      push('webhook', at, { status, webhookId });
      const last = list[list.length - 1] as Observation;
      list[list.length - 1] = { ...last, payloadHash: payloadHash({ status }) };
      return api;
    },
    med: (at: number, webhookId: string, payload: Record<string, unknown> = {}) =>
      push('med_webhook', at, { webhookId, payload }),
    attempt: (at: number, outcome: string) => push('attempt', at, { payload: { outcome } }),
    notFound: (at: number) => push('poll_not_found', at, { payload: { notFound: true } }),
    absent: (at: number) => push('poll_list', at, { payload: { absent: true, start: 0, end: 1 } }),
    manual: (at: number, payload: Record<string, unknown>) => push('manual', at, { payload }),
  };
  return api;
}

export const codes = (p: { divergences: { code: string; resolved?: unknown }[] } | null) =>
  (p?.divergences ?? []).filter((d) => !d.resolved).map((d) => d.code);
