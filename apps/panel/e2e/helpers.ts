import { expect, type Page } from '@playwright/test';

/** Fails the test on any console error or uncaught page error. */
export function watchConsole(page: Page): () => void {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console.error: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return () => expect(problems, problems.join('\n')).toEqual([]);
}

export const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/${name}.png`, fullPage: false, caret: 'initial' });

/** Waits until the reconciler has seen the demo data. */
export async function waitForData(page: Page) {
  await expect(async () => {
    await page.goto('/deposits');
    await expect(page.locator('tbody tr a[href^="/tx/deposit/"]').first()).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 60_000 });
}
