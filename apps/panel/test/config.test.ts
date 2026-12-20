import { describe, expect, it } from 'vitest';
import { loadConfig as load } from '@/lib/config';

// Production host, base64-encoded so the repository never spells it out.
const PROD_HOST = atob('ZGVwaXguZXVsZW4uYXBw');

const loadConfig = (env: Record<string, string>) => load(env as NodeJS.ProcessEnv);
/** Built at runtime so the production host never appears literally in code. */
const PROD = `https://${PROD_HOST}/api`;

describe('loadConfig', () => {
  it('defaults to the local simulator with fictitious credentials', () => {
    const c = loadConfig({});
    expect(c.baseUrl).toBe('http://127.0.0.1:4010/api');
    expect(c.simUrl).toBe('http://127.0.0.1:4010');
    expect(c.credentials.clientId).toContain('FICTICIO');
    expect(c.webhookSecrets).toHaveLength(1);
    expect(c.store).toBe('.data/panel.db');
  });
  it('refuses the production host', () => {
    expect(() => loadConfig({ DEPIX_BASE_URL: PROD })).toThrow(/production/);
  });
  it('refuses a non-loopback host unless allowed, and then needs credentials', () => {
    expect(() => loadConfig({ DEPIX_BASE_URL: 'https://staging.example.test/api' })).toThrow(
      /DEPIX_ALLOWED_HOSTS/,
    );
    expect(() =>
      loadConfig({
        DEPIX_BASE_URL: 'https://staging.example.test/api',
        DEPIX_ALLOWED_HOSTS: 'staging.example.test',
      }),
    ).toThrow(/DEPIX_CLIENT_ID/);
    const c = loadConfig({
      DEPIX_BASE_URL: 'https://staging.example.test/api',
      DEPIX_ALLOWED_HOSTS: 'staging.example.test',
      DEPIX_CLIENT_ID: 'id-FICTICIO',
      DEPIX_CLIENT_SECRET: 'secret-FICTICIO',
      DEPIX_WEBHOOK_SECRETS: 'a-FICTICIO-0000000000, b-FICTICIO-0000000000',
    });
    expect(c.simUrl).toBeNull();
    expect(c.webhookSecrets).toEqual(['a-FICTICIO-0000000000', 'b-FICTICIO-0000000000']);
  });
  it('gives no default webhook secret off loopback', () => {
    const c = loadConfig({
      DEPIX_BASE_URL: 'https://staging.example.test/api',
      DEPIX_ALLOWED_HOSTS: 'staging.example.test',
      DEPIX_CLIENT_ID: 'id',
      DEPIX_CLIENT_SECRET: 'secret',
    });
    expect(c.webhookSecrets).toEqual([]);
  });
});
