import { DIVERGENCES, type Projection } from '@depix-kit/reconcile';
import { describe, expect, it } from 'vitest';
import { DIVERGENCE_PT } from '@/lib/pt';
import { cn, formatCents, formatDate, formatTime, relative, shortId } from '@/lib/utils';
import {
  actionFor,
  amountOf,
  applyFilters,
  csvCell,
  networkOf,
  parseFilters,
  statusTone,
  summarize,
  titleFor,
} from '@/lib/view';

const proj = (over: Partial<Projection>): Projection =>
  ({
    entity: 'deposit',
    entityId: 'simqr-FICTICIO-1',
    status: 'pending',
    confirmedStatus: 'pending',
    confirmed: true,
    medOpened: false,
    history: [],
    divergences: [],
    nextPollAt: null,
    lastObservedAt: 1,
    ...over,
  }) as Projection;

describe('csvCell', () => {
  it('escapes formula prefixes (CSV injection)', () => {
    for (const s of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx'])
      expect(csvCell(s).replace(/^"/, '')).toMatch(/^'/);
  });
  it('quotes separators and doubles quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe('');
    expect(csvCell(42)).toBe('42');
  });
});

describe('filters', () => {
  it('parses only known values', () => {
    expect(parseFilters({ q: ' abc ', status: '', only: 'bogus' })).toEqual({
      q: 'abc',
      status: undefined,
      only: undefined,
    });
    expect(parseFilters({ only: 'divergent' }).only).toBe('divergent');
  });
  it('filters by kind, status, divergence, confirmation and text', () => {
    const a = proj({ entityId: 'aaa', status: 'approved', latest: { valueInCents: 500 } });
    const b = proj({
      entityId: 'bbb',
      status: 'pending',
      confirmed: false,
      divergences: [{ code: 'STALE_PENDING', severity: 'warn', at: 1, message: 'x', evidence: [] }],
    });
    const w = proj({ entity: 'withdraw', entityId: 'www' });
    const all = [a, b, w];
    expect(
      applyFilters(all, 'deposit', {})
        .map((p) => p.entityId)
        .sort(),
    ).toEqual(['aaa', 'bbb']);
    expect(applyFilters(all, 'deposit', { status: 'approved' })).toEqual([a]);
    expect(applyFilters(all, 'deposit', { only: 'divergent' })).toEqual([b]);
    expect(applyFilters(all, 'deposit', { only: 'unconfirmed' })).toEqual([b]);
    expect(applyFilters(all, 'deposit', { q: 'AAA' })).toEqual([a]);
    expect(applyFilters(all, 'deposit', { q: '5,00' })).toEqual([a]);
    expect(applyFilters(all, 'deposit', { q: '5.00' })).toEqual([a]);
    expect(applyFilters(all, 'withdraw', {})).toEqual([w]);
  });
  it('summarizes counts and volume', () => {
    const s = summarize([
      proj({ latest: { valueInCents: 100 }, medOpened: true }),
      proj({ confirmed: false, provisional: { status: 'approved', at: 1 } }),
    ]);
    expect(s).toMatchObject({ total: 2, unconfirmed: 1, med: 1, volume: 100 });
  });
});

describe('view helpers', () => {
  it('maps statuses to tones', () => {
    expect(statusTone(null)).toBe('neutral');
    expect(statusTone('weird_new_status')).toBe('review');
  });
  it('reads amounts and networks defensively', () => {
    expect(amountOf(proj({}))).toBeUndefined();
    expect(networkOf(proj({}))).toBe('—');
  });
  it('has Portuguese copy for every divergence code', () => {
    expect(Object.keys(DIVERGENCE_PT).sort()).toEqual(Object.keys(DIVERGENCES).sort());
  });
  it('formats values for Brazil', () => {
    expect(formatCents(123456)).toMatch(/1\.234,56/);
    expect(shortId('simqr0123456789abcdef')).toContain('…');
    expect(relative(null, 0)).toBe('parado');
  });
});

describe('formatting edge cases', () => {
  it('merges classes, formats dates and relative times', () => {
    expect(cn('px-2', 'px-4')).toBe('px-4');
    expect(formatCents(undefined)).toBe('—');
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate(Date.UTC(2026, 0, 2, 15, 4))).toBe('02/01 12:04');
    expect(formatTime(Date.UTC(2026, 0, 2, 15, 4, 5))).toBe('12:04:05');
    expect(relative(10_000, 0)).toBe('agora');
    expect(relative(5 * 60_000, 0)).toBe('em 5 min');
    expect(relative(0, 2 * 3_600_000)).toBe('há 2 h');
    expect(relative(3 * 86_400_000, 0)).toBe('em 3 d');
    expect(shortId('short')).toBe('short');
  });
  it('reads withdrawal amounts and the Liquid network', () => {
    const w = proj({
      entity: 'withdraw',
      created: { payoutAmountInCents: 2000, depositAddress: 'lq1qqFICTICIO' },
    });
    expect(amountOf(w)).toBe(2000);
    expect(typeof networkOf(w)).toBe('string');
  });
  it('gives Portuguese titles and actions', () => {
    const d = { code: 'STALE_PENDING' } as const;
    expect(titleFor(d)).toMatch(/pendente/);
    expect(actionFor({ ...d, severity: 'warn', at: 0, message: '', evidence: [] })).toMatch(
      /Consulte/,
    );
  });
});
