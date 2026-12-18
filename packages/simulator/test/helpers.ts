import {
  createDepixClient,
  createWebhookHandler,
  type DepixClientOptions,
  MemoryDedupeStore,
  type WebhookEvent,
} from '@depix-kit/sdk';
import { FakeClock } from '@depix-kit/sdk/testing';
import { createSimulator, type SimulatorOptions } from '../src/index.js';

export const SECRET = 'sim-webhook-secret-FICTICIO-test';
export const HOOK_BASE = 'http://127.0.0.1:3000/api/webhooks';

/** Simulator + SDK client + in-memory webhook receiver, sharing one fake clock. */
export function setup(
  options: SimulatorOptions & {
    receiverStatus?: () => number;
    client?: Partial<DepixClientOptions>;
  } = {},
) {
  const clock = new FakeClock(Date.UTC(2026, 0, 10, 12));
  const events: { event: WebhookEvent; webhookId: string | undefined }[] = [];
  const rejected: string[] = [];
  const dedupe = new MemoryDedupeStore({ now: () => clock.now() });
  const handler = createWebhookHandler({
    secrets: [SECRET],
    dedupe,
    onEvent: (event, ctx) => {
      events.push({ event, webhookId: ctx.webhookId });
    },
    onRejected: (r) => {
      rejected.push(r);
    },
  });
  const deliveries: { url: string; status: number; webhookId: string | null }[] = [];
  const receiverFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const forced = options.receiverStatus?.();
    if (forced && forced !== 200) {
      deliveries.push({ url: req.url, status: forced, webhookId: req.headers.get('x-webhook-id') });
      return new Response('down', { status: forced });
    }
    const res = await handler(req);
    deliveries.push({
      url: req.url,
      status: res.status,
      webhookId: req.headers.get('x-webhook-id'),
    });
    return res;
  }) as typeof fetch;
  const sim = createSimulator({ clock, fetch: receiverFetch, scenario: 'manual', ...options });
  for (const t of ['deposit', 'withdraw', 'med'] as const)
    sim.registerWebhook(t, `${HOOK_BASE}/${t}`, SECRET);
  const client = createDepixClient({
    baseUrl: 'http://127.0.0.1:4010/api',
    credentials: sim.credentials,
    fetch: sim.fetch,
    clock,
    retry: { random: () => 0.5 },
    ...options.client,
  });
  /** Moves time forward in steps, ticking the simulator. */
  const run = async (ms: number, step = 1000) => {
    for (let t = 0; t < ms; t += step) {
      clock.advance(step);
      await sim.tick();
    }
  };
  const control = async (path: string, body?: unknown) => {
    const res = await sim.app.fetch(
      new Request(`http://127.0.0.1:4010/_sim${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { sim, client, clock, events, rejected, deliveries, run, control };
}

export async function raw(
  sim: ReturnType<typeof createSimulator>,
  path: string,
  init: RequestInit = {},
) {
  const res = await sim.app.fetch(new Request(`http://127.0.0.1:4010${path}`, init));
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  // biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON response shapes
  return { status: res.status, headers: res.headers, text, json: json as Record<string, any> };
}

export async function token(sim: ReturnType<typeof createSimulator>) {
  const r = await raw(sim, '/api/v2/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: sim.credentials.clientId,
      client_secret: sim.credentials.clientSecret,
    }),
  });
  return r.json as { access_token: string; refresh_token: string };
}
