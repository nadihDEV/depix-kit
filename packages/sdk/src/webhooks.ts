import {
  DepositWebhookSchema,
  MedWebhookSchema,
  type WebhookEvent,
  type WebhookType,
  WithdrawWebhookSchema,
} from './schemas/webhooks.js';
import { cite } from './sources.js';

/**
 * Facts about webhook delivery the code relies on. There is no signature or
 * HMAC: [removido] sends the secret you registered, verbatim, after `Basic `.
 */
export const WEBHOOK_RULES = {
  auth: cite(['WH', 'WHD', 'TS'], {
    assumption:
      'Without a signature, the body integrity cannot be proven; treat webhooks as signals and confirm with GET.',
  }),
  deliveredStatuses: cite(['WH', 'TS']),
  responseDeadlineMs: 15_000,
  retries: cite(['WH', 'TS', 'WHD', 'WHW', 'WHM'], {
    conflict:
      'Guides say failed deliveries are retried for 24h (4s→15min backoff); the webhook endpoint specs say they are not retried.',
  }),
} as const;

/** Remembers processed `X-Webhook-Id`s. Use a shared store in multi-instance setups. */
export interface DedupeStore {
  /** Returns true when the key was already seen; records it otherwise. */
  seen(key: string): Promise<boolean>;
}

/**
 * In-memory dedupe with a TTL. The default TTL (48 h) is twice the documented
 * 24 h retry window.
 */
export class MemoryDedupeStore implements DedupeStore {
  readonly #ttlMs: number;
  readonly #max: number;
  readonly #now: () => number;
  readonly #seen = new Map<string, number>();
  constructor(options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {}) {
    this.#ttlMs = options.ttlMs ?? 48 * 3600_000;
    this.#max = options.maxEntries ?? 100_000;
    this.#now = options.now ?? Date.now;
  }
  async seen(key: string): Promise<boolean> {
    const now = this.#now();
    const at = this.#seen.get(key);
    if (at !== undefined && now - at < this.#ttlMs) return true;
    this.#seen.delete(key);
    this.#seen.set(key, now);
    if (this.#seen.size > this.#max) {
      const oldest = this.#seen.keys().next().value;
      if (oldest !== undefined) this.#seen.delete(oldest);
    }
    return false;
  }
}

export type WebhookFailure =
  | 'missing_auth'
  | 'bad_scheme'
  | 'bad_secret'
  | 'invalid_json'
  | 'schema_mismatch'
  | 'type_mismatch';

export type WebhookVerification =
  | {
      ok: true;
      event: WebhookEvent;
      /** `X-Webhook-Id`, identical on every attempt of the same webhook. */
      webhookId: string | undefined;
      /** True when this `X-Webhook-Id` was already processed: reply 200 and do nothing. */
      duplicate: boolean;
    }
  | { ok: false; reason: WebhookFailure; detail?: string };

export interface VerifyWebhookInput {
  /** Expected event type for the URL that received it, if one URL per type. */
  type?: WebhookType;
  headers: Headers | Record<string, string | undefined>;
  /** The raw request body, as text. */
  rawBody: string;
  /** Accepted secrets. Several are allowed to rotate without downtime. */
  secrets: readonly string[];
  dedupe?: DedupeStore;
}

function header(headers: VerifyWebhookInput['headers'], name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

const encoder = new TextEncoder();

/** Constant-time comparison: hashes both sides so length does not leak either. */
export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= (va[i] as number) ^ (vb[i] as number);
  return diff === 0;
}

const SCHEMAS = {
  deposit: DepositWebhookSchema,
  withdraw: WithdrawWebhookSchema,
  med: MedWebhookSchema,
} as const;

function entityId(event: WebhookEvent): string {
  return event.webhookType === 'withdraw' ? event.id : event.qrId;
}

/**
 * Authenticates and parses an incoming webhook.
 *
 * The `Authorization` header is `Basic <secret>` with the secret sent verbatim
 * (not base64 `user:pass`), so a standard Basic-auth parser would fail. The
 * secret is compared in constant time. Duplicates are detected by
 * `X-Webhook-Id`.
 * @see https://docs.eulen.app/-webhooks-849106m0
 */
export async function verifyWebhook(input: VerifyWebhookInput): Promise<WebhookVerification> {
  const auth = header(input.headers, 'authorization');
  if (!auth) return { ok: false, reason: 'missing_auth' };
  const m = /^Basic (.+)$/s.exec(auth);
  if (!m?.[1]) return { ok: false, reason: 'bad_scheme' };
  const presented = m[1];
  let match = false;
  for (const secret of input.secrets) {
    // Evaluate every secret so timing does not reveal which one matched.
    if (await timingSafeEqualString(presented, secret)) match = true;
  }
  if (!match) return { ok: false, reason: 'bad_secret' };

  let json: unknown;
  try {
    json = JSON.parse(input.rawBody);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  const type = (json as { webhookType?: unknown } | null)?.webhookType;
  if (type !== 'deposit' && type !== 'withdraw' && type !== 'med') {
    return { ok: false, reason: 'schema_mismatch', detail: 'unknown or missing webhookType' };
  }
  if (input.type && input.type !== type) {
    return { ok: false, reason: 'type_mismatch', detail: `expected ${input.type}, got ${type}` };
  }
  const parsed = SCHEMAS[type].safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'schema_mismatch',
      detail: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    };
  }
  const event = parsed.data as WebhookEvent;
  const webhookId = header(input.headers, 'x-webhook-id');
  const duplicate =
    webhookId !== undefined && input.dedupe
      ? await input.dedupe.seen(`${type}:${entityId(event)}:${webhookId}`)
      : false;
  return { ok: true, event, webhookId, duplicate };
}

export interface WebhookHandlerOptions extends Omit<VerifyWebhookInput, 'headers' | 'rawBody'> {
  /** Called for each new (non-duplicate) event. Keep it fast: the sender waits at most 15 s. */
  onEvent(event: WebhookEvent, ctx: { webhookId: string | undefined }): void | Promise<void>;
  /** Called when a delivery is refused (no body content is passed). */
  onRejected?(reason: WebhookFailure, detail?: string): void | Promise<void>;
}

/**
 * Web-standard handler (`Request` → `Response`) for Next.js route handlers,
 * Hono, Deno or Workers. Replies 200 (only 200/201 count as delivered; 202 and
 * 204 are failures) and 401/400 on refusals.
 */
export function createWebhookHandler(
  options: WebhookHandlerOptions,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const result = await verifyWebhook({
      ...options,
      headers: req.headers,
      rawBody: await req.text(),
    });
    if (!result.ok) {
      await options.onRejected?.(result.reason, result.detail);
      const status =
        result.reason === 'missing_auth' ||
        result.reason === 'bad_scheme' ||
        result.reason === 'bad_secret'
          ? 401
          : 400;
      return new Response(JSON.stringify({ ok: false, reason: result.reason }), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (!result.duplicate) await options.onEvent(result.event, { webhookId: result.webhookId });
    return new Response(JSON.stringify({ ok: true, duplicate: result.duplicate }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}
