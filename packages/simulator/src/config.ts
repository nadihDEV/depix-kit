import { cite, type SourceMeta } from '@depix-kit/sdk';

/**
 * Numbers the simulator uses. Each one cites the docs or is marked as an
 * assumption (`assumptions` below), so the simulated behavior can be audited.
 */
export interface SimConfig {
  credentials: { clientId: string; clientSecret: string };
  partnerId: string;
  accessTtlSec: number;
  refreshTtlSec: number;
  defaultQrTimeoutSec: number;
  depositFeeCents: { liquid: number; arkade: number; spark: number };
  depositPerTxLimitCents: number;
  withdrawFeeRate: number;
  withdrawFeeFloorCents: number;
  withdrawMinPayoutCents: number;
  withdrawMaxPayoutCents: number;
  withdrawDefaultTimeoutSec: number;
  fundingTolerance: number;
  refundFeeCents: number;
  /** How fast simulated steps happen after a trigger, in ms of simulated time. */
  stepMs: number;
}

export const DEFAULT_CONFIG: SimConfig = {
  credentials: { clientId: 'sim-client-FICTICIO', clientSecret: 'sim-secret-FICTICIO-nao-e-real' },
  partnerId: 'partner-sim',
  accessTtlSec: 900,
  refreshTtlSec: 604_800,
  defaultQrTimeoutSec: 1200,
  depositFeeCents: { liquid: 99, arkade: 200, spark: 99 },
  depositPerTxLimitCents: 600_000,
  withdrawFeeRate: 0.01,
  withdrawFeeFloorCents: 100,
  withdrawMinPayoutCents: 200,
  withdrawMaxPayoutCents: 600_000,
  withdrawDefaultTimeoutSec: 1200,
  fundingTolerance: 0.05,
  refundFeeCents: 100,
  stepMs: 2000,
};

/** Where each number comes from. */
export const CONFIG_SOURCES: Record<keyof SimConfig, SourceMeta> = {
  credentials: cite(['AUTH'], { assumption: 'Fictitious credentials for the simulator only.' }),
  partnerId: cite(['PING'], { assumption: 'Fictitious partner id.' }),
  accessTtlSec: cite(['AUTH']),
  refreshTtlSec: cite(['AUTH']),
  defaultQrTimeoutSec: cite(['DEP'], {
    assumption:
      'Default QR expiry is not documented; 1200 s matches the docs example (expiration 20 min after creation) and the minimum `timeout`.',
  }),
  depositFeeCents: cite(['NET']),
  depositPerTxLimitCents: cite(['LIM', 'CL']),
  withdrawFeeRate: cite(['LIM'], {
    assumption:
      'The percentage rate is only shown in the Telegram bot; 1% reproduces the docs example (124647 → 123400).',
  }),
  withdrawFeeFloorCents: cite(['LIM']),
  withdrawMinPayoutCents: cite(['LIM', 'WD']),
  withdrawMaxPayoutCents: cite(['LIM', 'WD']),
  withdrawDefaultTimeoutSec: cite(['WD'], {
    assumption: 'Default withdrawal expiry is not documented.',
  }),
  fundingTolerance: cite(['LIM', 'WH']),
  refundFeeCents: cite(['CL', 'WD']),
  stepMs: cite([], {
    assumption: 'Processing times are not documented; the simulator uses short fixed steps.',
  }),
};

/** Withdrawal fee: the larger of the percentage and the floor. */
export function withdrawFee(depositAmountInCents: number, cfg: SimConfig): number {
  return Math.max(Math.ceil(depositAmountInCents * cfg.withdrawFeeRate), cfg.withdrawFeeFloorCents);
}

/** Smallest DePix deposit that pays out at least `payout` after the fee. */
export function depositForPayout(payout: number, cfg: SimConfig): number {
  let d = Math.max(
    payout + cfg.withdrawFeeFloorCents,
    Math.ceil(payout / (1 - cfg.withdrawFeeRate)),
  );
  while (d - withdrawFee(d, cfg) < payout) d++;
  while (d - 1 - withdrawFee(d - 1, cfg) >= payout) d--;
  return d;
}
