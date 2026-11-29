import { expect, type Page } from '@playwright/test';

// Shared steps for the browser suites. Every test gets a fresh browser context, so storage starts empty.

/** Runs `fn` (the source of a function of the planner state) in the page and returns its result. */
export const S = <T = unknown>(p: Page, fn: string) => p.evaluate(`(${fn})(window.__svea.getState())`) as Promise<T>;

/** Calls `fn` (the source of a function of the planner state and every building with its live content) in the page. */
export const B = <T = unknown>(p: Page, fn: string) =>
  p.evaluate(`import("/src/core/site.ts").then(m => { const s = window.__svea.getState(); return (${fn})(s, m.resolvedBuildings(s.project)); })`) as Promise<T>;

/** GPU, driver and font noise that headless Chromium prints on some machines. */
const BENIGN = /font|WebGL|GPU stall|swiftshader|GL Driver|ReadPixels/i;

/** Collects page errors and console errors (minus driver noise) for a clean-console check at the end. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !BENIGN.test(m.text())) errors.push(`console: ${m.text()}`); });
  return errors;
}

/** Opens the app and starts on the sample site. */
export async function openSample(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start building' }).click();
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => S(page, 's => s.view'), { timeout: 20_000 }).toBe('site');
}

/** Steps into a building of the open site and shows it in plan. */
export async function enterBuilding(page: Page, id: string) {
  await page.evaluate(b => {
    const st = (window as unknown as { __svea: { getState: () => { apply: (op: object) => void; set: (p: object) => void } } }).__svea.getState();
    st.apply({ t: 'enterBuilding', id: b });
    st.set({ view: 'plan' });
  }, id);
  await expect(page.getByRole('tab', { name: /In building/ })).toBeVisible();
}

/** Switches a building to plan view with the view switcher. */
export async function showPlan(page: Page) {
  await page.getByRole('tablist', { name: 'View' }).getByRole('tab', { name: 'Plan' }).click();
  await expect.poll(() => S(page, 's => s.view')).toBe('plan');
}

/** Two animation frames: input handled and the result drawn. */
export const frame = (p: Page) => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

/** True once the latest edit is written to the browser's storage (nothing waiting or being written). */
export const saved = (p: Page) => () => p.evaluate('import("/src/services/autosave.ts").then(m => !m.unsavedWork())') as Promise<boolean>;

/** Clicks the canvas at each point (fractions of its box) until `done()` holds; `rearm` runs between misses. */
export async function clickUntil(page: Page, points: [number, number][], done: () => Promise<boolean>, rearm?: () => Promise<void>) {
  const box = (await page.locator('canvas').first().boundingBox())!;
  for (const [fx, fy] of points) {
    const x = box.x + box.width * fx, y = box.y + box.height * fy;
    await page.mouse.move(x - 20, y - 20);
    await page.mouse.move(x, y, { steps: 4 });
    await frame(page);
    await page.mouse.click(x, y);
    if (await expect.poll(done, { timeout: 1000 }).toBe(true).then(() => true, () => false)) return true;
    await rearm?.();
  }
  return false;
}

/** Starts recording the longest gap between 50 ms timer ticks: a blocked main thread shows up as a long gap. */
export async function startGapProbe(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __probe?: number; __gap: number };
    clearInterval(w.__probe);
    w.__gap = 0;
    let last = performance.now();
    w.__probe = window.setInterval(() => { const n = performance.now(); w.__gap = Math.max(w.__gap, n - last); last = n; }, 50);
  });
}
export const maxGap = (page: Page) => page.evaluate(() => Math.round((window as unknown as { __gap: number }).__gap));

/** Draw calls of one forced frame of the 3D view. */
export const drawCalls = (page: Page) => page.evaluate(`(async () => {
  const { sceneRef } = await import('/src/render/sceneRef.ts');
  sceneRef.invalidate();
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const st = sceneRef.scene && sceneRef.scene.__r3f && sceneRef.scene.__r3f.root.getState();
  return st ? st.gl.info.render.calls : -1;
})()`) as Promise<number>;

// ---------------------------------------------------------------- pilot

