import type { Clock, Logger } from '@depix-kit/sdk';
import { isLoopbackHost } from '@depix-kit/sdk';
import type { Rng } from './fixtures.js';
import type { Scenario } from './scenarios.js';

export type WebhookType = 'deposit' | 'withdraw' | 'med';

export interface Registration {
  url: string;
  secret: string;
}

export interface OutboxEntry {
  /** Sent as `X-Webhook-Id`; identical on every attempt. */
  webhookId: string;
  type: WebhookType;
  entityId: string;
  payload: Record<string, unknown>;
  createdAt: number;
  nextAt: number;
  attempts: { at: number; status: number | 'error'; ms: number }[];
  state: 'pending' | 'delivered' | 'failed' | 'dropped';
  /** Simulator note (e.g. "duplicate injected"). */
  note?: string;
}

/** Retry waits from 4 s doubling up to 15 min, for 24 h. [WH][TS] */
export function nextBackoff(attempt: number): number {
  return Math.min(4000 * 2 ** (attempt - 1), 15 * 60_000);
}
const RETRY_WINDOW_MS = 24 * 3600_000;
const RESPONSE_TIMEOUT_MS = 15_000;

/**
 * Outbox that delivers webhooks like the docs describe: POST with
 * `Authorization: Basic <secret>` (verbatim) and `X-Webhook-Id`; only 200/201
 * count; 15 s deadline. Policy and ordering follow the scenario because the
 * docs contradict each other on both.
 */
export class WebhookDispatcher {
  readonly registrations = new Map<WebhookType, Registration>();
  readonly outbox: OutboxEntry[] = [];
  #seq = 0;
  #pumping = false;

  constructor(
    private readonly deps: {
      clock: Clock;
      rng: Rng;
      fetch: typeof fetch;
      logger: Logger;
      scenario: () => Scenario;
      allowHost: (host: string) => boolean;
    },
  ) {}

  register(
    type: WebhookType,
    url: string,
    secret: string,
  ): { ok: true } | { ok: false; error: string } {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return { ok: false, error: 'invalid url' };
    }
    if (!this.deps.allowHost(u.hostname)) {
      return {
        ok: false,
        error: `The simulator only delivers to loopback hosts (got ${u.hostname}). The real API requires public HTTPS URLs.`,
      };
    }
    if (secret.length < 16) return { ok: false, error: 'secret must have at least 16 characters' };
    this.registrations.set(type, { url, secret });
    return { ok: true };
  }

  unregister(type: WebhookType): void {
    this.registrations.delete(type);
  }

  /** Queues an event. Chaos (drop, duplicate, delay) comes from the scenario. */
  enqueue(type: WebhookType, entityId: string, payload: Record<string, unknown>): OutboxEntry {
    const { clock, rng } = this.deps;
    const chaos = this.deps.scenario().webhookChaos ?? {};
    const now = clock.now();
    const delay = chaos.delayMs
      ? chaos.delayMs[0] + rng() * (chaos.delayMs[1] - chaos.delayMs[0])
      : 0;
    const entry: OutboxEntry = {
      webhookId: `simwh-${String(++this.#seq).padStart(6, '0')}`,
      type,
      entityId,
      payload: { webhookType: type, ...payload },
      createdAt: now,
      nextAt: now + delay,
      attempts: [],
      state: 'pending',
    };
    if (chaos.drop && rng() < chaos.drop) {
      entry.state = 'dropped';
      entry.note = 'dropped by scenario (simulates a lost webhook)';
    }
    this.outbox.push(entry);
    if (entry.state === 'pending' && chaos.duplicate && rng() < chaos.duplicate) {
      this.outbox.push({
        ...entry,
        attempts: [],
        nextAt: entry.nextAt + 500 + rng() * 3000,
        note: 'duplicate delivery injected by scenario',
      });
    }
    return entry;
  }

  #blocked(entry: OutboxEntry): boolean {
    if (this.deps.scenario().ordering !== 'per-entity') return false;
    return this.outbox.some(
      (o) =>
        o !== entry &&
        o.state === 'pending' &&
        o.entityId === entry.entityId &&
        o.createdAt < entry.createdAt &&
        o.webhookId !== entry.webhookId,
    );
  }

  /** Delivers every due entry. Safe to call often. */
  async pump(): Promise<number> {
    if (this.#pumping) return 0;
    this.#pumping = true;
    let delivered = 0;
    try {
      const now = this.deps.clock.now();
      const due = this.outbox
        .filter((o) => o.state === 'pending' && o.nextAt <= now)
        .sort((a, b) => a.nextAt - b.nextAt);
      for (const entry of due) {
        // No receiver registered for this type: keep it queued (the demo
        // history waits for the panel to register).
        if (!this.registrations.has(entry.type)) continue;
        if (this.#blocked(entry)) continue;
        if (await this.#deliver(entry)) delivered++;
      }
    } finally {
      this.#pumping = false;
    }
    return delivered;
  }

  async #deliver(entry: OutboxEntry): Promise<boolean> {
    const { clock, logger } = this.deps;
    const reg = this.registrations.get(entry.type);
    const started = clock.now();
    let status: number | 'error' = 'error';
    if (reg) {
      try {
        const res = await this.deps.fetch(reg.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Basic ${reg.secret}`,
            'x-webhook-id': entry.webhookId,
            'user-agent': 'depix-kit-simulator (fictitious)',
            // Simulator-only header (not part of the real API): when the event happened.
            'x-sim-event-at': new Date(entry.createdAt).toISOString(),
          },
          body: JSON.stringify(entry.payload),
          redirect: 'manual',
          signal: AbortSignal.timeout(RESPONSE_TIMEOUT_MS),
        });
        status = res.status;
        await res.body?.cancel();
      } catch (err) {
        logger.debug('sim.webhook.error', { webhookId: entry.webhookId, error: String(err) });
      }
    }
    entry.attempts.push({ at: started, status, ms: clock.now() - started });
    if (status === 200 || status === 201) {
      entry.state = 'delivered';
      return true;
    }
    const policy = this.deps.scenario().webhookPolicy;
    const next = clock.now() + nextBackoff(entry.attempts.length);
    if (policy === 'single-attempt' || next - entry.createdAt > RETRY_WINDOW_MS) {
      entry.state = 'failed';
    } else {
      entry.nextAt = next;
    }
    return false;
  }

  /** Re-queues an entry (control API), keeping its X-Webhook-Id. */
  redeliver(webhookId: string): boolean {
    const e = this.outbox.find((o) => o.webhookId === webhookId);
    if (!e) return false;
    e.state = 'pending';
    e.nextAt = this.deps.clock.now();
    return true;
  }
}

export const defaultAllowHost = (host: string): boolean => isLoopbackHost(host);
