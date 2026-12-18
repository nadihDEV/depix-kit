import { expect, test } from '@playwright/test';
import { shot, waitForData, watchConsole } from './helpers';

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await waitForData(page);
  await page.close();
});

const PAGES = [
  ['/deposits', 'Depósitos'],
  ['/withdrawals', 'Saques'],
  ['/divergences', 'Divergências'],
  ['/med', 'MED'],
  ['/simulator', 'Simulador'],
] as const;

for (const [path, title] of PAGES) {
  test(`${title} loads with the unofficial notice and a clean console`, async ({ page }) => {
    const check = watchConsole(page);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByText('Projeto não oficial, sem vínculo com a [removido].')).toBeVisible();
    await shot(page, `light${path.replace('/', '-')}`);
    check();
  });
}

test('deposit detail shows the timeline and divergences', async ({ page }) => {
  const check = watchConsole(page);
  await page.goto('/deposits?only=divergent');
  await page.locator('tbody tr a[href^="/tx/deposit/"]').first().click();
  await expect(page.getByRole('heading', { name: 'Linha do tempo' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Divergências' })).toBeVisible();
  await shot(page, 'light-detail');
  check();
});

test('dark mode toggles and persists', async ({ page }) => {
  await page.goto('/deposits');
  await page.getByRole('button', { name: 'Alternar tema claro ou escuro' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await shot(page, 'dark-deposits');
  await page.getByRole('button', { name: 'Alternar tema claro ou escuro' }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
});

test('filters narrow the list', async ({ page }) => {
  await page.goto('/deposits?status=depix_sent');
  const statuses = await page.locator('tbody tr td:nth-child(4)').allInnerTexts();
  expect(statuses.length).toBeGreaterThan(0);
  for (const s of statuses) expect(s.trim()).toBe('depix_sent');
});

test('CSV export has a header and one line per row', async ({ request }) => {
  const res = await request.get('/api/export?kind=deposit');
  expect(res.ok()).toBeTruthy();
  expect(res.headers()['content-type']).toContain('text/csv');
  const lines = (await res.text())
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\r\n');
  expect(lines[0]).toMatch(/^tipo,id,status,status_confirmado/);
  expect(lines.length).toBeGreaterThan(1);
});
