import { cite, type SourceMeta } from '@depix-kit/sdk';
import type { EntityKind } from './types.js';

/**
 * Expected status transitions. A poll can skip states, so any status reachable
 * through the graph counts as expected; only an unreachable one is a
 * divergence. Statuses are compared as strings so unknown values never throw.
 *
 * The docs describe each status but not every edge; edges inferred from the
 * descriptions are listed in `GRAPH_SOURCES` as assumptions.
 */
export const DEPOSIT_GRAPH: Readonly<Record<string, readonly string[]>> = {
  pending: [
    'under_review',
    'under_bank_review',
    'approved',
    'delayed',
    'will_refund',
    'no_depix_to_send',
    'expired',
    'canceled',
    'error',
  ],
  under_review: [
    'approved',
    'under_bank_review',
    'delayed',
    'will_refund',
    'canceled',
    'refunded',
    'error',
  ],
  // "Takes precedence over will_refund, under_review and delayed"; the next
  // webhook "already carries the status the deposit moved to".
  under_bank_review: [
    'under_review',
    'approved',
    'delayed',
    'will_refund',
    'depix_sent',
    'refunded',
    'canceled',
    'error',
  ],
  delayed: ['under_review', 'under_bank_review', 'approved', 'depix_sent', 'will_refund', 'error'],
  approved: ['depix_sent', 'refunded', 'error'],
  depix_sent: ['refunded'],
  will_refund: ['refunded', 'error'],
  // "Contact us to find out if the error is reversible."
  error: ['under_review', 'approved', 'depix_sent', 'will_refund', 'refunded', 'canceled'],
  no_depix_to_send: [],
  expired: [],
  canceled: [],
  refunded: [],
};

export const WITHDRAW_GRAPH: Readonly<Record<string, readonly string[]>> = {
  unsent: ['sending', 'sent', 'canceled', 'error', 'refunded'],
  sending: ['sent', 'error', 'canceled'],
  sent: ['returned'],
  returned: ['refunded'],
  // "When our team retries a withdrawal, it keeps its id and goes back to sending."
  error: ['sending', 'refunded', 'canceled'],
  canceled: ['sending', 'refunded'],
  replaced: [],
  refunded: [],
};

export const GRAPH_SOURCES: Record<EntityKind, SourceMeta> = {
  deposit: cite(['ST', 'WH'], {
    assumption:
      'Edges out of pending, under_review, delayed and error are inferred from the status descriptions; the docs do not draw the state machine.',
  }),
  withdraw: cite(['ST', 'CL', 'WH'], {
    assumption: 'unsent → refunded models the documented refund of a dropped funding deposit.',
  }),
};

/** Changes after a state partners usually treat as done. */
export const POST_TERMINAL: Record<EntityKind, ReadonlyArray<readonly [string, string]>> = {
  deposit: [
    ['approved', 'refunded'],
    ['depix_sent', 'refunded'],
  ],
  withdraw: [['sent', 'returned']],
};

/** States where polling slows down. Nothing is ever closed for good. */
export const SETTLED: Record<EntityKind, ReadonlySet<string>> = {
  deposit: new Set(['depix_sent', 'no_depix_to_send', 'expired', 'canceled', 'refunded']),
  withdraw: new Set(['sent', 'refunded', 'replaced']),
};

export function graphOf(entity: EntityKind): Readonly<Record<string, readonly string[]>> {
  return entity === 'deposit' ? DEPOSIT_GRAPH : WITHDRAW_GRAPH;
}

export function isKnownStatus(entity: EntityKind, status: string): boolean {
  return Object.hasOwn(graphOf(entity), status);
}

/** True when `to` can follow `from`, directly or by skipping states. */
export function canReach(entity: EntityKind, from: string, to: string): boolean {
  if (from === to) return true;
  const graph = graphOf(entity);
  const seen = new Set<string>([from]);
  const queue = [from];
  while (queue.length > 0) {
    const next = graph[queue.shift() as string] ?? [];
    for (const s of next) {
      if (s === to) return true;
      if (!seen.has(s)) {
        seen.add(s);
        queue.push(s);
      }
    }
  }
  return false;
}

/** `older` is strictly behind `newer`: newer is reachable from older but not back. */
export function isBehind(entity: EntityKind, older: string, newer: string): boolean {
  return older !== newer && canReach(entity, older, newer) && !canReach(entity, newer, older);
}

export function isPostTerminal(entity: EntityKind, from: string, to: string): boolean {
  return POST_TERMINAL[entity].some(([a, b]) => a === from && b === to);
}
