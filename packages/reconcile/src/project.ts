import { cite } from '@depix-kit/sdk';
import { divergence, SEVERITY_RANK } from './divergences.js';
import { canReach, isBehind, isKnownStatus, isPostTerminal } from './graph.js';
import { nextPollAt, type ScheduleInput, type ScheduleOptions } from './schedule.js';
import type {
  Divergence,
  DivergenceCode,
  EntityKind,
  Observation,
  TimelineEntry,
} from './types.js';

export interface ProjectOptions extends ScheduleOptions {
  now: number;
  /** How long a webhook may wait for a confirming GET, and a status change for its webhook. Default 2 min. */
  graceMs?: number;
  /** Statuses expected to send a webhook. Others never raise MISSING_WEBHOOK. */
  expectWebhooks?: Partial<Record<EntityKind, readonly string[]>>;
}

/**
 * Default statuses expected to arrive by webhook. The docs say a deposit
 * webhook is sent "when a deposit reaches a terminal or notable state" and name
 * `approved`, `no_depix_to_send` and `returned` explicitly; the rest is a guess,
 * so the set is configurable.
 */
export const DEFAULT_EXPECT_WEBHOOKS: Record<EntityKind, readonly string[]> = {
  deposit: ['approved', 'no_depix_to_send'],
  withdraw: ['sent', 'returned'],
};
export const EXPECT_WEBHOOKS_SOURCES = cite(['WH', 'ST'], {
  assumption: 'Only approved, no_depix_to_send (deposits) and returned (withdrawals) are named.',
});

export interface Projection extends ScheduleInput {
  /** Effective status: the provisional webhook status if any, else the confirmed one. */
  status: string | null;
  /** Last status seen on a status query or list (the authority). */
  confirmedStatus: string | null;
  confirmedAt?: number | undefined;
  provisional?: { status: string; at: number; webhookId?: string | undefined } | undefined;
  medOpened: boolean;
  /** True when createdAt is the real creation time (from our POST), not when we first saw it. */
  createdKnown: boolean;
  /** Latest full payload seen (status query or webhook), redacted. */
  latest?: Record<string, unknown> | undefined;
  /** Payload of the create response, redacted. */
  created?: Record<string, unknown> | undefined;
  attempt?: { outcome: string; at: number } | undefined;
  history: TimelineEntry[];
  divergences: Divergence[];
  nextPollAt: number | null;
}

interface Pointer {
  status: string;
  at: number;
  seq: number;
  webhookId?: string | undefined;
  entry?: TimelineEntry;
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const time = (v: unknown): number | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
};

/**
 * Folds every observation of one deposit or withdrawal into its current view.
 * Pure: same observations and `now` give the same result. Order is local
 * receive time, then sequence. A status query is the authority; a webhook
 * only moves the status provisionally until a query agrees.
 */
