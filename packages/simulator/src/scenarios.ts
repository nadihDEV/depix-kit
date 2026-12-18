/**
 * Ready-made scenarios, selected with `DEPIX_SIM_SCENARIO=<name>`.
 * Each one is plain data so it can be read, documented and tested.
 */

export type FaultKind =
  /** 503 with Retry-After: maintenance freeze, nothing is created. [ERR] */
  | 'maintenance'
  /** Creates the record, then answers 503 without Retry-After (an upstream timeout). [ERR][RETRY] */
  | 'timeout_after_create'
  /** 500 internal error. */
  | 'server_error'
  /** 502 invalid upstream response. */
  | 'bad_gateway'
  /** HTML 403 from the "CDN", before the API. [FW] */
  | 'edge_html'
  /** 422 COMPLIANCE_BLOCKED. [ERR] */
  | 'compliance'
  /** 429 with Retry-After. [LIM] */
  | 'rate_limit';

export type Route =
  | 'deposit'
  | 'withdraw'
  | 'deposit-status'
  | 'deposits'
  | 'withdraw-status'
  | 'user-info'
  | 'ping'
  | '*';

export interface Fault {
  route: Route;
  kind: FaultKind;
  /** 1-based call numbers on that route that fail. */
  nth?: number[];
  /** Probability per call (seeded, reproducible). */
  probability?: number;
}

export type WebhookPolicy = 'backoff-24h' | 'single-attempt';

export interface Scenario {
  name: string;
  description: string;
  rateLimits: 'documented' | 'off' | 'strict';
  latencyMs?: [number, number];
  /**
   * The docs conflict: the guides say failed deliveries are retried for 24 h,
   * the webhook endpoint specs say they are not retried. Both are available.
   */
  webhookPolicy: WebhookPolicy;
  /** Also a docs conflict: per-entity order (guides) vs. "not ordered" (specs). */
  ordering: 'per-entity' | 'unordered';
  webhookChaos?: { duplicate?: number; drop?: number; delayMs?: [number, number] };
  faults?: Fault[];
  /** Pays new deposits automatically after this delay (simulated ms). */
  autoPayAfterMs?: number;
  /** Funds new withdrawals automatically with the expected amount. */
  autoFundAfterMs?: number;
  depositFlow?: 'normal' | 'under-bank-review' | 'unknown-status' | 'will-refund';
  withdrawFlow?: 'normal' | 'error-then-sent' | 'returned';
  /** Opens a MED on paid deposits with this probability. */
  medProbability?: number;
  /** Pre-populated history. */
  seed?: 'demo' | 'overflow';
}

const base: Omit<Scenario, 'name' | 'description'> = {
  rateLimits: 'off',
  webhookPolicy: 'backoff-24h',
  ordering: 'per-entity',
};

