import { z } from 'zod';
import { cite } from '../sources.js';
import { openEnum } from './open-enum.js';

/** `messageCode` values documented so far. The list is append-only. */
export const MESSAGE_CODES = [
  'DEPOSIT_ADDRESS_NETWORK_UNKNOWN',
  'INVALID_DEPOSIT_ADDRESS',
  'INVALID_SPLIT_ADDRESS',
  'SPLIT_ADDRESS_NETWORK_MISMATCH',
  'NETWORK_WALLET_UNAVAILABLE',
  'SPLIT_ADDRESS_REQUIRED',
  'SPLIT_FEE_REQUIRED',
  'SPLIT_ADDRESS_CONFLICT',
  'SPLIT_PORTION_TOO_LARGE',
  'PERMISSION_NOT_ENABLED',
  'MISSING_PARAMETER',
  'INVALID_PARAMETER',
  'CONFLICTING_PARAMETERS',
  'IDENTIFICATION_REQUIRED',
  'NO_BANKING_NODE_AVAILABLE',
  'END_USER_NOT_FOUND',
  'DEPOSIT_NOT_FOUND',
  'WITHDRAW_NOT_FOUND',
  'DEPOSIT_DAILY_LIMIT_REACHED',
  'END_USER_DEPOSIT_DAILY_LIMIT_REACHED',
  'END_USER_DEPOSIT_PER_TX_LIMIT_REACHED',
  'MERCHANT_TIER_PER_TX_CAP_EXCEEDED',
  'MERCHANT_TIER_DAILY_CAP_REACHED',
  'MERCHANT_SUSPENDED',
  'BLOCKED_USER',
  'BLOCKED_MERCHANT',
  'INTERNAL_ERROR',
] as const;

/** `denialCode` values, only on `POST /deposit` and `POST /withdraw` refusals. */
export const DENIAL_CODES = ['BLOCKED_USER', 'BLOCKED_MERCHANT', 'COMPLIANCE_BLOCKED'] as const;

/** Error object inside the standard envelope. */
export const ErrorObjSchema = z
  .looseObject({
    errorMessage: z.string().optional(),
    messageCode: openEnum(MESSAGE_CODES, cite(['ERR', 'LIM', 'CL'])).optional(),
    denialCode: openEnum(DENIAL_CODES, cite(['ERR'])).optional(),
    denialMessage: z.string().optional(),
    statusCode: z.int().optional(),
  })
  .meta(cite(['ERR', 'SCH_ERROR']));
export type ErrorObj = z.output<typeof ErrorObjSchema>;

/** Standard error envelope: `{ response: {...}, async: false }`. */
export const ErrorEnvelopeSchema = z.looseObject({ response: ErrorObjSchema }).meta(cite(['ERR']));

/** Flat body used for 401, 403 and 429 under /api: `{ errorMessage }`. */
export const FlatErrorSchema = z
  .looseObject({ errorMessage: z.string() })
  .meta(cite(['ERR', 'TS']));

/** Auth endpoints body: `{ error, errorMessage }`. */
export const AuthErrorSchema = z
  .looseObject({ error: z.string(), errorMessage: z.string().optional() })
  .meta(cite(['AUTH']));
