import { test, expect } from '@playwright/test';

// Enter in the pilot's typing line sends what was typed. A suggestion runs only when the user picked it with the
// arrow keys (or clicked it): the pointer resting on one, for example "Load Airfield", must never replace the
// project. The brain is stubbed; nothing paid is called.

test('Enter sends the typed text, never the suggestion under the pointer', async ({ page }) => {
  test.setTimeout(90_000);
  const asked: string[] = [];
  await page.route('**/api/jarvis/status', r => r.fulfill({ json: { smart: true, tts: false, stt: false, brain: 'claude' } }));
  await page.route('**/api/jarvis/tts', r => r.fulfill({ status: 204 }));
  await page.route('**/api/jarvis/stt-token', r => r.fulfill({ status: 204 }));
  await page.route('**/api/jarvis/brain', async r => {
    let body: { text?: string } = {};
    try { body = r.request().postDataJSON() as typeof body; } catch { /* not json */ }
    asked.push(String(body.text ?? ''));
    const events = [{ type: 'say', text: 'Noted.' }, { type: 'turn', content: [{ type: 'text', text: 'Noted.' }], stop: 'end_turn' }, { type: 'done', ms: 50 }];
    await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  const start = page.getByRole('button', { name: 'Start building' });
  try { await start.waitFor({ timeout: 10_000 }); await start.click(); } catch { /* already started */ }
  await page.waitForFunction(() => (window as unknown as { __jarvisReady?: boolean }).__jarvisReady === true, null, { timeout: 20_000 });
  const projectName = () => page.evaluate(() => (window as unknown as { __svea: { getState: () => { project: { name: string } } } }).__svea.getState().project.name);
  const before = await projectName();

  await page.keyboard.press('/');
  const chat = page.getByRole('dialog', { name: 'Pilot conversation' });
  const box = chat.getByRole('combobox', { name: 'Ask the pilot' });
  await expect(box).toBeFocused();
  const typed = 'place work';
  await box.fill(typed);
  const options = chat.getByRole('option');
  await expect(options.first()).toBeVisible();
  // The pointer rests on a suggestion: it lights up, but Enter still sends the typed line.
  await options.first().hover();
  await box.press('Enter');
  // The conversation records exactly the typed line (layout requests may be answered by the planner, not the brain).
  const lastAsked = () => page.evaluate(() => {
    const turns = (window as unknown as { __jarvis: { getState: () => { turns: { role: string; text: string }[] } } }).__jarvis.getState().turns;
    return [...turns].reverse().find(t => t.role === 'user')?.text ?? null;
  });
  await expect.poll(lastAsked).toBe(typed);
  expect(asked.every(q => q === typed)).toBe(true);
  expect(await projectName()).toBe(before);
  await expect(chat.getByRole('option', { selected: true })).toHaveCount(0);
});