const list: Scenario[] = [
  {
    ...base,
    name: 'demo',
    description:
      '7 days of history with every kind of divergence, MEDs and withdrawals. Default for `pnpm dev`.',
    rateLimits: 'documented',
    latencyMs: [40, 250],
    webhookChaos: { duplicate: 0.08, drop: 0.08, delayMs: [0, 4000] },
    autoPayAfterMs: 20_000,
    autoFundAfterMs: 15_000,
    medProbability: 0.04,
    seed: 'demo',
  },
  {
    ...base,
    name: 'manual',
    description:
      'Nothing happens on its own: pay, fund, return and open MEDs through the /_sim control API.',
  },
  {
    ...base,
    name: 'happy',
    description: 'Everything works. Deposits are paid automatically.',
    autoPayAfterMs: 5_000,
    autoFundAfterMs: 5_000,
  },
  {
    ...base,
    name: 'post-timeout-created',
    description:
      'The first deposit and withdrawal are created but answered with 503 without Retry-After.',
    faults: [
      { route: 'deposit', kind: 'timeout_after_create', nth: [1] },
      { route: 'withdraw', kind: 'timeout_after_create', nth: [1] },
    ],
  },
  {
    ...base,
    name: 'maintenance',
    description: 'Writes answer 503 with Retry-After (nothing created) on the first two calls.',
    faults: [
      { route: 'deposit', kind: 'maintenance', nth: [1, 2] },
      { route: 'withdraw', kind: 'maintenance', nth: [1, 2] },
    ],
  },
  {
    ...base,
    name: 'flaky-network',
    description: 'Slow responses plus random 500/502 on reads.',
    latencyMs: [200, 2500],
    faults: [
      { route: 'deposit-status', kind: 'server_error', probability: 0.15 },
      { route: 'withdraw-status', kind: 'bad_gateway', probability: 0.15 },
      { route: 'deposits', kind: 'bad_gateway', probability: 0.1 },
    ],
  },
  {
    ...base,
    name: 'compliance-blocked',
    description: 'Every deposit and withdrawal is refused with 422 COMPLIANCE_BLOCKED.',
    faults: [
      { route: 'deposit', kind: 'compliance', probability: 1 },
      { route: 'withdraw', kind: 'compliance', probability: 1 },
    ],
  },
  {
    ...base,
    name: 'rate-limited',
    description: 'Rate limits at a quarter of the documented values.',
    rateLimits: 'strict',
  },
  {
    ...base,
    name: 'edge-rejection',
    description: 'The "CDN" answers HTML 403 to every write.',
    faults: [
      { route: 'deposit', kind: 'edge_html', probability: 1 },
      { route: 'withdraw', kind: 'edge_html', probability: 1 },
    ],
  },
  {
    ...base,
    name: 'webhooks-backoff-24h',
    description: 'Guide policy: failed webhooks retried 4 s → 15 min for 24 h.',
    autoPayAfterMs: 5_000,
  },
  {
    ...base,
    name: 'webhooks-single-attempt',
    description: 'Spec policy: a failed webhook is never retried.',
    webhookPolicy: 'single-attempt',
    ordering: 'unordered',
    autoPayAfterMs: 5_000,
  },
  {
    ...base,
    name: 'webhooks-chaos',
    description: 'Webhooks delayed, duplicated, out of order and lost.',
    ordering: 'unordered',
    webhookChaos: { duplicate: 0.3, drop: 0.2, delayMs: [0, 30_000] },
    autoPayAfterMs: 5_000,
  },
  {
    ...base,
    name: 'med',
    description: 'Paid deposits get a MED shortly after.',
    autoPayAfterMs: 5_000,
    medProbability: 1,
  },
  {
    ...base,
    name: 'withdraw-returned',
    description: 'Withdrawals are sent, then the receiver returns the Pix.',
    autoFundAfterMs: 5_000,
    withdrawFlow: 'returned',
  },
  {
    ...base,
    name: 'withdraw-error-then-sent',
    description: 'Withdrawals fail, are retried by the team with the same id, and are sent.',
    autoFundAfterMs: 5_000,
    withdrawFlow: 'error-then-sent',
  },
  {
    ...base,
    name: 'under-bank-review',
    description: 'Paid deposits are held by the bank (no webhook on entry), then released.',
    autoPayAfterMs: 5_000,
    depositFlow: 'under-bank-review',
  },
  {
    ...base,
    name: 'unknown-status',
    description: 'Paid deposits report the "unknown" status for a while.',
    autoPayAfterMs: 5_000,
    depositFlow: 'unknown-status',
  },
  {
    ...base,
    name: 'deposits-overflow',
    description: 'More than 200 deposits in one hour, to exercise window splitting.',
    seed: 'overflow',
  },
];

export const SCENARIOS: Readonly<Record<string, Scenario>> = Object.fromEntries(
  list.map((s) => [s.name, s]),
);

export function getScenario(name: string | undefined): Scenario {
  const s = SCENARIOS[name ?? 'happy'];
  if (!s)
    throw new Error(`Unknown scenario "${name}". Available: ${Object.keys(SCENARIOS).join(', ')}`);
  return s;
}
