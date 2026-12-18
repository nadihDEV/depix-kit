import { z } from 'zod';
import { cite } from '../sources.js';
import { DepositStatusObjSchema } from './deposit.js';
import { WithdrawStatusObjSchema } from './withdraw.js';

/**
 * Deposit webhook: the deposit status fields plus `webhookType: "deposit"`.
 * @see https://docs.eulen.app/deposit-webhook-41554698e0
 */
export const DepositWebhookSchema = DepositStatusObjSchema.extend({
  webhookType: z.literal('deposit'),
}).meta(cite(['WHD', 'WH']));
export type DepositWebhook = z.output<typeof DepositWebhookSchema>;

/**
 * Withdraw webhook: the withdrawal status fields plus `webhookType: "withdraw"`.
 * @see https://docs.eulen.app/withdraw-webhook-41554699e0
 */
export const WithdrawWebhookSchema = WithdrawStatusObjSchema.extend({
  webhookType: z.literal('withdraw'),
}).meta(cite(['WHW', 'WH']));
export type WithdrawWebhook = z.output<typeof WithdrawWebhookSchema>;

/**
 * MED webhook: a Pix refund claim (Mecanismo Especial de Devolução) was opened
 * against a deposit. The docs describe only this opening event; the MED
 * lifecycle and its outcome are not documented.
 * `principalValueInCents` is "not always the amount in dispute".
 * @see https://docs.eulen.app/med-webhook-41554700e0
 */
export const MedWebhookSchema = z
  .looseObject({
    webhookType: z.literal('med'),
    qrId: z.string().min(1),
    bankTxId: z.string(),
    blockchainTxID: z.string().nullish(),
    creationDateReport: z.string(),
    euid: z.string(),
    name: z.string(),
    partnerId: z.string(),
    principalValueInCents: z.int(),
    taxNumber: z.string(),
  })
  .meta(
    cite(['WHM', 'WH', 'GL'], {
      assumption: 'No MED lifecycle events beyond this one are documented.',
    }),
  );
export type MedWebhook = z.output<typeof MedWebhookSchema>;

export const WebhookEventSchema = z
  .discriminatedUnion('webhookType', [
    DepositWebhookSchema,
    WithdrawWebhookSchema,
    MedWebhookSchema,
  ])
  .meta(cite(['WH']));
export type WebhookEvent = z.output<typeof WebhookEventSchema>;
export type WebhookType = WebhookEvent['webhookType'];
