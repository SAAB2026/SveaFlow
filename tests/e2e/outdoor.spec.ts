import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { S, clickUntil, openSample, saved, watchErrors } from './helpers';

// Outdoor objects on the site: every outdoor entry in the site library places on open ground as one undoable step,
// and placed objects come back after a reload. Runs once the outdoor objects are in the tree.

const GROUND: [number, number][] = [[0.62, 0.78], [0.8, 0.75], [0.45, 0.85], [0.9, 0.55], [0.7, 0.62], [0.35, 0.7], [0.55, 0.9], [0.85, 0.3]];

/** Site library entries that are neither buildings nor movers (those open other tools). */
const outdoorIds = (p: Page) => p.evaluate(`import("/src/catalog/siteCatalog.ts").then(m =>
  [...new Set([...document.querySelectorAll('[data-asset]')].map(e => e.getAttribute('data-asset'))
    .filter(id => id && !m.templateIdOf(id) && !m.moverOf(id)))])`) as Promise<string[]>;
const site = (p: Page) => S<string>(p, 's => JSON.stringify(s.project.site)');

test('outdoor objects: each places on the site in one step and undoes cleanly', async ({ page }) => {
  test.skip(!fs.existsSync('src/outdoor'), 'outdoor objects have not landed yet');
  const errors = watchErrors(page);
  await openSample(page);
  await page.getByRole('tab', { name: 'Library' }).click();
  const ids = await outdoorIds(page);
  expect(ids.length, 'outdoor entries in the site library').toBeGreaterThan(0);

  for (const id of ids) {
    const before = await site(page), depth = await S<number>(page, 's => s.past.length');
    const row = page.locator(`[data-asset="${id}"]`).first();
    await row.scrollIntoViewIfNeeded();
    await row.click();
    const hold = async () => { if (!(await S(page, 's => !!s.placing'))) await row.click(); };
    expect(await clickUntil(page, GROUND, async () => (await site(page)) !== before, hold), `${id} placed on the site`).toBe(true);
    expect(await S<number>(page, 's => s.past.length'), `${id}: one history step`).toBe(depth + 1);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await expect.poll(() => site(page), { message: `${id}: undo restores the site` }).toBe(before);
  }

  // One of each again, then a reload: the stored project brings them all back.
  for (const id of ids) {
    const before = await site(page);
    const row = page.locator(`[data-asset="${id}"]`).first();
    await row.scrollIntoViewIfNeeded();
    await row.click();
    const hold = async () => { if (!(await S(page, 's => !!s.placing'))) await row.click(); };
    expect(await clickUntil(page, GROUND, async () => (await site(page)) !== before, hold), `${id} placed again`).toBe(true);
    await page.keyboard.press('Escape');
  }
  const placed = await site(page);
  await expect.poll(saved(page)).toBe(true);
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __svea?: unknown }).__svea, null, { timeout: 60_000 });
  await expect.poll(() => S(page, 's => s.started'), { timeout: 20_000 }).toBe(true);
  expect(await site(page), 'outdoor objects come back after a reload').toBe(placed);
  expect(errors).toEqual([]);
});
