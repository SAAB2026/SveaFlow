import { test, expect } from '@playwright/test';
import { B, S, ask, openSample, stubBrain, toolResults, watchErrors } from './helpers';

// The assistant panel end to end with a canned brain: a typed request, a round of tool calls the page runs against
// the planner, the results going back to the brain, and its answer. Nothing here reaches a paid service.

const SHOTS = 'tests/e2e/__shots__';

test('typed request: a tool round, then an answer that saw the results, undone in one step', async ({ page }) => {
  const errors = watchErrors(page);
  const request = 'build a parking garage with three decks and park 40 cars in it';
  const answer = '40 cars on 3 decks in Visitor garage.';
  const calls = await stubBrain(page, [
    [
      { type: 'tool', name: 'building', input: { action: 'create', kind: 'parking', name: 'Visitor garage', levels: 3 } },
      { type: 'tool', name: 'place', input: { asset: 'Car', count: 40, building: 'Visitor garage' } },
    ],
    [{ type: 'say', text: answer }],
  ]);
  await openSample(page);
  const buildings0 = await S<number>(page, 's => s.project.buildings.length');
  const depth0 = await S<number>(page, 's => s.past.length');

  const chat = await ask(page, request);

  // Two rounds: the request, then the tool results.
  expect(calls.map(c => c.round)).toEqual([1, 2]);
  expect(calls[0].text).toBe(request);
  const results = toolResults(calls[1]);
  expect(results, 'both tool calls answered').toHaveLength(2);
  expect(results.filter(r => r.is_error), `tool errors: ${JSON.stringify(results)}`).toEqual([]);
  expect(results[1].content, 'the place result reports the count').toMatch(/\b40\b/);

  // The planner holds what the tools built: a three-deck garage with 40 cars standing on its deck floors.
  const garage = await B<{ kind: string; levels: number; cars: number; onDecks: boolean } | null>(page, `(s, all) => {
    const g = all.find(b => b.name === 'Visitor garage');
    if (!g) return null;
    const lh = g.doc.hall.levelHeight ?? g.doc.hall.height / (g.doc.hall.levels ?? 1);
    const cars = g.doc.items.filter(i => i.assetId === 'car');
    return { kind: g.kind, levels: g.doc.hall.levels ?? 1, cars: cars.length, onDecks: cars.every(i => Math.abs(i.elevation - Math.round(i.elevation / lh) * lh) < 0.01) };
  }`);
  expect(garage).toEqual({ kind: 'parking', levels: 3, cars: 40, onDecks: true });
  expect(await S<number>(page, 's => s.project.buildings.length')).toBe(buildings0 + 1);

  // The conversation shows the request and the answer; the answer offers one Undo for everything.
  const log = chat.getByRole('list', { name: 'Conversation' });
  await expect(log.getByText(`You: ${request}`, { exact: true })).toBeVisible();
  await expect(log.getByText(answer)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/a1-answered.png` });
  await chat.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => S<number>(page, 's => s.project.buildings.length')).toBe(buildings0);
  expect(await S<number>(page, 's => s.past.length')).toBe(depth0);
  expect(await B<boolean>(page, '(s, all) => all.some(b => b.name === "Visitor garage")')).toBe(false);

  await page.keyboard.press('Escape');
  await expect(chat).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a follow-up request carries the conversation', async ({ page }) => {
  const errors = watchErrors(page);
  const calls = await stubBrain(page, [[{ type: 'say', text: 'Paint shop: 41% busy, the quietest building.' }]]);
  await openSample(page);
  await ask(page, 'which building is the quietest?');
  await ask(page, 'why is that?');
  expect(calls).toHaveLength(2);
  const said = (c: (typeof calls)[number]) => JSON.stringify(c.messages);
  // The second request sends the first exchange along with the new question.
  expect(said(calls[1])).toContain('which building is the quietest?');
  expect(said(calls[1])).toContain('Paint shop: 41% busy');
  expect(calls[1].messages.length).toBeGreaterThan(calls[0].messages.length);
  const turns = await page.evaluate(() => (window as unknown as { __jarvis: { getState: () => { turns: { role: string; typed?: boolean }[] } } }).__jarvis.getState().turns);
  expect(turns.map(t => t.role)).toEqual(['user', 'pilot', 'user', 'pilot']);
  expect(errors).toEqual([]);
});
