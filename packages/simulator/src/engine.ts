import { type Clock, type DepixNetwork, detectNetwork, type Logger } from '@depix-kit/sdk';
import { DEFAULT_CONFIG, depositForPayout, type SimConfig, withdrawFee } from './config.js';
import {
  createRng,
  fakeAddress,
  fakeBankTxId,
  fakeId,
  fakePerson,
  fakeTxId,
  type Rng,
} from './fixtures.js';
import type { Scenario } from './scenarios.js';
import { type DepositRec, emptyState, type SimState, type WithdrawRec } from './state.js';
import { WebhookDispatcher } from './webhooks.js';

/** ISO 8601 with the Brazilian offset, like the docs' examples. */
export function brIso(ms: number): string {
  const d = new Date(ms - 3 * 3600_000);
  return `${d.toISOString().slice(0, 19)}-03:00`;
}

export interface EngineDeps {
  clock: Clock;
  logger: Logger;
  fetch: typeof fetch;
  seed: number;
  scenario: Scenario;
  config?: Partial<SimConfig>;
  allowWebhookHost: (host: string) => boolean;
}

/**
 * The simulated back office: deposits, withdrawals, MEDs and their
 * lifecycles. Time only moves through the injected clock; `tick()` applies
 * every transition that is due and pumps the webhook outbox.
 */
export class SimEngine {
  state: SimState = emptyState();
  readonly cfg: SimConfig;
  readonly clock: Clock;
  readonly logger: Logger;
  rng: Rng;
  scenario: Scenario;
  readonly webhooks: WebhookDispatcher;
  readonly partnerPixKey = 'recebimentos-parceiro@exemplo.invalid';
  readonly defaultAddress: string;

  constructor(deps: EngineDeps) {
    this.cfg = { ...DEFAULT_CONFIG, ...deps.config };
    this.clock = deps.clock;
    this.logger = deps.logger;
    this.rng = createRng(deps.seed);
    this.scenario = deps.scenario;
    this.defaultAddress = fakeAddress.liquid(createRng(deps.seed + 1));
    this.webhooks = new WebhookDispatcher({
      clock: deps.clock,
      rng: () => this.rng(),
      fetch: deps.fetch,
      logger: deps.logger,
      scenario: () => this.scenario,
      allowHost: deps.allowWebhookHost,
    });
  }

  // ---------- payloads (shape of the documented status objects) ----------

  depositView(d: DepositRec): Record<string, unknown> {
    return {
      qrId: d.id,
      status: d.status,
      valueInCents: d.paidAmountInCents ?? d.amountInCents,
      payerName: d.payer?.name ?? d.endUserFullName ?? '',
      payerTaxNumber: d.payer?.taxNumber ?? d.endUserTaxNumber ?? '',
      payerEUID: d.payer?.euid ?? d.euid ?? '',
      pixKey: d.pixKey,
      expiration: brIso(d.expiration),
      ...(d.bankTxId ? { bankTxId: d.bankTxId } : {}),
      ...(d.blockchainTxID ? { blockchainTxID: d.blockchainTxID } : {}),
      ...(d.customerMessage ? { customerMessage: d.customerMessage } : {}),
      ...(d.delayUntil ? { delayUntil: brIso(d.delayUntil) } : {}),
      ...(d.rejectionReasons?.length ? { rejectionReasons: d.rejectionReasons } : {}),
    };
  }

  withdrawView(w: WithdrawRec): Record<string, unknown> {
    return {
      id: w.id,
      pixKey: w.pixKey,
      status: w.status,
      expiration: brIso(w.expiration),
      depositAddress: w.depositAddress,
      depositAmountInCents: w.depositAmountInCents,
      payoutAmountInCents: w.payoutAmountInCents,
      ...(w.blockchainTxID ? { blockchainTxID: w.blockchainTxID } : {}),
      ...(w.receiptUrl ? { receiptUrl: w.receiptUrl } : {}),
      ...(w.receiverName ? { receiverName: w.receiverName } : {}),
      ...(w.receiverTaxNumber ? { receiverTaxNumber: w.receiverTaxNumber } : {}),
      ...(w.transferDate ? { transferDate: brIso(w.transferDate) } : {}),
      ...(w.centralBankId ? { centralBankId: w.centralBankId } : {}),
      ...(w.refundAddress ? { refundAddress: w.refundAddress } : {}),
      ...(w.refund ? { refund: w.refund } : {}),
    };
  }

  // ---------- status changes ----------

