import { z } from 'zod';
import { cite } from '../sources.js';
import { envelope } from './common.js';

/** Claims of the access token, as echoed by `GET /ping`. */
export const JwtClaimsSchema = z
  .looseObject({
    jti: z.string(),
    sub: z.string(),
    exp: z.int(),
    iat: z.int(),
    scope: z.array(z.string()),
    typ: z.string(),
    alg: z.string(),
    env: z.string(),
  })
  .meta(
    cite(['PING', 'SCH_JWT', 'AUTH'], {
      conflict: '`env` is "production" on some pages and "prod" on others.',
    }),
  );

export const PingResponseSchema = envelope(
  z.looseObject({ msg: z.string(), claims_for_token_debug: JwtClaimsSchema }).meta(cite(['PING'])),
);
export type PingResult = z.output<typeof PingResponseSchema>['response'];

/** Payer daily limits from `GET /user-info`. Withdrawals are not counted here. */
export const UserInfoSchema = z
  .looseObject({
    dailyVolumeInCents: z.int().min(0),
    maxDailyInCents: z.int().min(0),
    isBlocked: z.boolean(),
    dailyLimitResetTime: z.string(),
  })
  .meta(cite(['UI', 'LIM']));
export type UserInfo = z.output<typeof UserInfoSchema>;
export const UserInfoResponseSchema = envelope(UserInfoSchema);

/** Body returned by `POST /api/v2/auth/login` and `/refresh`. */
export const TokenResponseSchema = z
  .looseObject({
    access_token: z.string().min(1),
    token_type: z.string(),
    expires_in: z.number().positive(),
    refresh_token: z.string().min(1),
    refresh_expires_in: z.number().positive(),
    scope: z.array(z.string()),
  })
  .meta(cite(['AUTH']));
export type TokenResponse = z.output<typeof TokenResponseSchema>;
