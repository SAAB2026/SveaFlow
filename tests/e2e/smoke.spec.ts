import { test, expect } from '@playwright/test';
import { S, frame, openSample, watchErrors } from './helpers';

test('loads, shows canvas, screenshots', async ({ page }) => {
  const errors = watchErrors(page);
  await openSample(page);
  await expect(page).toHaveTitle(/SveaFlow/);
  await page.waitForFunction(() => (window as unknown as { __jarvisReady?: boolean }).__jarvisReady === true, null, { timeout: 20_000 });
  await page.screenshot({ path: 'tests/e2e/__shots__/home.png' });
  await page.evaluate(() => { const st = (window as any).__svea.getState(); st.apply({ t: 'enterBuilding', id: 'b_workshop' }); st.set({ view: 'orbit' }); });
  await expect(page.getByRole('tab', { name: /In building/ })).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('1');
  await expect.poll(() => S(page, 's => s.view')).toBe('plan');
  await frame(page);
  await page.screenshot({ path: 'tests/e2e/__shots__/plan.png' });
  expect(errors).toEqual([]);
});
