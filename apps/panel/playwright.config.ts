import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a fresh simulator and panel on their own ports,
 * with an in-memory store. Set CHROME_PATH to use an installed Chrome
 * instead of `playwright install chromium`.
 */
const SIM_PORT = 4110;
const PANEL_PORT = 3110;
const chrome = process.env.CHROME_PATH;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PANEL_PORT}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 960 },
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    ...(chrome ? { launchOptions: { executablePath: chrome } } : {}),
  },
  webServer: [
    {
      command: 'pnpm --filter @depix-kit/simulator dev',
      url: `http://127.0.0.1:${SIM_PORT}/_sim/health`,
      env: { DEPIX_SIM_PORT: String(SIM_PORT), DEPIX_SIM_SCENARIO: 'demo' },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `next dev --hostname 127.0.0.1 --port ${PANEL_PORT}`,
      url: `http://127.0.0.1:${PANEL_PORT}/deposits`,
      env: {
        DEPIX_BASE_URL: `http://127.0.0.1:${SIM_PORT}/api`,
        DEPIX_PANEL_URL: `http://127.0.0.1:${PANEL_PORT}`,
        DEPIX_PANEL_STORE: 'memory',
        DEPIX_PANEL_POLL_MS: '2000',
        NEXT_TELEMETRY_DISABLED: '1',
      },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