  /**
   * Changes a deposit's status. A webhook is sent on every change except
   * entering `under_bank_review` [ST].
   * @assumption The docs say deposit webhooks fire on "terminal or notable"
   * states without listing them; the simulator sends one on every change.
   */
  setDepositStatus(
    d: DepositRec,
    status: string,
    opts: { note?: string; silent?: boolean } = {},
  ): void {
    d.status = status;
    const silent = opts.silent || status === 'under_bank_review';
    d.history.push({
      at: this.clock.now(),
      status,
      webhook: silent ? 'none' : 'sent',
      ...(opts.note ? { note: opts.note } : {}),
    });
    if (!silent) this.webhooks.enqueue('deposit', d.id, this.depositView(d));
  }

  setWithdrawStatus(
    w: WithdrawRec,
    status: string,
    opts: { note?: string; silent?: boolean } = {},
  ): void {
    w.status = status;
    w.history.push({
      at: this.clock.now(),
      status,
      webhook: opts.silent ? 'none' : 'sent',
      ...(opts.note ? { note: opts.note } : {}),
    });
    if (!opts.silent) this.webhooks.enqueue('withdraw', w.id, this.withdrawView(w));
  }

  // ---------- deposits ----------

  createDeposit(input: {
    amountInCents: number;
    depixAddress?: string;
    depixSplitAddress?: string;
    splitFee?: string;
    euid?: string;
    endUserTaxNumber?: string;
    endUserFullName?: string;
    delayDepixInHours?: number;
    timeout?: number;
  }): DepositRec {
    const now = this.clock.now();
    const address = input.depixAddress ?? this.defaultAddress;
    const d: DepositRec = {
      id: fakeId(this.rng, 'qr'),
      createdAt: now,
      amountInCents: input.amountInCents,
      network: detectNetwork(address) as DepixNetwork,
      depixAddress: address,
      expiration: now + (input.timeout ?? this.cfg.defaultQrTimeoutSec) * 1000,
      status: 'pending',
      pixKey: this.partnerPixKey,
      history: [{ at: now, status: 'pending', webhook: 'none', note: 'QR created' }],
      meds: [],
      ...(input.depixSplitAddress ? { splitAddress: input.depixSplitAddress } : {}),
      ...(input.splitFee ? { splitFee: input.splitFee } : {}),
      ...(input.euid ? { euid: input.euid } : {}),
      ...(input.endUserTaxNumber ? { endUserTaxNumber: input.endUserTaxNumber } : {}),
      ...(input.endUserFullName ? { endUserFullName: input.endUserFullName } : {}),
      ...(input.delayDepixInHours ? { delayInHours: input.delayDepixInHours } : {}),
    };
    if (this.scenario.autoPayAfterMs !== undefined) {
      d.next = {
        at: now + this.scenario.autoPayAfterMs,
        status: '__pay__',
        note: 'auto-paid by scenario',
      };
    }
    this.state.deposits.set(d.id, d);
    return d;
  }

  /** The payer pays the QR (control API or auto-pay). */
  payDeposit(d: DepositRec, opts: { amountInCents?: number; customerMessage?: string } = {}): void {
    if (d.status !== 'pending') throw new Error(`deposit ${d.id} is ${d.status}, not pending`);
    const now = this.clock.now();
    d.payer = fakePerson(this.rng);
    if (d.endUserTaxNumber) d.payer.taxNumber = d.endUserTaxNumber;
    if (d.endUserFullName) d.payer.name = d.endUserFullName;
    d.paidAt = now;
    d.paidAmountInCents = opts.amountInCents ?? d.amountInCents;
    d.bankTxId = fakeBankTxId(this.rng);
    if (opts.customerMessage) d.customerMessage = opts.customerMessage;
    const flow = this.scenario.depositFlow ?? 'normal';
    const fee = this.cfg.depositFeeCents[d.network];
    if (d.paidAmountInCents <= fee) {
      this.setDepositStatus(d, 'no_depix_to_send', { note: 'amount at or below the deposit fee' });
      return;
    }
    if (flow === 'under-bank-review') {
      this.setDepositStatus(d, 'under_bank_review', {
        note: 'bank precautionary block (no webhook on entry)',
      });
      d.next = {
        at: now + this.cfg.stepMs * 5,
        status: 'approved',
        note: 'bank released the funds',
      };
      return;
    }
    if (flow === 'unknown-status') {
      this.setDepositStatus(d, 'unknown', { note: 'status could not be read' });
      d.next = { at: now + this.cfg.stepMs * 3, status: 'approved' };
      return;
    }
    if (flow === 'will-refund') {
      d.rejectionReasons = ['HIGH_VELOCITY'];
      this.setDepositStatus(d, 'under_review');
      d.next = { at: now + this.cfg.stepMs, status: 'will_refund' };
      return;
    }
    this.setDepositStatus(d, 'under_review', { note: 'payment received' });
    if (d.delayInHours) {
      d.delayUntil = now + d.delayInHours * 3600_000;
      d.next = { at: now + this.cfg.stepMs, status: 'delayed' };
    } else {
      d.next = { at: now + this.cfg.stepMs, status: 'approved' };
    }
  }

