import { cite } from '../sources.js';
import { type Classified, classify, openEnum } from './open-enum.js';

/**
 * Deposit statuses listed in the docs. `unknown` is a real value the API may
 * send ("status could not be read"); it is not a stage.
 * @see https://docs.eulen.app/-possible-statuses-1443187m0
 * @see https://docs.eulen.app/depositstatusobj-4663203d0
 */
export const DEPOSIT_STATUSES = [
  'pending',
  'under_review',
  'under_bank_review',
  'approved',
  'depix_sent',
  'no_depix_to_send',
  'expired',
  'delayed',
  'will_refund',
  'error',
  'canceled',
  'refunded',
  'unknown',
] as const;
export type KnownDepositStatus = (typeof DEPOSIT_STATUSES)[number];

/**
 * Withdrawal statuses. `sent`, `error` and `canceled` are not always final.
 * `replaced` is legacy and unused since 2026-12-12.
 * @see https://docs.eulen.app/-possible-statuses-1443187m0
 * @see https://docs.eulen.app/-changelog-2298359m0
 */
export const WITHDRAW_STATUSES = [
  'unsent',
  'sending',
  'sent',
  'returned',
  'error',
  'canceled',
  'refunded',
  'replaced',
  'unknown',
] as const;
export type KnownWithdrawStatus = (typeof WITHDRAW_STATUSES)[number];

/** Rejection reasons on a held or refunded deposit ("only these four are ever sent"). */
export const REJECTION_REASONS = [
  'PAST_DAILY_LIMIT',
  'BLOCKED_USER',
  'HIGH_VELOCITY',
  'PAYER_MISMATCH',
] as const;

/** Known `refund.reason` values on a returned withdrawal. Free string in the docs. */
export const REFUND_REASONS = [
  'receiver_mismatch',
  'invalid_pix_key',
  'processor_failure',
  'deposit_dropped',
  'daily_limit',
  'operator',
  'expired',
  'payout_failure',
] as const;

export const DepositStatusSchema = openEnum(DEPOSIT_STATUSES, cite(['ST', 'SCH_DEPOSIT_STATUS']));
export const WithdrawStatusSchema = openEnum(
  WITHDRAW_STATUSES,
  cite(['ST', 'SCH_WITHDRAW_STATUS']),
);
export const RejectionReasonSchema = openEnum(REJECTION_REASONS, cite(['SCH_REJECTION']));
export const RefundReasonSchema = openEnum(REFUND_REASONS, cite(['SCH_WITHDRAW_STATUS', 'CL']));

/**
 * Classifies a deposit status. `unknown` and any value not in the docs come
 * back as needing manual review, as the docs recommend.
 */
export function classifyDepositStatus(
  status: string,
): Classified<KnownDepositStatus> & { needsReview: boolean } {
  const c = classify(DEPOSIT_STATUSES, status);
  return { ...c, needsReview: !c.known || c.value === 'unknown' };
}

/** Classifies a withdrawal status. See {@link classifyDepositStatus}. */
export function classifyWithdrawStatus(
  status: string,
): Classified<KnownWithdrawStatus> & { needsReview: boolean } {
  const c = classify(WITHDRAW_STATUSES, status);
  return { ...c, needsReview: !c.known || c.value === 'unknown' };
}
