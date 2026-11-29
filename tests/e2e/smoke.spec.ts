import { test, expect } from '@playwright/test';
import { frame, openSample, showPlan, watchErrors } from './helpers';

test('loads, shows canvas, screenshots', async ({ page }) => {
  const errors = watchErrors(page);
  await openSample(page);
  await expect(page).toHaveTitle(/SveaFlow/);
  await page.waitForFunction(() => (window as unknown as { __jarvisReady?: boolean }).__jarvisReady === true, null, { timeout: 20_000 });
  await page.screenshot({ path: 'tests/e2e/__shots__/home.png' });
  await page.evaluate(() => { const st = (window as any).__svea.getState(); st.apply({ t: 'enterBuilding', id: 'b_workshop' }); st.set({ view: 'orbit' }); });
  await expect(page.getByRole('tab', { name: /In building/ })).toBeVisible();
  await showPlan(page);
  await frame(page);
  await page.screenshot({ path: 'tests/e2e/__shots__/plan.png' });
  expect(errors).toEqual([]);
});
