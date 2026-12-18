import { DIVERGENCES, type Divergence, type Projection, SEVERITY_RANK } from '@depix-kit/reconcile';
import { detectNetwork } from '@depix-kit/sdk';
import type { Tone } from '@/components/ui/badge';
import { DIVERGENCE_PT } from './pt';

export type Kind = 'deposit' | 'withdraw';

const STATUS_TONE: Record<string, Tone> = {
  approved: 'success',
  depix_sent: 'success',
  sent: 'success',
  pending: 'neutral',
  unsent: 'neutral',
  sending: 'info',
  delayed: 'info',
  under_review: 'info',
  under_bank_review: 'neutral',
  no_depix_to_send: 'neutral',
  expired: 'neutral',
  canceled: 'neutral',
  will_refund: 'warning',
  returned: 'warning',
  replaced: 'warning',
  refunded: 'danger',
  error: 'danger',
  unknown: 'review',
};
export const statusTone = (s: string | null): Tone =>
  s ? (STATUS_TONE[s] ?? 'review') : 'neutral';

export const SEVERITY_TONE: Record<Divergence['severity'], Tone> = {
  info: 'neutral',
  warn: 'warning',
  review: 'review',
  error: 'danger',
};
export const SEVERITY_LABEL: Record<Divergence['severity'], string> = {
  error: 'Erro',
  review: 'Revisão',
  warn: 'Aviso',
  info: 'Info',
};

export const openDivergences = (p: Projection) => p.divergences.filter((d) => !d.resolved);

export function amountOf(p: Projection): number | undefined {
  const pick = (o: Record<string, unknown> | undefined, k: string) =>
    typeof o?.[k] === 'number' ? (o[k] as number) : undefined;
  return p.entity === 'deposit'
    ? (pick(p.latest, 'valueInCents') ?? pick(p.created, 'valueInCents'))
    : (pick(p.latest, 'payoutAmountInCents') ?? pick(p.created, 'payoutAmountInCents'));
}

/** Network is known only for withdrawals (deposit address) or redacted addresses we kept. */
export function networkOf(p: Projection): string {
  const addr = p.latest?.depositAddress ?? p.created?.depositAddress;
  if (typeof addr === 'string') {
    const n = detectNetwork(addr.replace(/….*/, ''));
    if (n) return n[0]?.toUpperCase() + n.slice(1);
  }
  return '—';
}

export interface Filters {
  q?: string | undefined;
  status?: string | undefined;
  only?: 'divergent' | 'unconfirmed' | undefined;
}

export function parseFilters(sp: Record<string, string | string[] | undefined>): Filters {
  const one = (k: string) => {
    const v = sp[k];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const only = one('only');
  return {
    q: one('q'),
    status: one('status'),
    only: only === 'divergent' || only === 'unconfirmed' ? only : undefined,
  };
}

export function applyFilters(list: Projection[], kind: Kind, f: Filters): Projection[] {
  const q = f.q?.toLowerCase();
  return list
    .filter((p) => p.entity === kind)
    .filter((p) => !f.status || p.status === f.status)
    .filter((p) => f.only !== 'divergent' || openDivergences(p).length > 0)
    .filter((p) => f.only !== 'unconfirmed' || !p.confirmed)
    .filter((p) => {
      if (!q) return true;
      const cents = amountOf(p);
      const reais = cents === undefined ? '' : (cents / 100).toFixed(2);
      const hay = [
        p.entityId,
        String(p.latest?.bankTxId ?? ''),
        cents ?? '',
        reais,
        reais.replace('.', ','),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q.replace(/[^\w.,-]/g, ''));
    })
    .sort((a, b) => (b.createdAt ?? b.lastObservedAt) - (a.createdAt ?? a.lastObservedAt));
}

export function summarize(list: Projection[]) {
  const all = list.flatMap(openDivergences);
  const by = (s: Divergence['severity']) => all.filter((d) => d.severity === s).length;
  return {
    total: list.length,
    unconfirmed: list.filter((p) => !p.confirmed && p.provisional).length,
    divergences: all.length,
    errors: by('error'),
    review: by('review'),
    warn: by('warn'),
    info: by('info'),
    med: list.filter((p) => p.medOpened).length,
    volume: list.reduce((s, p) => s + (amountOf(p) ?? 0), 0),
  };
}

export const sortBySeverity = (a: Divergence, b: Divergence) =>
  SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.at - a.at;

export const actionFor = (d: Divergence) => DIVERGENCE_PT[d.code].action;
export const titleFor = (d: Pick<Divergence, 'code'>) => DIVERGENCE_PT[d.code].title;
export const sourcesFor = (d: Divergence) => DIVERGENCES[d.code].meta;

/** Prefixes cells that a spreadsheet would run as formulas (CSV injection). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
