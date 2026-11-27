import { test, expect } from '@playwright/test';

test('loads, shows canvas, screenshots', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto('/');
  await expect(page).toHaveTitle(/SveaFlow/);
  const btn = page.getByText('Open sample workshop').first();
  if (await btn.count()) await btn.click();
  await page.waitForTimeout(3000);
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.screenshot({ path: 'tests/e2e/__shots__/home.png' });
  await page.keyboard.press('1');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'tests/e2e/__shots__/plan.png' });
  console.log('ERRORS:', JSON.stringify(errors));
  expect(errors).toEqual([]);
});
