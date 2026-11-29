import { test, expect, type Page } from '@playwright/test';
import { S, enterBuilding, openSample, saved, watchErrors } from './helpers';

// Undo history across buildings, and the work coming back after a reload.

const undoButton = (p: Page) => p.locator('button.hist[aria-label="Undo"]');
const items = (p: Page) => S<number>(p, 's => s.project.items.length');
const building = (p: Page) => S<string>(p, 's => s.project.activeBuildingId');
const has = (p: Page, tag: string) => S<boolean>(p, `s => s.project.items.some(i => i.label === ${JSON.stringify(tag)})`);

/** Picks an item with the jump palette and deletes it. */
async function removeByJump(page: Page, tag: string) {
  const jump = page.getByRole('dialog', { name: 'Jump to' });
  // The palette loads on demand: right after a page load its shortcut may not be listening yet.
  await expect(async () => {
    await page.keyboard.press('Control+p');
    await expect(jump).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await page.getByPlaceholder('Jump to…').fill(tag);
  await expect(jump.getByRole('option', { selected: true })).toContainText(tag);
  await page.keyboard.press('Enter');
  await expect(jump).toHaveCount(0);
  await expect.poll(() => S(page, `s => s.selection.length === 1 && s.project.items.find(i => i.id === s.selection[0]).label === ${JSON.stringify(tag)}`)).toBe(true);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Delete');
  await expect.poll(() => has(page, tag)).toBe(false);
}

/** Switches building with the breadcrumb's building menu. */
async function switchTo(page: Page, name: string) {
  await page.getByRole('button', { name: /^Building: .*Switch building$/ }).click();
  await page.getByRole('menuitemradio', { name }).click();
  await expect(page.getByRole('button', { name: `Building: ${name}. Switch building` })).toBeVisible();
}

test('undo steps over building switches and lands where the edit was made', async ({ page }) => {
  const errors = watchErrors(page);
  await openSample(page);
  await enterBuilding(page, 'b_workshop');
  const names = await S<Record<string, string>>(page, 's => Object.fromEntries(s.project.buildings.map(b => [b.id, b.name]))');
  const workshop = names.b_workshop;
  const other = Object.entries(names).find(([id]) => id !== 'b_workshop')![1];

  // Moving between buildings alone leaves nothing to undo.
  await switchTo(page, other);
  await switchTo(page, workshop);
  expect(await S<number>(page, 's => s.past.length')).toBe(0);
  await expect(undoButton(page)).toBeDisabled();

  // One edit in the workshop, then a walk to another building.
  const n0 = await items(page);
  await removeByJump(page, 'M1');
  await switchTo(page, other);
  expect(await building(page)).not.toBe('b_workshop');
  expect(await S<string[]>(page, 's => s.pastLabels'), 'switches are not history steps').not.toContain('Switch building');
  await expect(undoButton(page)).toBeEnabled();

  // Undo brings M1 back, in the workshop; redo removes it again and stays there.
  await page.keyboard.press('Control+z');
  await expect.poll(() => building(page)).toBe('b_workshop');
  expect(await has(page, 'M1')).toBe(true);
  expect(await items(page)).toBe(n0);
  await expect(page.getByRole('button', { name: `Building: ${workshop}. Switch building` })).toBeVisible();
  await page.keyboard.press('Control+y');
  await expect.poll(() => has(page, 'M1')).toBe(false);
  expect(await building(page)).toBe('b_workshop');

  // Redo survives a building switch too.
  await page.keyboard.press('Control+z');
  await switchTo(page, other);
  await page.keyboard.press('Control+y');
  await expect.poll(() => building(page)).toBe('b_workshop');
  expect(await has(page, 'M1')).toBe(false);
  expect(errors).toEqual([]);
});

test('a reload comes back to the project and view that were being worked on', async ({ page }) => {
  const errors = watchErrors(page);
  await openSample(page);
  await enterBuilding(page, 'b_workshop');
  await removeByJump(page, 'M1');
  const n = await items(page);
  await expect.poll(saved(page), { message: 'edit stored in the browser' }).toBe(true);

  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __svea?: unknown }).__svea, null, { timeout: 60_000 });
  await expect.poll(() => S(page, 's => s.started'), { timeout: 20_000, message: 'opens straight into the project' }).toBe(true);
  expect(await building(page)).toBe('b_workshop');
  expect(await S(page, 's => s.view')).toBe('plan');
  expect(await items(page)).toBe(n);
  expect(await has(page, 'M1')).toBe(false);
  await expect(page.getByRole('tab', { name: /In building/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start building' })).toHaveCount(0);

  // Further edits keep saving after the restore.
  await removeByJump(page, 'M2');
  await expect.poll(saved(page)).toBe(true);
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __svea?: unknown }).__svea, null, { timeout: 60_000 });
  await expect.poll(() => S(page, 's => s.started'), { timeout: 20_000 }).toBe(true);
  expect(await has(page, 'M2')).toBe(false);
  expect(await items(page)).toBe(n - 1);
  expect(errors).toEqual([]);
});

test('an untouched sample is not stored: a reload of it starts at the start screen', async ({ page }) => {
  await openSample(page);
  await enterBuilding(page, 'b_workshop');
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __svea?: unknown }).__svea, null, { timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Start building' })).toBeVisible();
  expect(await S(page, 's => s.started')).toBe(false);
});
