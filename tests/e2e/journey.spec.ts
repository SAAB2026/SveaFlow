import { test, expect, type Page } from '@playwright/test';

const SHOTS = 'tests/e2e/__shots__';
const count = async (p: Page) => (await p.evaluate(() => (window as any).__svea.getState().project.items.length)) as number;
const hallTab = (p: Page) => p.getByRole('tab', { name: /In hall/ });

test('demo journey', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto('/');
  await page.evaluate(() => { try { localStorage.clear(); indexedDB.databases?.().then(d => d.forEach(x => x.name && indexedDB.deleteDatabase(x.name))); } catch {} });
  await page.reload();
  await page.getByRole('button', { name: 'Open sample workshop' }).click();
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(page.getByRole('button', { name: /Layout score \d+ of 100/ })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/j1-start.png` });

  await expect(hallTab(page)).toContainText('37');
  expect(await count(page)).toBe(37);

  // place from library, in plan view
  await page.keyboard.press('1');
  await page.getByRole('tab', { name: 'Library' }).click();
  await page.locator('[data-asset]').filter({ hasText: 'Workbench' }).first().click();
  expect(await page.evaluate(() => !!(window as any).__svea.getState().placing)).toBe(true);
  const box = (await page.locator('canvas').first().boundingBox())!;
  let placed = false;
  for (const [fx, fy] of [[0.55, 0.5], [0.6, 0.3], [0.5, 0.7], [0.7, 0.6], [0.45, 0.3], [0.75, 0.4]]) {
    const x = box.x + box.width * fx, y = box.y + box.height * fy;
    await page.mouse.move(x - 20, y - 20); await page.mouse.move(x, y, { steps: 4 });
    await page.waitForTimeout(150);
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    if ((await count(page)) === 38) { placed = true; break; }
    if (!(await page.evaluate(() => !!(window as any).__svea.getState().placing))) {
      await page.locator('[data-asset]').filter({ hasText: 'Workbench' }).first().click();
    }
  }
  await page.screenshot({ path: `${SHOTS}/j2-placed.png` });
  expect(placed, 'workbench placed by clicking floor').toBe(true);
  await expect(hallTab(page)).toContainText('38');

  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect(hallTab(page)).toContainText('37');
  await page.keyboard.press('Control+y');
  await expect(hallTab(page)).toContainText('38');

  for (const v of ['3D', 'Walk', 'Plan']) {
    await page.getByRole('tab', { name: v, exact: true }).click();
    await page.waitForTimeout(1200);
    await expect(page.getByRole('tab', { name: v, exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({ path: `${SHOTS}/j3-view-${v}.png` });
  }
  await page.getByRole('tab', { name: '3D', exact: true }).click();
  await page.keyboard.press('f'); await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/j4-flow.png` });
  await page.keyboard.press('x'); await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/j4-xray.png` });
  await page.keyboard.press('x'); await page.keyboard.press('f');

  // versions
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Versions' }).click();
  const drawer = page.getByRole('complementary', { name: 'Versions' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: /Save version/ }).click();
  await expect(drawer.getByText('No versions yet')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__svea.getState().project.proposals.length)).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/j5-versions.png` });
  await drawer.getByRole('button', { name: 'Close' }).click();

  // share download
  await page.getByRole('button', { name: /Share/ }).click();
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByText('Project file').first().click(),
  ]);
  expect(dl.suggestedFilename()).toMatch(/\.json$/);
  await page.keyboard.press('Escape');

  // assistant
  const before = await count(page);
  await page.locator('canvas').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  await page.keyboard.press('/');
  const input = page.getByLabel('Describe a change');
  await expect(input).toBeVisible();
  await input.fill('Fit a sub-assembly jig near storage without reducing the corridor');
  await input.press('Enter');
  const card = page.getByRole('article').first();
  await expect(card).toBeVisible({ timeout: 20000 });
  await page.screenshot({ path: `${SHOTS}/j6-proposals.png` });
  await card.getByRole('button', { name: 'Apply' }).click();
  await page.waitForTimeout(800);
  expect(await count(page)).toBeGreaterThan(before);
  await page.screenshot({ path: `${SHOTS}/j7-applied.png` });
  const afterApply = await count(page);

  // reload persistence
  await page.waitForTimeout(2500);
  await page.reload();
  await page.waitForTimeout(2500);
  const startVisible = await page.getByRole('button', { name: 'Open sample workshop' }).isVisible().catch(() => false);
  const persisted = startVisible ? null : await count(page);
  console.log(`RELOAD: ${startVisible ? 'start screen appears' : `state persisted items=${persisted} (expected ${afterApply})`}`);
  await page.screenshot({ path: `${SHOTS}/j8-reload.png` });
  if (!startVisible) expect(persisted).toBe(afterApply);

  console.log('CONSOLE ERRORS:', JSON.stringify(consoleErrors));
  expect(pageErrors).toEqual([]);
});
