import { describe, expect, it } from 'vitest';
import { DIVERGENCES, divergence, worstSeverity } from '../src/divergences.js';

describe('divergence taxonomy', () => {
  it('cites the docs for every code', () => {
    for (const [code, info] of Object.entries(DIVERGENCES)) {
      expect(info.meta.sources.length, code).toBeGreaterThan(0);
      expect(info.title.length, code).toBeGreaterThan(0);
      expect(info.action.length, code).toBeGreaterThan(0);
    }
  });

  it('builds divergences with defaults and overrides', () => {
    expect(divergence('STATUS_MISMATCH', { at: 1, evidence: [] })).toMatchObject({
      severity: 'error',
      message: DIVERGENCES.STATUS_MISMATCH.title,
    });
    expect(
      divergence('MISSING_WEBHOOK', { at: 1, evidence: [], severity: 'info', message: 'x' }),
    ).toMatchObject({
      severity: 'info',
      message: 'x',
    });
  });

  it('finds the worst unresolved severity', () => {
    const d = (code: keyof typeof DIVERGENCES, resolved = false) =>
      divergence(code, {
        at: 1,
        evidence: [],
        ...(resolved ? { resolved: { at: 2, by: 1 } } : {}),
      });
    expect(worstSeverity([])).toBeNull();
    expect(worstSeverity([d('DUPLICATE_WEBHOOK'), d('UNKNOWN_STATUS')])).toBe('review');
    expect(worstSeverity([d('ORPHAN_MED', true), d('OUT_OF_ORDER'), d('DUPLICATE_WEBHOOK')])).toBe(
      'warn',
    );
  });
});
