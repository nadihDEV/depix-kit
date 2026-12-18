import { expect, test } from '@playwright/test';
import { shot, waitForData, watchConsole } from './helpers';

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await waitForData(page);
  await page.close();
});

test('create a deposit, pay it and see it confirmed', async ({ page }) => {
  const check = watchConsole(page);
  await page.goto('/simulator');
  await page.getByLabel('Valor do depósito em reais').fill('321,09');
  await page.getByRole('button', { name: 'Depósito', exact: true }).click();
  const row = page.locator('tr', { hasText: 'R$ 321,09' }).first();
  await expect(row).toContainText('pending');
  await row.getByRole('button', { name: 'Pagar Pix' }).click();
  // The demo scenario may route a payment to review (under_review, delayed…); any move off pending counts.
  await expect(page.locator('tr', { hasText: 'R$ 321,09' }).first()).not.toContainText('pending');
  await shot(page, 'light-simulator');

  await page.goto('/deposits?q=321,09');
  await expect(async () => {
    await page.reload();
    await expect(page.locator('tbody tr', { hasText: 'R$ 321,09' })).toContainText('Confirmado', {
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await page.locator('tbody tr', { hasText: 'R$ 321,09' }).getByRole('link').click();
  await expect(page.getByText('Webhook', { exact: true }).first()).toBeVisible();
  check();
});

test('a webhook with the wrong secret is refused and flagged', async ({ page, request }) => {
  const res = await request.post('/api/webhooks/deposit', {
    headers: {
      authorization: `Basic ${Buffer.from('x:segredo-errado-FICTICIO-000').toString('base64')}`,
    },
    data: { webhookType: 'deposit' },
  });
  expect(res.status()).toBe(401);
  await page.goto('/divergences');
  await expect(page.getByRole('alert')).toContainText('recusado');
});

test('unknown webhook type is 404', async ({ request }) => {
  const res = await request.post('/api/webhooks/nope', { data: {} });
  expect(res.status()).toBe(404);
});

test('a non-local Host is refused (DNS rebinding guard)', async ({ request }) => {
  const res = await request.get('/deposits', { headers: { host: 'evil.example:3110' } });
  expect(res.status()).toBe(421);
});
