import type { DepixNetwork } from '@depix-kit/sdk';
import type { FakePerson } from './fixtures.js';

export interface HistoryEntry {
  at: number;
  status: string;
  /** Why the status changed (simulator note, shown in the control UI). */
  note?: string;
  webhook: 'sent' | 'none';
}

export interface DepositRec {
  id: string;
  createdAt: number;
  amountInCents: number;
  network: DepixNetwork;
  depixAddress: string;
  splitAddress?: string;
  splitFee?: string;
  expiration: number;
  status: string;
  /** Pix key that receives the payment (the partner's, fictitious). */
  pixKey: string;
  euid?: string;
  endUserTaxNumber?: string;
  endUserFullName?: string;
  payer?: FakePerson;
  paidAt?: number;
  paidAmountInCents?: number;
  bankTxId?: string;
  blockchainTxID?: string;
  customerMessage?: string;
  delayInHours?: number;
  delayUntil?: number;
  rejectionReasons?: string[];
  history: HistoryEntry[];
  /** Next automatic transition. */
  next?: { at: number; status: string; note?: string } | undefined;
  meds: { creationDateReport: number; principalValueInCents: number }[];
}

export interface WithdrawRefund {
  reason: string;
  txId: string;
  initiatedBy?: 'automatic' | 'operator';
  feeInCents: number;
  netAmountInCents: number;
}

export interface WithdrawRec {
  id: string;
  createdAt: number;
  pixKey: string;
  taxNumber?: string;
  euid?: string;
  depositAddress: string;
  depositAmountInCents: number;
  payoutAmountInCents: number;
  expiration: number;
  status: string;
  refundAddress?: string;
  refund?: WithdrawRefund;
  receiverName?: string;
  receiverTaxNumber?: string;
  transferDate?: number;
  centralBankId?: string;
  receiptUrl?: string;
  blockchainTxID?: string;
  fundedAmountInCents?: number;
  history: HistoryEntry[];
  next?: { at: number; status: string; note?: string } | undefined;
}

export interface SimState {
  deposits: Map<string, DepositRec>;
  withdrawals: Map<string, WithdrawRec>;
  /** End users the simulator knows (for /user-info). */
  users: Map<
    string,
    FakePerson & { dailyVolumeInCents: number; maxDailyInCents: number; isBlocked: boolean }
  >;
}

export function emptyState(): SimState {
  return { deposits: new Map(), withdrawals: new Map(), users: new Map() };
}