export interface Pilot { phase: string; reply: string; route: string | null; round: number; error: string | null }
export const pilot = (page: Page) => page.evaluate(() => {
  const j = (window as unknown as { __jarvis: { getState: () => Pilot } }).__jarvis.getState();
  return { phase: j.phase, reply: j.reply, route: j.route, round: j.round, error: j.error };
});

/** Waits until the pilot has finished the request in flight. */
export async function pilotIdle(page: Page, timeout = 30_000) {
  await page.waitForFunction(() => {
    const j = (window as unknown as { __jarvis: { getState: () => Pilot } }).__jarvis.getState();
    return j.phase === 'idle' && j.round === 0;
  }, null, { timeout, polling: 50 });
}

/** A message block as the page sends it to the brain. */
export type Block = {
  type: string; text?: string; tool_use_id?: string; content?: string; is_error?: boolean; id?: string; name?: string; input?: Record<string, unknown>;
};
export interface BrainCall { round: number; text: string; messages: { role: string; content: Block[] | string }[] }
/** What one canned round does: steps, tool calls and words, in order. */
export type RoundEvent = { type: 'step' | 'say'; text: string } | { type: 'tool'; name: string; input: Record<string, unknown> };

const sse = (events: unknown[]) => events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');

/**
 * Canned brain: round n of a request gets `rounds[n - 1]` (past the last, a closing "Done."), streamed as the server
 * would, ending with the model's whole turn. Status says the brain is reachable; speech endpoints answer empty.
 * Returns the calls it received, so a test can check what the page sent back after its tools ran.
 */
export async function stubBrain(page: Page, rounds: RoundEvent[][]): Promise<BrainCall[]> {
  const calls: BrainCall[] = [];
  let ids = 0;
  await page.route('**/api/jarvis/status', r => r.fulfill({ json: { smart: true, tts: false, stt: false, brain: 'claude' } }));
  await page.route('**/api/jarvis/tts', r => r.fulfill({ status: 204 }));
  await page.route('**/api/jarvis/stt-token', r => r.fulfill({ status: 204 }));
  await page.route('**/api/jarvis/brain', async r => {
    const body = (r.request().postDataJSON() ?? {}) as Partial<BrainCall>;
    const call: BrainCall = { round: Number(body.round ?? 1), text: String(body.text ?? ''), messages: body.messages ?? [] };
    calls.push(call);
    const round = rounds[call.round - 1] ?? [{ type: 'say', text: 'Done.' }];
    const events = round.map(e => (e.type === 'tool' ? { ...e, id: `toolu_stub_${++ids}` } : e));
    const content = events.flatMap((e): Block[] => (e.type === 'say' ? [{ type: 'text', text: e.text }] : 'id' in e ? [{ type: 'tool_use', id: e.id, name: e.name, input: e.input }] : []));
    const stop = content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    await r.fulfill({
      status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body: sse([...events, { type: 'turn', content, stop }, { type: 'done', ms: 40, model: 'stub' }]),
    }).catch(() => { /* the page moved on */ });
  });
  return calls;
}

/** Tool results in the last message of a brain call. */
export const toolResults = (c: BrainCall) => {
  const last = c.messages.at(-1);
  return Array.isArray(last?.content) ? last.content.filter(b => b.type === 'tool_result') : [];
};

/** Opens the assistant with its shortcut, sends `text` as a typed request and waits until the pilot has answered it. */
export async function ask(page: Page, text: string, timeout = 30_000) {
  const chat = page.getByRole('dialog', { name: 'Pilot conversation' });
  if (!(await chat.isVisible())) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('/');
    await expect(chat).toBeVisible();
  }
  const box = chat.getByRole('combobox', { name: 'Ask the pilot' });
  await box.fill(text);
  await box.press('Enter');
  await page.waitForFunction(asked => {
    const j = (window as unknown as { __jarvis: { getState: () => { phase: string; round: number; turns: { role: string; text: string }[] } } }).__jarvis.getState();
    const k = j.turns.findLastIndex(t => t.role === 'user' && t.text === asked);
    return k >= 0 && j.turns.slice(k + 1).some(t => t.role === 'pilot') && j.phase === 'idle' && j.round === 0;
  }, text, { timeout, polling: 50 });
  return chat;
}
