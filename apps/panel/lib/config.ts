import 'server-only';
import { isLoopbackHost, isProductionHost } from '@depix-kit/sdk';

/** Fictitious simulator credentials. Used only on loopback when no env is set. */
const SIM_CREDENTIALS = {
  clientId: 'sim-client-FICTICIO',
  clientSecret: 'sim-secret-FICTICIO-nao-e-real',
};
/** Same fictitious default as the simulator's `DEPIX_SIM_WEBHOOK_SECRET`. */
const SIM_WEBHOOK_SECRET = 'sim-webhook-secret-FICTICIO-0123456789';

export interface PanelConfig {
  baseUrl: string;
  simUrl: string | null;
  credentials: { clientId: string; clientSecret: string };
  webhookSecrets: string[];
  /** Where the simulator should deliver webhooks (this panel). */
  selfUrl: string;
  /** `memory` or a SQLite file path. */
  store: string;
  pollEveryMs: number;
}

function allowed(raw: string, env: NodeJS.ProcessEnv): URL {
  const url = new URL(raw);
  if (isProductionHost(url.hostname))
    throw new Error(`depix-kit panel refuses ${url.hostname}: it never calls the production API.`);
  const extra = (env.DEPIX_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (!isLoopbackHost(url.hostname) && !extra.includes(url.hostname.toLowerCase()))
    throw new Error(`Host ${url.hostname} is not loopback; add it to DEPIX_ALLOWED_HOSTS.`);
  return url;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): PanelConfig {
  const baseUrl = env.DEPIX_BASE_URL ?? 'http://127.0.0.1:4010/api';
  const url = allowed(baseUrl, env);
  const loopback = isLoopbackHost(url.hostname);
  const simUrl = env.DEPIX_SIM_URL ?? (loopback ? url.origin : null);
  if (simUrl) allowed(simUrl, env);
  const id = env.DEPIX_CLIENT_ID;
  const secret = env.DEPIX_CLIENT_SECRET;
  if (!(id && secret) && !loopback)
    throw new Error('Set DEPIX_CLIENT_ID and DEPIX_CLIENT_SECRET for a non-loopback host.');
  const secrets = (env.DEPIX_WEBHOOK_SECRETS ?? env.DEPIX_WEBHOOK_SECRET ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    baseUrl,
    simUrl: simUrl ? simUrl.replace(/\/+$/, '') : null,
    credentials: id && secret ? { clientId: id, clientSecret: secret } : SIM_CREDENTIALS,
    webhookSecrets: secrets.length ? secrets : loopback ? [SIM_WEBHOOK_SECRET] : [],
    selfUrl: (env.DEPIX_PANEL_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, ''),
    store: env.DEPIX_PANEL_STORE ?? '.data/panel.db',
    pollEveryMs: Number(env.DEPIX_PANEL_POLL_MS ?? 5_000),
  };
}
