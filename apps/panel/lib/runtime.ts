import 'server-only';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  type Divergence,
  MemoryObservationStore,
  type ObservationStore,
  type Projection,
  Reconciler,
  type ReconcileState,
  type RunReport,
} from '@depix-kit/reconcile';
import { createDepixClient, type DepixClient, redactingLogger } from '@depix-kit/sdk';
import { cache } from 'react';
import { loadConfig, type PanelConfig } from './config';

const STATE_KEY = 'reconcile-state';

interface Kv {
  get(): ReconcileState | undefined;
  set(s: ReconcileState): void;
}

export interface Runtime {
  config: PanelConfig;
  store: ObservationStore;
  client: DepixClient;
  reconciler: Reconciler;
  /** Webhooks rejected before reading the body (bad secret, bad scheme…). */
  rejected: Array<{ at: number; reason: string }>;
  global: Divergence[];
  last?: { at: number; report: RunReport } | undefined;
  lastError?: { at: number; message: string } | undefined;
  runOnce(): Promise<RunReport | undefined>;
  projections(): Promise<Projection[]>;
  start(): void;
}

async function openStore(path: string): Promise<{ store: ObservationStore; kv: Kv }> {
  if (path === 'memory') {
    const store = new MemoryObservationStore();
    let state: ReconcileState | undefined;
    return {
      store,
      kv: {
        get: () => state,
        set: (s) => {
          state = s;
        },
      },
    };
  }
  mkdirSync(dirname(path), { recursive: true });
  const { SqliteObservationStore } = await import('@depix-kit/reconcile/sqlite');
  const store = new SqliteObservationStore(path);
  return {
    store,
    kv: {
      get: () => store.getJson<ReconcileState>(STATE_KEY),
      set: (s) => store.setJson(STATE_KEY, s),
    },
  };
}

async function create(): Promise<Runtime> {
  const config = loadConfig();
  const { store, kv } = await openStore(config.store);
  const client = createDepixClient({
    baseUrl: config.baseUrl,
    credentials: config.credentials,
    logger: redactingLogger({
      debug() {},
      info() {},
      warn: (m, f) => console.warn('[depix-kit]', m, f ?? ''),
      error: (m, f) => console.error('[depix-kit]', m, f ?? ''),
    }),
  });
  const reconciler = new Reconciler({ store, client });
  let running: Promise<RunReport | undefined> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let registered = false;

  const rt: Runtime = {
    config,
    store,
    client,
    reconciler,
    rejected: [],
    global: [],
    async runOnce() {
      if (running) return running;
      running = (async () => {
        try {
          if (!registered) registered = await registerWithSimulator(config);
          const report = await reconciler.runOnce(kv.get() ?? reconciler.initialState());
          kv.set(report.state);
          rt.global = [...report.global, ...rt.global].slice(0, 50);
          rt.last = { at: Date.now(), report };
          rt.lastError = undefined;
          return report;
        } catch (err) {
          rt.lastError = { at: Date.now(), message: String((err as Error)?.message ?? err) };
          return undefined;
        } finally {
          running = undefined;
        }
      })();
      return running;
    },
    projections: () => reconciler.projectAll(),
    start() {
      if (timer || process.env.DEPIX_PANEL_POLLER === 'off') return;
      const loop = async () => {
        const report = await rt.runOnce();
        const wait = report?.wakeAt
          ? Math.min(Math.max(report.wakeAt - Date.now(), 1_000), config.pollEveryMs)
          : config.pollEveryMs;
        timer = setTimeout(loop, wait);
        timer.unref?.();
      };
      timer = setTimeout(loop, 500);
      timer.unref?.();
    },
  };
  return rt;
}

/**
 * Zero-config dev: ask the local simulator to deliver webhooks to this panel.
 * Only when a simulator URL is known (loopback). Returns false to retry later.
 */
async function registerWithSimulator(config: PanelConfig): Promise<boolean> {
  if (!config.simUrl || process.env.DEPIX_PANEL_REGISTER_WEBHOOKS === 'off') return true;
  const secret = config.webhookSecrets[0];
  if (!secret) return true;
  try {
    for (const type of ['deposit', 'withdraw', 'med'] as const) {
      const res = await fetch(`${config.simUrl}/_sim/webhooks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type, url: `${config.selfUrl}/api/webhooks/${type}`, secret }),
      });
      if (!res.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Projections shared by the layout and the page within one request. */
export const getProjections = cache(async () => (await getRuntime()).projections());

const KEY = Symbol.for('depix-kit.panel.runtime');
type Global = typeof globalThis & { [KEY]?: Promise<Runtime> };

/** One runtime per server process (survives dev hot reloads). */
export function getRuntime(): Promise<Runtime> {
  const g = globalThis as Global;
  g[KEY] ??= create();
  return g[KEY];
}