  /** A MED (Pix refund claim) is opened against a paid deposit. */
  openMed(d: DepositRec, principalValueInCents?: number): void {
    if (!d.paidAt || !d.payer || !d.bankTxId) throw new Error(`deposit ${d.id} was not paid`);
    const now = this.clock.now();
    const principal = principalValueInCents ?? d.paidAmountInCents ?? d.amountInCents;
    d.meds.push({ creationDateReport: now, principalValueInCents: principal });
    this.webhooks.enqueue('med', d.id, {
      qrId: d.id,
      bankTxId: d.bankTxId,
      ...(d.blockchainTxID ? { blockchainTxID: d.blockchainTxID } : {}),
      creationDateReport: brIso(now),
      euid: d.payer.euid,
      name: d.payer.name,
      partnerId: this.cfg.partnerId,
      principalValueInCents: principal,
      taxNumber: d.payer.taxNumber,
    });
    d.next = {
      at: now + this.cfg.stepMs * 5,
      status: 'refunded',
      note: 'reversed via MED (simulated outcome)',
    };
  }

  #advanceDeposit(d: DepositRec, now: number): void {
    if (d.status === 'pending' && d.expiration <= now && d.next?.status !== '__pay__') {
      d.next = undefined;
      this.setDepositStatus(d, 'expired');
      return;
    }
    const n = d.next;
    if (!n || n.at > now) return;
    d.next = undefined;
    if (n.status === '__pay__') {
      if (d.expiration <= now) {
        this.setDepositStatus(d, 'expired');
        return;
      }
      this.payDeposit(d);
      return;
    }
    if (n.status === 'delayed') {
      this.setDepositStatus(d, 'delayed', { note: `held until delayUntil (${d.delayInHours} h)` });
      d.next = { at: d.delayUntil ?? now, status: 'approved' };
      return;
    }
    this.setDepositStatus(d, n.status, n.note ? { note: n.note } : {});
    if (n.status === 'approved') d.next = { at: now + this.cfg.stepMs, status: 'depix_sent' };
    if (n.status === 'will_refund') d.next = { at: now + this.cfg.stepMs * 2, status: 'refunded' };
    if (n.status === 'depix_sent') {
      d.blockchainTxID = fakeTxId(this.rng);
      const med = this.scenario.medProbability ?? 0;
      if (med > 0 && this.rng() < med) {
        d.next = { at: now + this.cfg.stepMs * 3, status: '__med__' };
      }
    }
    if (n.status === '__med__') return;
  }

  // ---------- withdrawals ----------

  createWithdraw(input: {
    pixKey: string;
    depositAmountInCents?: number;
    payoutAmountInCents?: number;
    taxNumber?: string;
    euid?: string;
    refundAddress?: string;
    timeout?: number;
  }): WithdrawRec {
    const now = this.clock.now();
    const deposit =
      input.depositAmountInCents ?? depositForPayout(input.payoutAmountInCents ?? 0, this.cfg);
    const payout = input.payoutAmountInCents ?? deposit - withdrawFee(deposit, this.cfg);
    const w: WithdrawRec = {
      id: fakeId(this.rng, 'wd'),
      createdAt: now,
      pixKey: input.pixKey,
      depositAddress: fakeAddress.liquidConfidential(this.rng),
      depositAmountInCents: deposit,
      payoutAmountInCents: payout,
      expiration: now + (input.timeout ?? this.cfg.withdrawDefaultTimeoutSec) * 1000,
      status: 'unsent',
      history: [
        {
          at: now,
          status: 'unsent',
          webhook: 'none',
          note: 'withdrawal created, waiting for DePix',
        },
      ],
      ...(input.taxNumber ? { taxNumber: input.taxNumber } : {}),
      ...(input.euid ? { euid: input.euid } : {}),
      ...(input.refundAddress ? { refundAddress: input.refundAddress } : {}),
    };
    if (this.scenario.autoFundAfterMs !== undefined) {
      w.next = {
        at: now + this.scenario.autoFundAfterMs,
        status: '__fund__',
        note: 'auto-funded by scenario',
      };
    }
    this.state.withdrawals.set(w.id, w);
    return w;
  }

  /**
   * DePix arrives at the withdrawal's deposit address. Within ±5% the payout
   * is recalculated; beyond it the deposit is ignored and, with a refund
   * address, returned in full without a webhook [WH][LIM].
   */
  fundWithdraw(w: WithdrawRec, amountInCents?: number): 'accepted' | 'ignored' {
    const now = this.clock.now();
    const amount = amountInCents ?? w.depositAmountInCents;
    w.fundedAmountInCents = amount;
    if (
      Math.abs(amount - w.depositAmountInCents) >
      w.depositAmountInCents * this.cfg.fundingTolerance
    ) {
      w.history.push({
        at: now,
        status: w.status,
        webhook: 'none',
        note: `funding of ${amount} ignored (beyond 5%)`,
      });
      if (w.refundAddress) {
        w.refund = {
          reason: 'deposit_dropped',
          txId: fakeTxId(this.rng),
          initiatedBy: 'automatic',
          feeInCents: 0,
          netAmountInCents: amount,
        };
        this.setWithdrawStatus(w, 'refunded', {
          silent: true,
          note: 'mismatched DePix returned in full (no webhook)',
        });
      }
      return 'ignored';
    }
    if (amount !== w.depositAmountInCents) {
      w.depositAmountInCents = amount;
      w.payoutAmountInCents = amount - withdrawFee(amount, this.cfg);
    }
    w.blockchainTxID = fakeTxId(this.rng);
    this.setWithdrawStatus(w, 'sending');
    const flow = this.scenario.withdrawFlow ?? 'normal';
    w.next = { at: now + this.cfg.stepMs, status: flow === 'error-then-sent' ? 'error' : 'sent' };
    return 'accepted';
  }

  /** The receiver sends the Pix back. */
  returnWithdraw(w: WithdrawRec): void {
    this.setWithdrawStatus(w, 'returned', { note: 'receiver returned the Pix' });
    if (w.refundAddress) {
      w.next = { at: this.clock.now() + this.cfg.stepMs * 2, status: 'refunded' };
    }
  }

  #advanceWithdraw(w: WithdrawRec, now: number): void {
    const n = w.next;
    if (!n || n.at > now) return;
    w.next = undefined;
    if (n.status === '__fund__') {
      if (w.status === 'unsent') this.fundWithdraw(w);
      return;
    }
    if (n.status === 'sent') {
      const receiver = fakePerson(this.rng);
      w.receiverName = receiver.name;
      w.receiverTaxNumber = `***.${(w.taxNumber ?? receiver.taxNumber).slice(3, 6)}.${(w.taxNumber ?? receiver.taxNumber).slice(6, 9)}-**`;
      w.transferDate = now;
      w.centralBankId = `SIMFAKE-E${w.id.slice(-20)}`;
      w.receiptUrl = `http://127.0.0.1/_sim/receipts/${w.id}`;
      this.setWithdrawStatus(w, 'sent');
      if (this.scenario.withdrawFlow === 'returned')
        w.next = { at: now + this.cfg.stepMs * 3, status: '__return__' };
      return;
    }
    if (n.status === '__return__') {
      this.returnWithdraw(w);
      return;
    }
    if (n.status === 'error') {
      this.setWithdrawStatus(w, 'error', {
        note: 'payout failed; the team retries with the same id',
      });
      w.next = { at: now + this.cfg.stepMs * 2, status: 'sending' };
      return;
    }
    if (n.status === 'sending') {
      this.setWithdrawStatus(w, 'sending', { note: 'retried by the team (same id)' });
      w.next = { at: now + this.cfg.stepMs, status: 'sent' };
      return;
    }
    if (n.status === 'refunded') {
      const fee = 0;
      w.refund = {
        reason: 'processor_failure',
        txId: fakeTxId(this.rng),
        initiatedBy: 'automatic',
        feeInCents: fee,
        netAmountInCents: (w.fundedAmountInCents ?? w.depositAmountInCents) - fee,
      };
      this.setWithdrawStatus(w, 'refunded', {
        note: 'DePix returned to the refund address on Liquid',
      });
      return;
    }
    this.setWithdrawStatus(w, n.status, n.note ? { note: n.note } : {});
  }

  /** Applies due transitions and pumps the webhook outbox. */
  async tick(): Promise<void> {
    this.advanceLifecycle();
    await this.webhooks.pump();
  }

  /** Applies due transitions without delivering webhooks. */
  advanceLifecycle(): void {
    const now = this.clock.now();
    for (const d of this.state.deposits.values()) {
      if (d.next?.status === '__med__' && d.next.at <= now) {
        d.next = undefined;
        this.openMed(d);
        continue;
      }
      this.#advanceDeposit(d, now);
    }
    for (const w of this.state.withdrawals.values()) this.#advanceWithdraw(w, now);
  }

  reset(seed: number): void {
    this.state = emptyState();
    this.rng = createRng(seed);
    this.webhooks.outbox.length = 0;
  }
}
