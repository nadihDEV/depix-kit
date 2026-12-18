#!/usr/bin/env node
import { isLoopbackHost } from '@depix-kit/sdk';
/**
 * depix-sim: runs the simulator on 127.0.0.1.
 *
 * Env vars:
 *   DEPIX_SIM_PORT (4010) · DEPIX_SIM_HOST (127.0.0.1) · DEPIX_SIM_SCENARIO (demo)
 *   DEPIX_SIM_SEED (42) · DEPIX_SIM_TIME_SCALE (1)
 *   DEPIX_SIM_WEBHOOK_BASE  e.g. http://127.0.0.1:3000/api/webhooks → registers /deposit, /withdraw, /med
 *   DEPIX_SIM_WEBHOOK_SECRET (fictitious default)
 */
import { serve } from '@hono/node-server';
import { createSimulator, SimClock } from './index.js';

const port = Number(process.env.DEPIX_SIM_PORT ?? 4010);
const host = process.env.DEPIX_SIM_HOST ?? '127.0.0.1';
const scenario = process.env.DEPIX_SIM_SCENARIO ?? 'demo';
const seed = Number(process.env.DEPIX_SIM_SEED ?? 42);
const scale = Number(process.env.DEPIX_SIM_TIME_SCALE ?? 1);
const webhookBase = process.env.DEPIX_SIM_WEBHOOK_BASE;
const webhookSecret =
  process.env.DEPIX_SIM_WEBHOOK_SECRET ?? 'sim-webhook-secret-FICTICIO-0123456789';

if (!isLoopbackHost(host)) {
  console.error(`depix-sim: refusing to bind to ${host}; the simulator only listens on loopback.`);
  process.exit(1);
}

const sim = createSimulator({
  scenario,
  seed,
  clock: new SimClock(scale),
  latency: true,
  logger: {
    debug() {},
    info: (m, f) => console.log(m, f ?? ''),
    warn: (m, f) => console.warn(m, f ?? ''),
    error: (m, f) => console.error(m, f ?? ''),
  },
});

if (webhookBase) {
  for (const type of ['deposit', 'withdraw', 'med'] as const) {
    sim.registerWebhook(type, `${webhookBase.replace(/\/$/, '')}/${type}`, webhookSecret);
  }
}

const timer = setInterval(() => {
  sim.tick().catch((err) => console.error('depix-sim: tick failed', err));
}, 1000);

const server = serve({ fetch: sim.app.fetch, port, hostname: host }, (info) => {
  console.log(
    [
      '',
      '  depix-kit SIMULATOR — unofficial, fictitious data only. Never calls the real API.',
      `  API:      http://${host}:${info.port}/api`,
      `  Control:  http://${host}:${info.port}/_sim/health`,
      `  Scenario: ${scenario} (seed ${seed}, time x${scale})`,
      `  Login:    client_id=${sim.credentials.clientId}`,
      webhookBase
        ? `  Webhooks: ${webhookBase}/{deposit,withdraw,med}`
        : '  Webhooks: none registered (POST /_sim/webhooks)',
      '',
    ].join('\n'),
  );
});

const stop = () => {
  clearInterval(timer);
  server.close(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