export function project(
  observations: readonly Observation[],
  options: ProjectOptions,
): Projection | null {
  const first = observations[0];
  if (!first) return null;
  const { entity, entityId } = first;
  const now = options.now;
  const grace = options.graceMs ?? 120_000;
  const expected = new Set(options.expectWebhooks?.[entity] ?? DEFAULT_EXPECT_WEBHOOKS[entity]);

  const obs = [...observations].sort((a, b) => a.observedAt - b.observedAt || a.seq - b.seq);
  const history: TimelineEntry[] = [];
  const divs: Divergence[] = [];
  const add = (code: DivergenceCode, o: Observation, extra: Partial<Divergence> = {}) => {
    divs.push(
      divergence(code, { at: o.observedAt, entity, entityId, evidence: [o.seq], ...extra }),
    );
  };

  let confirmed = null as Pointer | null;
  let provisional = null as Pointer | null;
  let createdAt: number | undefined;
  let lastChangeAt: number | undefined;
  let lastPolledAt: number | undefined;
  let latest: Record<string, unknown> | undefined;
  let created: Record<string, unknown> | undefined;
  let attempt = undefined as { outcome: string; at: number; seq: number } | undefined;
  let medOpened = false;
  let medOpenedAt: number | undefined;
  /** True only when the creation time came from our own POST (response or attempt). */
  let createdKnown = false;
  let remoteSeen = false;
  let notFound = undefined as Observation | undefined;
  let unknownOpen = undefined as Divergence | undefined;
  let absentOpen = undefined as Divergence | undefined;
  const webhookIds = new Set<string>();
  /** Last payload hash per source: a repeat right after itself is a duplicate; an earlier body coming back is a real change. */
  const lastHash = new Map<string, string>();
  const webhookStatuses = new Set<string>();
  const changes: Pointer[] = [];
  const postTerminalSeen = new Set<string>();
  const meds: Observation[] = [];
  const manuals: Observation[] = [];

  const flagTransition = (from: string | undefined, to: string, o: Observation) => {
    if (from === undefined || from === to) return;
    if (!canReach(entity, from, to))
      add('UNEXPECTED_TRANSITION', o, {
        message: `Status went from ${from} to ${to}, which the documented lifecycle does not lead to.`,
        details: { from, to },
      });
    const key = `${from}>${to}`;
    if (isPostTerminal(entity, from, to) && !postTerminalSeen.has(key)) {
      postTerminalSeen.add(key);
      add('POST_TERMINAL_CHANGE', o, {
        message: `Status moved from ${from} to ${to} after looking final.`,
        details: { from, to },
      });
    }
  };

  const isDuplicate = (o: Observation): boolean => {
    if (o.webhookId !== undefined && webhookIds.has(o.webhookId)) {
      add('DUPLICATE_WEBHOOK', o, { details: { webhookId: o.webhookId } });
      history.push({
        at: o.observedAt,
        seq: o.seq,
        kind: 'webhook_duplicate',
        source: o.source,
        webhookId: o.webhookId,
      });
      return true;
    }
    if (lastHash.get(o.source) === o.payloadHash) {
      add('DUPLICATE_PAYLOAD', o, { details: { webhookId: o.webhookId } });
      history.push({
        at: o.observedAt,
        seq: o.seq,
        kind: 'webhook_duplicate',
        source: o.source,
        ...(o.webhookId ? { webhookId: o.webhookId } : {}),
      });
      return true;
    }
    if (o.webhookId !== undefined) webhookIds.add(o.webhookId);
    lastHash.set(o.source, o.payloadHash);
    return false;
  };

  const unknown = (o: Observation, status: string) => {
    if (unknownOpen && unknownOpen.details?.status === status) {
      unknownOpen.evidence.push(o.seq);
      return;
    }
    unknownOpen = divergence('UNKNOWN_STATUS', {
      at: o.observedAt,
      entity,
      entityId,
      evidence: [o.seq],
      message:
        status === 'unknown'
          ? 'The API could not read this status. Query again later.'
          : `Status "${status}" is not in the documented list. Send it to manual review.`,
      details: { status },
    });
    divs.push(unknownOpen);
  };

  for (const o of obs) {
    switch (o.source) {
      case 'attempt': {
        const outcome = String(o.payload.outcome ?? 'pending');
        attempt = { outcome, at: o.observedAt, seq: o.seq };
        createdAt ??= num(o.payload.startedAt) ?? o.observedAt;
        createdKnown = true;
        history.push({
          at: o.observedAt,
          seq: o.seq,
          kind: 'attempt',
          source: o.source,
          note: outcome,
        });
        break;
      }
      case 'create_response': {
        remoteSeen = true;
        createdAt = Math.min(createdAt ?? o.observedAt, o.observedAt);
        createdKnown = true;
        created = o.payload;
        history.push({ at: o.observedAt, seq: o.seq, kind: 'created', source: o.source });
        break;
      }
      case 'webhook': {
        remoteSeen = true;
        if (isDuplicate(o)) break;
        const s = o.rawStatus;
        const entry: TimelineEntry = {
          at: o.observedAt,
          seq: o.seq,
          kind: 'webhook',
          source: o.source,
          ...(s !== undefined ? { status: s } : {}),
          ...(o.webhookId ? { webhookId: o.webhookId } : {}),
        };
        history.push(entry);
        if (s === undefined) break;
        if (!isKnownStatus(entity, s)) {
          unknown(o, s);
          break;
        }
        webhookStatuses.add(s);
        if (confirmed && isBehind(entity, s, confirmed.status)) {
          add('OUT_OF_ORDER', o, {
            message: `Webhook says ${s} but a status query already showed ${confirmed.status}. Not applied.`,
            details: { webhook: s, confirmed: confirmed.status },
          });
          break;
        }
        if (provisional && isBehind(entity, s, provisional.status)) {
          add('OUT_OF_ORDER', o, {
            message: `Webhook says ${s} but an earlier webhook already said ${provisional.status}. Not applied.`,
            details: { webhook: s, provisional: provisional.status },
          });
          break;
        }
        latest = o.payload;
        if (confirmed?.status === s && !provisional) break;
        entry.provisional = true;
        flagTransition(provisional?.status ?? confirmed?.status, s, o);
        provisional = { status: s, at: o.observedAt, seq: o.seq, webhookId: o.webhookId, entry };
        lastChangeAt = o.observedAt;
        break;
      }
      case 'poll_status':
      case 'poll_list': {
        if (o.payload.absent === true) {
          if (!absentOpen) {
            absentOpen = divergence('NOT_IN_LIST', {
              at: o.observedAt,
              entity,
              entityId,
              evidence: [o.seq],
              details: { start: o.payload.start, end: o.payload.end },
            });
            divs.push(absentOpen);
          } else absentOpen.evidence.push(o.seq);
          break;
        }
        if (absentOpen) {
          absentOpen.resolved = { at: o.observedAt, by: o.seq, note: 'Seen again.' };
          absentOpen = undefined;
        }
        remoteSeen = true;
        lastPolledAt = o.observedAt;
        if (o.source === 'poll_status') latest = o.payload;
        const s = o.rawStatus;
        if (s === undefined) break;
        if (!isKnownStatus(entity, s)) {
          if (confirmed?.status !== s)
            history.push({
              at: o.observedAt,
              seq: o.seq,
              kind: 'status',
              source: o.source,
              status: s,
            });
          unknown(o, s);
          break;
        }
        if (unknownOpen && !unknownOpen.resolved) {
          unknownOpen.resolved = { at: o.observedAt, by: o.seq, note: 'Status readable again.' };
          unknownOpen = undefined;
        }
        if (provisional) {
          if (provisional.status === s) {
            if (provisional.entry) provisional.entry.provisional = false;
            provisional = null;
          } else if (canReach(entity, provisional.status, s)) {
            if (provisional.entry) provisional.entry.provisional = false;
            provisional = null;
          } else if (!canReach(entity, s, provisional.status)) {
            add('STATUS_MISMATCH', o, {
              message: `Webhook said ${provisional.status}; the status query says ${s}.`,
              details: { webhook: provisional.status, confirmed: s },
              evidence: [provisional.seq, o.seq],
            });
            provisional = null;
          }
        }
        if (confirmed?.status !== s) {
          const entry: TimelineEntry = {
            at: o.observedAt,
            seq: o.seq,
            kind: 'status',
            source: o.source,
            status: s,
          };
          history.push(entry);
          const previous = confirmed?.status;
          if (!webhookStatuses.has(s)) flagTransition(previous, s, o);
          changes.push({ status: s, at: o.observedAt, seq: o.seq });
          lastChangeAt = Math.max(lastChangeAt ?? 0, o.observedAt);
          createdAt ??= o.observedAt;
        }
        confirmed = { status: s, at: o.observedAt, seq: o.seq };
        break;
      }
      case 'poll_not_found': {
        lastPolledAt = o.observedAt;
        notFound ??= o;
        history.push({ at: o.observedAt, seq: o.seq, kind: 'not_found', source: o.source });
        break;
      }
      case 'med_webhook': {
        if (isDuplicate(o)) break;
        medOpened = true;
        medOpenedAt = o.observedAt;
        meds.push(o);
        history.push({
          at: o.observedAt,
          seq: o.seq,
          kind: 'med',
          source: o.source,
          ...(o.webhookId ? { webhookId: o.webhookId } : {}),
        });
        break;
      }
      case 'manual': {
        manuals.push(o);
        const note = typeof o.payload.note === 'string' ? o.payload.note : undefined;
        history.push({
          at: o.observedAt,
          seq: o.seq,
          kind: 'note',
          source: o.source,
          ...(note ? { note } : {}),
        });
        break;
      }
    }
  }

  // Checks that depend on the whole history and on "now".
  const last = obs[obs.length - 1] as Observation;
  const synthetic = (at: number, seq: number) => ({ observedAt: at, seq }) as Observation;

  if (provisional && now - provisional.at > grace)
    add('WEBHOOK_NOT_CONFIRMED', synthetic(provisional.at + grace, provisional.seq), {
      message: `Webhook said ${provisional.status} and no status query has confirmed it yet.`,
      details: { status: provisional.status },
    });

  for (const c of changes) {
    if (webhookStatuses.has(c.status) || now - c.at <= grace) continue;
    if (c.status === 'under_bank_review' && entity === 'deposit') {
      divs.push(
        divergence('MISSING_WEBHOOK', {
          at: c.at,
          entity,
          entityId,
          evidence: [c.seq],
          severity: 'info',
          message: 'Entered under_bank_review. The docs say this status sends no webhook.',
          details: { status: c.status, documented: true },
        }),
      );
    } else if (expected.has(c.status)) {
      add('MISSING_WEBHOOK', synthetic(c.at + grace, c.seq), {
        message: `Status became ${c.status} without a webhook.`,
        details: { status: c.status },
      });
    }
  }

  const status = provisional?.status ?? confirmed?.status ?? null;
  const expiresAt = time(latest?.expiration) ?? time(created?.expiration);
  if (status === 'pending' && expiresAt !== undefined && now - expiresAt > grace)
    add('STALE_PENDING', synthetic(expiresAt + grace, last.seq), {
      details: { expiration: new Date(expiresAt).toISOString() },
    });

  if (attempt?.outcome === 'indeterminate' && !remoteSeen)
    add('INDETERMINATE_CREATE', synthetic(attempt.at, attempt.seq));

  if (notFound && !remoteSeen) add('REMOTE_NOT_FOUND', notFound);

  for (const m of meds) {
    if (!remoteSeen) {
      add('ORPHAN_MED', m);
      continue;
    }
    const principal = num(m.payload.principalValueInCents);
    const value = num(latest?.valueInCents);
    if (principal !== undefined && value !== undefined && principal !== value)
      add('AMOUNT_MISMATCH', m, {
        message: `MED principal ${principal} differs from the deposit value ${value} (cents).`,
        details: { principalValueInCents: principal, valueInCents: value },
      });
  }

  if (entity === 'withdraw' && created && latest) {
    const before = num(created.payoutAmountInCents);
    const after = num(latest.payoutAmountInCents);
    if (before !== undefined && after !== undefined && before !== after)
      add('AMOUNT_MISMATCH', synthetic(lastPolledAt ?? last.observedAt, last.seq), {
        message: `Payout changed from ${before} to ${after} cents (funding within the ±5% tolerance recalculates it).`,
        details: { before, after },
      });
  }

  for (const m of manuals) {
    const r = m.payload.resolves;
    const codes = r === 'all' ? null : Array.isArray(r) ? new Set(r as string[]) : undefined;
    if (codes === undefined) continue;
    const note = typeof m.payload.note === 'string' ? m.payload.note : undefined;
    for (const d of divs)
      if (!d.resolved && d.at <= m.observedAt && (codes === null || codes.has(d.code)))
        d.resolved = { at: m.observedAt, by: m.seq, ...(note ? { note } : {}) };
  }

  divs.sort((a, b) => a.at - b.at);
  const needsReview = divs.some(
    (d) => !d.resolved && SEVERITY_RANK[d.severity] >= SEVERITY_RANK.review,
  );
  const input: ScheduleInput = {
    entity,
    entityId,
    status,
    confirmed: provisional === null && confirmed !== null,
    needsReview,
    remoteNotFound: notFound !== undefined && !remoteSeen,
    createdAt,
    lastChangeAt,
    lastPolledAt,
    lastObservedAt: last.observedAt,
    provisionalAt: provisional?.at,
    expiresAt,
    detailsKnown: latest !== undefined || created !== undefined,
    medOpenedAt,
  };
  return {
    ...input,
    confirmedStatus: confirmed?.status ?? null,
    confirmedAt: confirmed?.at,
    provisional: provisional
      ? { status: provisional.status, at: provisional.at, webhookId: provisional.webhookId }
      : undefined,
    medOpened,
    createdKnown,
    latest,
    created,
    attempt: attempt ? { outcome: attempt.outcome, at: attempt.at } : undefined,
    history,
    divergences: divs,
    nextPollAt: nextPollAt(input, now, options),
  };
}
