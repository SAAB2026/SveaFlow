import { test, expect, type Page } from '@playwright/test';

const SHOTS = 'tests/e2e/__shots__';
const S = (p: Page, fn: string) => p.evaluate(`(${fn})(window.__svea.getState())`);
const count = async (p: Page) => (await S(p, 's => s.project.items.length')) as number;
const placing = async (p: Page) => (await S(p, 's => !!s.placing')) as boolean;
const view = async (p: Page) => (await S(p, 's => s.view')) as string;
const lensBtn = (p: Page) => p.getByRole('button', { name: /lens$/ });
/** True once the latest edit is written to the browser's storage (autosave idle, nothing waiting). */
const saved = (p: Page) => () => p.evaluate('import("/src/services/autosave.ts").then(m => !m.unsavedWork())') as Promise<boolean>;
/** Two animation frames: input handled and the result drawn. */
const frame = (p: Page) => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const BENIGN = /font|WebGL|GPU stall|swiftshader|GL Driver|ReadPixels/i;

test('product journey', async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  const canvasBox = async () => (await page.locator('canvas').first().boundingBox())!;

  // 1 start
  await page.goto('/');
  await page.evaluate(() => { try { localStorage.clear(); indexedDB.databases?.().then(d => d.forEach(x => x.name && indexedDB.deleteDatabase(x.name))); } catch {} });
  await page.reload();
  await page.getByRole('button', { name: 'Start building' }).click();
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => view(page), { timeout: 20_000 }).toBe('site');
  expect(await S(page, 's => s.project.buildings.length')).toBe(5);
  await expect(page.getByRole('tab', { name: /On site/ })).toBeVisible();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${SHOTS}/j1-site.png` });

  // 2 enter workshop
  await page.evaluate(() => { const w = window as any; w.__svea.getState().apply({ t: 'enterBuilding', id: 'b_workshop' }); w.__svea.getState().set({ view: 'orbit' }); });
  await expect.poll(() => count(page), { timeout: 20_000 }).toBe(37);
  await expect(page.getByRole('tab', { name: /In building/ })).toBeVisible();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${SHOTS}/j2-workshop.png` });

  // 3 place workbench
  await page.getByRole('tablist', { name: 'View' }).getByRole('tab', { name: 'Plan' }).click();
  await expect.poll(() => view(page)).toBe('plan');
  await page.getByRole('tab', { name: 'Library' }).click();
  const row = () => page.locator('[data-asset]').filter({ hasText: 'Workbench' }).first();
  await row().click();
  expect(await placing(page)).toBe(true);
  const box = await canvasBox();
  let placed = false;
  for (const [fx, fy] of [[0.55, 0.5], [0.6, 0.3], [0.5, 0.7], [0.7, 0.6], [0.45, 0.3], [0.75, 0.4], [0.4, 0.6]]) {
    const x = box.x + box.width * fx, y = box.y + box.height * fy;
    await page.mouse.move(x - 20, y - 20); await page.mouse.move(x, y, { steps: 4 });
    await frame(page);
    await page.mouse.click(x, y);
    placed = await expect.poll(() => count(page), { timeout: 1000 }).toBe(38).then(() => true, () => false);
    if (placed) break;
    if (!(await placing(page))) await row().click();
  }
  await page.screenshot({ path: `${SHOTS}/j3-placed.png` });
  expect(placed, 'workbench placed by clicking floor').toBe(true);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(() => count(page)).toBe(37);
  await page.keyboard.press('Control+y');
  await expect.poll(() => count(page)).toBe(38);

  // 4 holding
  await page.getByRole('tab', { name: 'Library' }).click();
  await row().click();
  expect(await placing(page)).toBe(true);
  const b2 = await canvasBox();
  const cx = b2.x + b2.width * 0.55, cy = b2.y + b2.height * 0.5;
  await page.mouse.move(cx, cy, { steps: 3 });
  await page.mouse.wheel(0, 120);
  await frame(page);
  expect(await placing(page), 'still holding after wheel').toBe(true);
  await page.mouse.click(cx, cy, { button: 'right' });
  await expect.poll(() => placing(page), { message: 'right-click clears hand' }).toBe(false);
  expect(await count(page)).toBe(38);

  // 5 jump
  await page.keyboard.press('Control+p');
  const jump = page.getByRole('dialog', { name: 'Jump to' });
  await expect(jump).toBeVisible();
  await page.getByPlaceholder('Jump to…').fill('M1');
  await expect(jump.getByRole('option', { selected: true })).toContainText('M1');
  await page.keyboard.press('Enter');
  await expect(jump).toHaveCount(0);
  await expect.poll(() => S(page, 's => JSON.stringify([s.selection, s.selected, s.focus]).includes("it_m1")'), { timeout: 10_000 }).toBe(true);
  await page.screenshot({ path: `${SHOTS}/j5-jump.png` });

  // 6 lens
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const before = (await lensBtn(page).textContent()) ?? '';
  await page.keyboard.press('l');
  await expect.poll(async () => (await lensBtn(page).textContent()) ?? '').not.toBe(before);
  await page.screenshot({ path: `${SHOTS}/j6-lens.png` });

  // 7 day reel
  const v0 = await view(page);
  const day = page.getByRole('button', { name: 'Day', exact: true });
  await day.click();
  const reel = page.getByRole('region', { name: 'Working day' });
  await expect(reel.getByRole('button', { name: /Play|Pause/ })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: `${SHOTS}/j7-day.png` });
  await day.click();
  await expect(reel).toHaveCount(0);
  expect(await view(page)).toBe(v0);

  // 8 world
  await page.getByRole('button', { name: 'World map' }).click();
  await expect.poll(() => view(page)).toBe('world');
  const enter = page.getByRole('button', { name: /Enter site/ });
  await expect(enter).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/j8-world.png` });
  await enter.click();
  await expect.poll(() => view(page), { timeout: 30_000 }).toBe('site');

  // 9 versions + share
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Versions' }).click();
  const drawer = page.getByRole('complementary', { name: 'Versions' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: /Save version/ }).click();
  await expect.poll(() => S(page, 's => s.project.proposals.length')).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/j9-versions.png` });
  await drawer.getByRole('button', { name: 'Close' }).click();
  // Share sits in the top-right cluster on wide screens and folds into the More menu on narrower ones.
  const share = page.getByRole('button', { name: /^Share/ });
  if (await share.isVisible().catch(() => false)) await share.click();
  else { await page.getByRole('button', { name: 'More' }).click(); await page.getByRole('menuitem', { name: /Share/ }).click(); }
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    page.getByRole('menuitem', { name: /Project file/ }).click(),
  ]);
  expect(dl.suggestedFilename()).toMatch(/\.json$/);
  await page.keyboard.press('Escape');

  // 10 presets
  await page.getByRole('button', { name: /^Project menu/ }).click();
  await page.getByRole('menuitem', { name: /^(Select )?presets/i }).click();
  const dlg = page.getByRole('dialog', { name: /^(Select )?presets$/i });
  await expect(dlg).toBeVisible();
  await dlg.locator('button[data-card="airfield"]').click();
  await expect(dlg).toHaveCount(0);
  const runway = () => S(page, 's => JSON.stringify(s.project.site.elements).toLowerCase().includes("runway")');
  await expect.poll(runway, { timeout: 20_000 }).toBe(true);
  expect(await view(page)).toBe('site');
  await page.screenshot({ path: `${SHOTS}/j10-airfield.png` });

  // 11 reload: the project being worked on comes back, in the view it was left in
  await page.getByRole('button', { name: /^Project menu/ }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Airfield trial');
  await page.keyboard.press('Enter');
  await expect.poll(() => S(page, 's => s.project.name')).toBe('Airfield trial');
  await expect.poll(saved(page), { message: 'edit stored in the browser' }).toBe(true);
  await page.reload();
  await page.waitForFunction(() => (window as any).__svea, null, { timeout: 60_000 });
  await expect.poll(() => S(page, 's => s.project.name'), { timeout: 20_000 }).toBe('Airfield trial');
  expect(await S(page, 's => s.started'), 'opens straight into the project').toBe(true);
  expect(await runway()).toBe(true);
  expect(await view(page)).toBe('site');
  await expect(page.getByRole('button', { name: 'Start building' })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/j11-reload.png` });

  console.log('BENIGN CONSOLE:', JSON.stringify(consoleErrors.filter(e => BENIGN.test(e))));
  console.log('CONSOLE ERRORS:', JSON.stringify(consoleErrors.filter(e => !BENIGN.test(e))));
  expect(pageErrors).toEqual([]);
});
