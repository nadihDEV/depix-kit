import { z } from 'zod';
import { cite } from '../sources.js';
import { envelope, TaxNumberSchema } from './common.js';
import { DepositStatusSchema, RejectionReasonSchema } from './statuses.js';

/** `splitFee`: string ending in `%`, dot or comma decimal, max 2 decimals, > 0% and <= 20%. */
export const SplitFeeSchema = z
  .string()
  .regex(/^\d{1,2}([.,]\d{1,2})?%$/, 'splitFee must look like "2.5%" or "2,5%"')
  .refine((v) => {
    const n = Number(v.replace(',', '.').replace('%', ''));
    return n > 0 && n <= 20;
  }, 'splitFee must be greater than 0% and at most 20%')
  .meta(cite(['DEP', 'LIM']));

/**
 * Request body of `POST /deposit`.
 * @see https://docs.eulen.app/deposit-pix-depix-12532107e0
 */
export const DepositRequestSchema = z
  .strictObject({
    amountInCents: z.int().min(1).max(10_000_000),
    depixAddress: z.string().min(1).optional(),
    depixSplitAddress: z.string().min(1).optional(),
    splitFee: SplitFeeSchema.optional(),
    euid: z.string().min(1).optional(),
    endUserFullName: z.string().min(1).optional(),
    endUserTaxNumber: TaxNumberSchema.optional(),
    whitelist: z.boolean().optional(),
    delayDepixInHours: z.int().min(1).max(720).optional(),
    merchantId: z.string().min(1).optional(),
    timeout: z.int().min(1200).max(86_400).optional(),
  })
  .refine((r) => (r.splitFee === undefined) === (r.depixSplitAddress === undefined), {
    message: 'splitFee and depixSplitAddress must be sent together',
    path: ['splitFee'],
  })
  .refine((r) => !r.depixSplitAddress || r.depixSplitAddress !== r.depixAddress, {
    message: 'depixSplitAddress must be different from depixAddress',
    path: ['depixSplitAddress'],
  })
  .meta(
    cite(['DEP', 'QRD', 'LIM'], {
      assumption:
        'The docs require depixSplitAddress whenever splitFee is sent; requiring splitFee when only an address is sent follows SPLIT_FEE_REQUIRED.',
    }),
  );
export type DepositRequest = z.input<typeof DepositRequestSchema>;

/** `response` of `POST /deposit`. `qrImageUrl` may be an empty string. */
export const DepositCreatedSchema = z
  .looseObject({
    id: z.string().min(1),
    qrCopyPaste: z.string().min(1),
    qrImageUrl: z.string(),
    delayInHours: z.int().optional(),
  })
  .meta(cite(['DEP']));
export type DepositCreated = z.output<typeof DepositCreatedSchema>;
export const DepositCreatedResponseSchema = envelope(DepositCreatedSchema);

/**
 * `response` of `GET /deposit-status`, also the body of the deposit webhook.
 * `valueInCents` is the gross BRL paid, not the DePix credited.
 * `customerMessage` is untrusted payer text: escape it before display.
 * @see https://docs.eulen.app/depositstatusobj-4663203d0
 */
export const DepositStatusObjSchema = z
  .looseObject({
    qrId: z.string().min(1),
    status: DepositStatusSchema,
    valueInCents: z.int(),
    payerName: z.string(),
    payerTaxNumber: z.string(),
    payerEUID: z.string(),
    pixKey: z.string(),
    expiration: z.string(),
    bankTxId: z.string().nullish(),
    blockchainTxID: z.string().nullish(),
    customerMessage: z.string().nullish(),
    delayUntil: z.string().nullish(),
    rejectionReasons: z.array(RejectionReasonSchema).optional(),
  })
  .meta(
    cite(['DST', 'SCH_DEPOSIT_STATUS', 'WH'], {
      assumption:
        'Optional fields are accepted as null too: the webhook example sends "delayUntil": null although the schema marks nothing nullable.',
    }),
  );
export type DepositStatusObj = z.output<typeof DepositStatusObjSchema>;
export const DepositStatusResponseSchema = envelope(DepositStatusObjSchema);

/** One row of `GET /deposits`. `bankTxId` is null until the Pix is paid. */
export const DepositListItemSchema = z
  .looseObject({
    qrId: z.string().min(1),
    status: DepositStatusSchema,
    bankTxId: z.string().nullable(),
  })
  .meta(cite(['DEPS']));
export type DepositListItem = z.output<typeof DepositListItemSchema>;
export const DepositListResponseSchema = envelope(z.array(DepositListItemSchema), cite(['DEPS']));

/** `GET /deposits` returns at most this many rows per query, with no pagination. */
export const DEPOSITS_PAGE_CAP = 200;
