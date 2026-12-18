/**
 * @depix-kit/simulator — local simulator of the Pix2DePix API (unofficial).
 *
 * Reproduces the documented endpoints, errors and webhooks with fictitious
 * data. It never calls the real API. Undocumented behavior is configurable
 * and marked as an assumption (see `CONFIG_SOURCES`).
 * @packageDocumentation
 */
import { type Logger, noopLogger } from '@depix-kit/sdk';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import { SimAuth } from './auth.js';
import { type AdvanceableClock, ShiftedClock, SimClock } from './clock.js';
import type { SimConfig } from './config.js';
import { SimEngine } from './engine.js';
import { getScenario } from './scenarios.js';
import { seedDemo, seedOverflow } from './seed.js';
import { defaultAllowHost, type WebhookType } from './webhooks.js';

export * from './config.js';
export { brIso, SimEngine } from './engine.js';
export * from './fixtures.js';
export { DOCUMENTED_LIMITS, LIMITS_SOURCE } from './rate-limit.js';
export * from './scenarios.js';
export type * from './state.js';
export { nextBackoff, type OutboxEntry, type WebhookType } from './webhooks.js';
export { type AdvanceableClock, ShiftedClock, SimClock };

export interface SimulatorOptions {
  /** Scenario name (see `SCENARIOS`). Default `happy`. */
  scenario?: string;
  /** PRNG seed for reproducible data and faults. Default 42. */
  seed?: number;
  /** Clock. Default: real time. Tests pass the SDK's `FakeClock`. */
  clock?: AdvanceableClock;
  /** Used to deliver webhooks. Tests can route them in memory. */
  fetch?: typeof fetch;
  logger?: Logger;
  /** Apply the scenario's wall-clock latency (dev server only). */
  latency?: boolean;
  config?: Partial<SimConfig>;
  /** Hosts webhooks may be delivered to. Default: loopback only. */
  allowWebhookHost?: (host: string) => boolean;
}

export interface Simulator {
  app: Hono;
  engine: SimEngine;
  /** Handles a request in memory (no port): pass it to the SDK as `fetch`. */
  fetch: typeof fetch;
  /** Applies due transitions and delivers due webhooks. */
  tick(): Promise<void>;
  registerWebhook(type: WebhookType, url: string, secret: string): void;
  credentials: SimConfig['credentials'];
}

/** Creates a simulator instance. */
export function createSimulator(options: SimulatorOptions = {}): Simulator {
  const clock = new ShiftedClock(options.clock ?? new SimClock());
  const scenario = getScenario(options.scenario);
  const seed = options.seed ?? 42;
  const engine = new SimEngine({
    clock,
    logger: options.logger ?? noopLogger,
    fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
    seed,
    scenario,
    ...(options.config ? { config: options.config } : {}),
    allowWebhookHost: options.allowWebhookHost ?? defaultAllowHost,
  });
  const auth = new SimAuth(engine.cfg, clock);
  const applySeed = () => {
    if (engine.scenario.seed === 'demo') seedDemo(engine, clock);
    if (engine.scenario.seed === 'overflow') seedOverflow(engine, clock);
  };
  applySeed();
  const app = createApp({
    engine,
    auth,
    latency: options.latency ?? false,
    onScenarioChange: () => {
      const regs = [...engine.webhooks.registrations];
      engine.reset(seed);
      for (const [t, r] of regs) engine.webhooks.register(t, r.url, r.secret);
      applySeed();
    },
  });
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) =>
    app.fetch(new Request(input, init))) as typeof fetch;
  return {
    app,
    engine,
    fetch: fetchImpl,
    tick: () => engine.tick(),
    registerWebhook(type, url, secret) {
      const r = engine.webhooks.register(type, url, secret);
      if (!r.ok) throw new Error(r.error);
    },
    credentials: engine.cfg.credentials,
  };
}
