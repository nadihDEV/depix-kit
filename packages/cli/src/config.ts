import { isLoopbackHost, isProductionHost } from '@depix-kit/sdk';

/**
 * Fictitious credentials of the local simulator. Used only when the base URL is
 * a loopback address and no credentials are set. They are not real.
 */
export const SIMULATOR_CREDENTIALS = {
  clientId: 'sim-client-FICTICIO',
  clientSecret: 'sim-secret-FICTICIO-nao-e-real',
} as const;

export const DEFAULT_BASE_URL = 'http://127.0.0.1:4010/api';

export interface CliConfig {
  baseUrl: string;
  simUrl: string;
  credentials: { clientId: string; clientSecret: string };
}

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

/**
 * The CLI talks only to loopback hosts, or to hosts listed in
 * `DEPIX_ALLOWED_HOSTS`. The production API host is refused with no override:
 * this repository never calls it.
 */
export function assertAllowedUrl(raw: string, env: Record<string, string | undefined>): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError(`Invalid URL: ${raw}`, 2);
  }
  const host = url.hostname;
  if (isProductionHost(host))
    throw new CliError(
      `Refusing ${host}: depix-kit's CLI never calls the production API. Use the SDK directly in your own code for that.`,
      2,
    );
  const allowed = (env.DEPIX_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (!isLoopbackHost(host) && !allowed.includes(host.toLowerCase()))
    throw new CliError(
      `Refusing ${host}: only loopback hosts are allowed. Add it to DEPIX_ALLOWED_HOSTS to use another test server.`,
      2,
    );
  return url;
}

export function resolveConfig(env: Record<string, string | undefined>): CliConfig {
  const baseUrl = env.DEPIX_BASE_URL ?? DEFAULT_BASE_URL;
  const url = assertAllowedUrl(baseUrl, env);
  const simUrl = env.DEPIX_SIM_URL ?? url.origin;
  assertAllowedUrl(simUrl, env);
  const id = env.DEPIX_CLIENT_ID;
  const secret = env.DEPIX_CLIENT_SECRET;
  let credentials: CliConfig['credentials'];
  if (id && secret) credentials = { clientId: id, clientSecret: secret };
  else if (isLoopbackHost(url.hostname)) credentials = { ...SIMULATOR_CREDENTIALS };
  else throw new CliError('Set DEPIX_CLIENT_ID and DEPIX_CLIENT_SECRET for this host.', 2);
  return { baseUrl, simUrl: simUrl.replace(/\/+$/, ''), credentials };
}
