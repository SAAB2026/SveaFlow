import { test, expect, type Page } from '@playwright/test';
import { S, clickUntil, openSample, watchErrors } from './helpers';

// Multi-deck buildings: a parking garage from the gallery, the deck bar, and placing on the deck in view.

const SHOTS = 'tests/e2e/__shots__';
const SPOTS: [number, number][] = [[0.5, 0.5], [0.45, 0.4], [0.55, 0.6], [0.4, 0.55], [0.6, 0.4], [0.5, 0.3], [0.5, 0.7]];

interface Car { id: string; x: number; y: number; elevation: number }
const cars = (p: Page) => S<Car[]>(p, 's => s.project.items.filter(i => i.assetId === "car").map(i => ({ id: i.id, x: i.position.x, y: i.position.y, elevation: i.elevation })))');
const deckHeight = (p: Page) => S<number>(p, 's => s.project.hall.levelHeight ?? s.project.hall.height / (s.project.hall.levels ?? 1)');

test('parking garage: pick the decks, place cars on the deck in view', async ({ page }) => {
  const errors = watchErrors(page);
  await openSample(page);
  const buildings0 = await S<number>(page, 's => s.project.buildings.length');

  // New building, garage card with one more deck than offered.
  await page.getByRole('button', { name: /^Project menu/ }).click();
  await page.getByRole('menuitem', { name: /^New building/ }).click();
  const gallery = page.getByRole('dialog', { name: 'New building' });
  await expect(gallery).toBeVisible();
  const stepper = gallery.getByRole('group', { name: 'Decks for Parking garage' });
  const offered = Number((await stepper.getByText(/\d+ decks/).textContent())!.match(/\d+/)![0]);
  await stepper.getByRole('button', { name: 'More decks' }).click();
  await expect(stepper.getByText(`${offered + 1} decks`)).toBeVisible();
  await gallery.getByRole('button', { name: /^Parking garage, .* decks/ }).click();
  await expect(gallery).toHaveCount(0);

  // Inside the new garage, top deck in view.
  await expect.poll(() => S<number>(page, 's => s.project.buildings.length')).toBe(buildings0 + 1);
  const decks = offered + 1;
  expect(await S(page, 's => s.project.buildings.find(b => b.id === s.project.activeBuildingId).kind')).toBe('parking');
  expect(await S(page, 's => s.project.hall.levels')).toBe(decks);
  await page.keyboard.press('1');
  await expect.poll(() => S(page, 's => s.view')).toBe('plan');
  const bar = page.getByRole('group', { name: 'Decks' });
  await expect(bar.getByRole('button')).toHaveCount(decks);
  await expect(bar.getByRole('button', { name: `Deck ${decks}` })).toHaveAttribute('aria-pressed', 'true');

  // Deck 2 from the bar, then a car from the library onto the floor.
  await bar.getByRole('button', { name: 'Deck 2' }).click();
  await expect(bar.getByRole('button', { name: 'Deck 2' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('tab', { name: 'Library' }).click();
  await page.getByPlaceholder('Search').fill('car');
  const carRow = page.locator('[data-asset="car"]');
  const hold = async () => { if (!(await S(page, 's => !!s.placing'))) await carRow.click(); };
  await carRow.click();
  expect(await S(page, 's => s.placing && s.placing.id')).toBe('car');
  expect(await clickUntil(page, SPOTS, async () => (await cars(page)).length === 1, hold), 'car placed on deck 2').toBe(true);
  const h = await deckHeight(page);
  const [first] = await cars(page);
  expect(first.elevation, 'stands on the deck 2 floor').toBeCloseTo(h, 2);
  await page.screenshot({ path: `${SHOTS}/d1-garage-deck2.png` });

  // Page Up twice: deck 4. The same spot is free there, because decks never collide.
  await page.keyboard.press('Escape');
  await page.mouse.move(10, 10);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('PageUp');
  await page.keyboard.press('PageUp');
  await expect(bar.getByRole('button', { name: 'Deck 4' })).toHaveAttribute('aria-pressed', 'true');
  await carRow.click();
  expect(await clickUntil(page, SPOTS, async () => (await cars(page)).length === 2, hold), 'car placed on deck 4').toBe(true);
  const second = (await cars(page)).find(c => c.id !== first.id)!;
  expect(second.elevation, 'stands on the deck 4 floor').toBeCloseTo(3 * h, 2);

  // Undo takes the last car only; the deck 2 car stays.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await cars(page)).map(c => c.id)).toEqual([first.id]);
  expect(errors).toEqual([]);
});
