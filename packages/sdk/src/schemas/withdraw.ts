import { z } from 'zod';
import { cite } from '../sources.js';
import { envelope, TaxNumberSchema } from './common.js';
import { RefundReasonSchema, WithdrawStatusSchema } from './statuses.js';

const amount = z.int().min(200).max(600_000);

const WithdrawBase = z.strictObject({
  pixKey: z.string().min(1),
  depositAmountInCents: amount.optional(),
  payoutAmountInCents: amount.optional(),
  taxNumber: TaxNumberSchema.optional(),
  euid: z.string().min(1).optional(),
  refundAddress: z
    .string()
    .min(1)
    .max(128)
    .regex(/^\S+$/, 'refundAddress must not contain spaces')
    .optional(),
  timeout: z.int().min(1200).max(86_400).optional(),
});

/**
 * Request body of `POST /withdraw`. Exactly one amount; at least one of
 * `taxNumber`/`euid`. Note: the official example sends both amounts, which the
 * docs' own rule forbids; this SDK follows the rule.
 * @see https://docs.eulen.app/withdraw-25979382e0
 */
export const WithdrawRequestSchema = WithdrawBase.refine(
  (r) => (r.depositAmountInCents === undefined) !== (r.payoutAmountInCents === undefined),
  {
    message: 'send exactly one of depositAmountInCents or payoutAmountInCents',
    path: ['depositAmountInCents'],
  },
)
  .refine((r) => r.taxNumber !== undefined || r.euid !== undefined, {
    message: 'send taxNumber and/or euid to identify the Pix key owner',
    path: ['taxNumber'],
  })
  .meta(
    cite(['WD', 'QS', 'CL'], {
      conflict: 'The docs example sends both amounts; the rule says exactly one.',
    }),
  );

/** Typed so the compiler enforces "exactly one amount". */
export type WithdrawRequest = Omit<
  z.input<typeof WithdrawBase>,
  'depositAmountInCents' | 'payoutAmountInCents'
> &
  (
    | { depositAmountInCents: number; payoutAmountInCents?: never }
    | { payoutAmountInCents: number; depositAmountInCents?: never }
  );

/** `response` of `POST /withdraw`. Fund it by sending DePix (Liquid) to `depositAddress`. */
export const WithdrawCreatedSchema = z
  .looseObject({
    withdrawalId: z.string().min(1),
    depositAddress: z.string().min(1),
    depositAmountInCents: z.int(),
    payoutAmountInCents: z.int(),
  })
  .meta(cite(['WD']));
export type WithdrawCreated = z.output<typeof WithdrawCreatedSchema>;
export const WithdrawCreatedResponseSchema = envelope(WithdrawCreatedSchema);

/** Present once a return of the DePix was recorded as sent. */
export const WithdrawRefundSchema = z
  .looseObject({
    reason: RefundReasonSchema,
    txId: z.string(),
    initiatedBy: z.string().optional(),
    feeInCents: z.int(),
    netAmountInCents: z.int(),
  })
  .meta(cite(['SCH_WITHDRAW_STATUS', 'CL']));

/**
 * `response` of `GET /withdraw-status`, also the body of the withdraw webhook.
 * @see https://docs.eulen.app/withdrawstatusobj-11843344d0
 */
export const WithdrawStatusObjSchema = z
  .looseObject({
    id: z.string().min(1),
    pixKey: z.string(),
    status: WithdrawStatusSchema,
    expiration: z.string(),
    depositAddress: z.string(),
    depositAmountInCents: z.int(),
    payoutAmountInCents: z.int(),
    blockchainTxID: z.string().nullish(),
    receiptUrl: z.string().nullish(),
    receiverName: z.string().nullish(),
    receiverTaxNumber: z.string().nullish(),
    transferDate: z.string().nullish(),
    centralBankId: z.string().nullish(),
    refundAddress: z.string().nullish(),
    refund: WithdrawRefundSchema.optional(),
  })
  .meta(cite(['WST', 'SCH_WITHDRAW_STATUS']));
export type WithdrawStatusObj = z.output<typeof WithdrawStatusObjSchema>;
export const WithdrawStatusResponseSchema = envelope(WithdrawStatusObjSchema);
