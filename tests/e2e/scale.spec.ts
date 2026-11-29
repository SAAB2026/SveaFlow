import { test, expect } from '@playwright/test';
import { B, S, ask, drawCalls, frame, maxGap, openSample, startGapProbe, stubBrain, toolResults, watchErrors } from './helpers';

// A huge request end to end: 500 aircraft into a parking garage sized for them, through the assistant with a canned
// brain. The page must place them in one request and stay responsive while doing it and afterwards.

const SHOTS = 'tests/e2e/__shots__';
/** Longest the main thread may stall during the request (a frozen tab shows up as seconds). */
const MAX_STALL_MS = 1500;
/** Draw calls with 500 identical aircraft in view: they share instanced meshes instead of one draw per part. */
const MAX_DRAW_CALLS = 200;
/** One item moved to the frame that shows it, median of several edits. */
const MAX_EDIT_MS = 150;

test('500 jets in a parking garage: one request, one undo, responsive throughout', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  const request = 'put 500 fighter jets in a car parking garage';
  const calls = await stubBrain(page, [
    [
      { type: 'tool', name: 'building', input: { action: 'create', kind: 'parking', name: 'Jet garage', fit_asset: 'Aircraft, complete', fit_count: 500 } },
      { type: 'tool', name: 'place', input: { asset: 'Aircraft, complete', count: 500, building: 'Jet garage' } },
    ],
    [{ type: 'say', text: '500 jets parked in Jet garage.' }],
  ]);
  await openSample(page);
  await page.waitForFunction(() => (window as unknown as { __jarvisReady?: boolean }).__jarvisReady === true, null, { timeout: 20_000 });
  const depth0 = await S<number>(page, 's => s.past.length');

  await startGapProbe(page);
  const t0 = Date.now();
  await ask(page, request, 60_000);
  await frame(page);
  const requestMs = Date.now() - t0, stall = await maxGap(page);
  console.log(`500 jets: request ${requestMs} ms, longest main-thread stall ${stall} ms`);

  const results = toolResults(calls[1]);
  expect(results.filter(r => r.is_error), `tool errors: ${JSON.stringify(results)}`).toEqual([]);
  const garage = await B<{ id: string; kind: string; levels: number; jets: number; decksUsed: number; onDecks: boolean } | null>(page, `(s, all) => {
    const g = all.find(b => b.name === 'Jet garage');
    if (!g) return null;
    const hall = g.doc.hall, lh = hall.levelHeight ?? hall.height / (hall.levels ?? 1);
    const jets = g.doc.items.filter(i => i.assetId === 'fighter-complete');
    const deck = i => Math.round(i.elevation / lh);
    return { id: g.id, kind: g.kind, levels: hall.levels ?? 1, jets: jets.length, decksUsed: new Set(jets.map(deck)).size,
      onDecks: jets.every(i => Math.abs(i.elevation - deck(i) * lh) < 0.01) };
  }`);
  expect(garage, 'garage built').not.toBeNull();
  expect(garage).toMatchObject({ kind: 'parking', jets: 500, onDecks: true });
  expect(garage!.decksUsed, 'the load spreads over several decks').toBeGreaterThan(1);
  expect(stall, 'main thread never stalls for long').toBeLessThan(MAX_STALL_MS);
  expect(await S<number>(page, 's => s.past.length'), 'one history step for the whole request').toBe(depth0 + 1);

  // Inside the garage in 3D: instanced drawing, and a single edit still lands on the next frames.
  await page.keyboard.press('Escape');
  await page.evaluate(id => {
    const st = (window as unknown as { __svea: { getState: () => { apply: (op: object) => void; set: (p: object) => void } } }).__svea.getState();
    st.apply({ t: 'enterBuilding', id });
    st.set({ view: 'orbit' });
  }, garage!.id);
  await expect.poll(() => S<number>(page, 's => s.project.items.filter(i => i.assetId === "fighter-complete").length')).toBe(500);
  await expect.poll(() => drawCalls(page), { timeout: 15_000, message: 'aircraft drawn instanced' }).toBeLessThan(MAX_DRAW_CALLS);
  const editMs = await page.evaluate(async () => {
    const svea = (window as unknown as { __svea: { getState: () => { project: { items: { id: string; assetId: string; position: { x: number; y: number } }[] }; apply: (op: object, label?: string) => void } } }).__svea;
    const times: number[] = [];
    for (let k = 0; k < 7; k++) {
      const jets = svea.getState().project.items.filter(i => i.assetId === 'fighter-complete');
      const it = jets[(k * 71) % jets.length];
      const t0 = performance.now();
      svea.getState().apply({ t: 'updateItems', patches: [{ id: it.id, patch: { position: { x: it.position.x + (k % 2 ? -0.2 : 0.2), y: it.position.y } } }] }, 'Move');
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      times.push(performance.now() - t0);
    }
    return times.sort((a, b) => a - b)[3];
  });
  console.log(`inside the garage: ${await drawCalls(page)} draw calls, edit to frame ${Math.round(editMs)} ms (median)`);
  expect(editMs, 'an edit shows within a few frames').toBeLessThan(MAX_EDIT_MS);
  await page.screenshot({ path: `${SHOTS}/s1-jet-garage.png` });

  // Undo the edits, then the request: the garage and every jet go in one step, and the app carries on.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let k = 0; k < 8; k++) await page.keyboard.press('Control+z');
  await expect.poll(() => B<boolean>(page, '(s, all) => all.some(b => b.name === "Jet garage")')).toBe(false);
  expect(await S<number>(page, 's => s.past.length')).toBe(depth0);
  expect(await S<number>(page, 's => s.project.items.filter(i => i.assetId === "fighter-complete").length')).toBe(0);
  await frame(page);
  expect(errors).toEqual([]);
});
