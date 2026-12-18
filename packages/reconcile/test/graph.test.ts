import { DEPOSIT_STATUSES, WITHDRAW_STATUSES } from '@depix-kit/sdk';
import { describe, expect, it } from 'vitest';
import {
  canReach,
  DEPOSIT_GRAPH,
  GRAPH_SOURCES,
  isBehind,
  isKnownStatus,
  isPostTerminal,
  WITHDRAW_GRAPH,
} from '../src/graph.js';

describe('status graph', () => {
  it('covers every documented status except unknown', () => {
    for (const s of DEPOSIT_STATUSES) expect(isKnownStatus('deposit', s)).toBe(s !== 'unknown');
    for (const s of WITHDRAW_STATUSES) expect(isKnownStatus('withdraw', s)).toBe(s !== 'unknown');
  });

  it('only points to statuses it knows', () => {
    for (const graph of [DEPOSIT_GRAPH, WITHDRAW_GRAPH])
      for (const targets of Object.values(graph))
        for (const t of targets) expect(Object.hasOwn(graph, t)).toBe(true);
  });

  it('allows skipped states and rejects impossible ones', () => {
    expect(canReach('deposit', 'pending', 'depix_sent')).toBe(true);
    expect(canReach('deposit', 'expired', 'approved')).toBe(false);
    expect(canReach('deposit', 'mystery', 'approved')).toBe(false);
    expect(canReach('withdraw', 'error', 'sent')).toBe(true);
    expect(canReach('withdraw', 'refunded', 'sent')).toBe(false);
  });

  it('knows which status is behind another', () => {
    expect(isBehind('deposit', 'approved', 'depix_sent')).toBe(true);
    expect(isBehind('deposit', 'depix_sent', 'approved')).toBe(false);
    expect(isBehind('deposit', 'approved', 'approved')).toBe(false);
    // error <-> sending is a cycle: neither is behind
    expect(isBehind('withdraw', 'error', 'sending')).toBe(false);
  });

  it('lists post-terminal changes and cites its sources', () => {
    expect(isPostTerminal('deposit', 'approved', 'refunded')).toBe(true);
    expect(isPostTerminal('withdraw', 'sent', 'returned')).toBe(true);
    expect(isPostTerminal('withdraw', 'sent', 'refunded')).toBe(false);
    expect(GRAPH_SOURCES.deposit.sources.length).toBeGreaterThan(0);
    expect(GRAPH_SOURCES.deposit.assumption).toBeTruthy();
  });
});
