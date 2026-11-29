import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Pilot test lab: drives spoken phrases through the dev hook (window.__jarvisHeard), checks that the planner
// changed where expected, that steps and the reply render, and that the console stays clean.
// The brain, speech and transcription endpoints are stubbed so a run never calls a paid service;
// set JARVIS_LIVE=1 to use the real server instead. Screenshots go to config.metadata.shots (or test-results/jarvis).

interface Probe {
  view: string; building: string | null; lens: string; simOn: boolean; playing: boolean; demand: number | null;
  showFlow: boolean; items: number; a5x: number | null; m4rot: number | null;
}
interface Pilot {
  phase: string; reply: string; route: string | null; steps: { text: string; status: string }[];
  latency: Record<string, number>; error: string | null;
}
interface Phrase { text: string; expect: (before: Probe, after: Probe, pilot: Pilot) => boolean; why: string }

const LIVE = process.env.JARVIS_LIVE === '1';

/** Item count before the last multi-item placement, so the undo after it can check that all of them went. */
let beforeBatch = -1;

const PHRASES: Phrase[] = [
  { text: 'go to site', why: 'view is site', expect: (_, a) => a.view === 'site' },
  { text: 'enter mechanical workshop', why: 'inside the workshop (M4 present)', expect: (_, a) => (a.view === 'orbit' || a.view === 'plan') && a.m4rot !== null },
  { text: 'plan view', why: 'view is plan', expect: (_, a) => a.view === 'plan' },
  { text: '3d view', why: 'view is orbit', expect: (_, a) => a.view === 'orbit' },
  { text: 'show traffic', why: 'traffic lens on', expect: (_, a) => a.lens === 'flow' },
  { text: 'normal view', why: 'lens back to normal', expect: (_, a) => a.lens === 'normal' },
  { text: 'play a day', why: 'day simulation playing', expect: (_, a) => a.simOn && a.playing },
  { text: '3x demand', why: 'demand factor 3', expect: (_, a) => a.demand === 3 },
  { text: 'turn on flow', why: 'flows shown', expect: (_, a) => a.showFlow },
  { text: 'place a workbench near M4', why: 'one more item', expect: (b, a) => a.items === b.items + 1 },
  // Several of one item land in one call and come back out with one undo. Only spots that pass the layout checks
  // are used, so the dense sample wall may take fewer than four; a shortfall is reported as "N of 4".
  {
    text: 'place four workbenches along the north wall', why: 'one to four more items, a shortfall named in the reply',
    expect: (b, a, p) => {
      beforeBatch = b.items;
      const n = a.items - b.items;
      return n >= 1 && n <= 4 && (n === 4 || p.reply.includes(`${n} of 4`));
    },
  },
  { text: 'undo', why: 'all of them gone in one step', expect: (_, a) => a.items === beforeBatch },
  // A5 (quality control) has free floor to its right; tighter spots are refused by the layout checks.
  { text: 'move A5 1 m right', why: 'A5 x +1 m', expect: (b, a) => b.a5x !== null && a.a5x !== null && Math.abs(a.a5x - b.a5x - 1) < 0.35 },
  { text: 'rotate M4 90', why: 'M4 rotated', expect: (b, a) => a.m4rot !== null && a.m4rot !== b.m4rot },
  { text: 'undo', why: 'M4 rotation restored', expect: (b, a) => a.m4rot !== null && a.m4rot !== b.m4rot },
  { text: 'what is the bottleneck', why: 'spoken answer', expect: (_, __, p) => p.reply.trim().length > 0 },
  // Open question for the brain: with the stub it must stream steps and the canned answer.
  { text: 'why is the morning shift slower than the afternoon', why: 'brain answers', expect: (_, __, p) => LIVE ? p.reply.trim().length > 0 : p.route === 'brain' && p.reply.startsWith('M4 band saw') },
  { text: 'walk', why: 'view is walk', expect: (_, a) => a.view === 'walk' },
];

const PROBE = `(async () => {
  const st = window.__svea.getState();
  const lens = (await import('/src/render/look/lensStore.ts')).useLens.getState().lens;
  const sim = (await import('/src/sim/simStore.ts')).useSimStore.getState();
  const find = l => st.project.items.find(i => i.label === l);
  return {
    view: st.view, building: st.project.activeBuildingId ?? null, lens, simOn: !!sim.on, playing: !!sim.playing,
    demand: sim.scenario ? sim.scenario.demandFactor : null, showFlow: !!st.showFlow, items: st.project.items.length,
    a5x: find('A5') ? find('A5').position.x : null, m4rot: find('M4') ? find('M4').rotation : null,
  };
})()`;

const probe = (page: Page) => page.evaluate(PROBE) as Promise<Probe>;
const pilot = (page: Page) => page.evaluate(() => {
  const j = (window as unknown as { __jarvis: { getState: () => Pilot } }).__jarvis.getState();
  return { phase: j.phase, reply: j.reply, route: j.route, steps: j.steps.map(s => ({ text: s.text, status: s.status })), latency: { ...j.latency }, error: j.error };
});

function sse(events: unknown[]) {
  return events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
}

/** Canned brain: answers questions, otherwise runs the phrase as one app command. A request that says "slowly" hangs. */
async function stubServer(page: Page) {
  await page.route('**/api/jarvis/status', r => r.fulfill({ json: { smart: true, tts: false, stt: false, brain: 'claude' } }));
  await page.route('**/api/jarvis/tts', r => r.fulfill({ status: 204 }));
  await page.route('**/api/jarvis/stt-token', r => r.fulfill({ status: 204 }));
  let brainCalls = 0;
  await page.route('**/api/jarvis/brain', async r => {
    let body: { text?: string; round?: number } = {};
    try { body = r.request().postDataJSON() as typeof body; } catch { /* not json */ }
    const text = String(body.text ?? '');
    if (/\bslowly\b/i.test(text)) { await new Promise(res => setTimeout(res, 20_000)); await r.abort().catch(() => {}); return; }
    // Each answer ends with its `turn`, which the page keeps as the conversation; a follow-up round
    // (tool results coming back) just ends the request.
    const answer = 'M4 band saw. Queue builds before noon.';
    const id = `toolu_stub_${++brainCalls}`;
    const input = { phrase: text, why: 'Run the request' };
    const events = (body.round ?? 1) > 1
      ? [{ type: 'turn', content: [{ type: 'text', text: 'Done.' }], stop: 'end_turn' }, { type: 'done', ms: 60, model: 'stub' }]
      : /\b(what|which|where|why|how)\b|\?$/i.test(text)
        ? [{ type: 'step', text: 'Read layout status' }, { type: 'step', text: 'Compare station loads' }, { type: 'say', text: answer },
          { type: 'turn', content: [{ type: 'text', text: answer }], stop: 'end_turn' }, { type: 'done', ms: 120, model: 'stub' }]
        : [{ type: 'tool', id, name: 'command', input }, { type: 'say', text: 'Done.' },
          { type: 'turn', content: [{ type: 'tool_use', id, name: 'command', input }, { type: 'text', text: 'Done.' }], stop: 'tool_use' }, { type: 'done', ms: 90, model: 'stub' }];
    await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: sse(events) });
  });
}

/** Pilot cam, avatar, bubble, walk pill and conversation against the other chrome: returns the names of anything they overlap. */
async function overlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const mine = Array.from(document.querySelectorAll('[data-pilot], [data-pilot] > *'))
      .filter(e => !e.classList.contains('sr-only') && getComputedStyle(e).visibility !== 'hidden')
      .map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
    const vw = innerWidth, vh = innerHeight;
    const named = (el: Element) => el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent ?? '').trim().slice(0, 24) || el.tagName;
    const others: { name: string; r: DOMRect }[] = [];
    document.querySelectorAll('[data-chrome], .dock, .view-pill, .top-right, aside[aria-label="Sidebar"]').forEach(el => {
      if (el.closest('[data-pilot]')) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.width * r.height > vw * vh * 0.4) return;
      if (getComputedStyle(el).visibility === 'hidden' || getComputedStyle(el).opacity === '0') return;
      others.push({ name: named(el), r });
    });
    document.querySelectorAll('button[title^="Walk to"], [role="img"][aria-label^="Facing"]').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) others.push({ name: named(el), r });
    });
    const tag = document.querySelector('input[aria-label="Tag"]');
    const card = tag?.closest('[class*="card"]');
    if (card) others.push({ name: 'Inspector', r: card.getBoundingClientRect() });
    const hit = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const out = new Set<string>();
    for (const m of mine) for (const o of others) if (hit(m, o.r)) out.add(o.name);
    for (const m of mine) if (m.left < 0 || m.top < 0 || m.right > vw || m.bottom > vh) out.add('viewport edge');
    return [...out];
  });
}

/** Overlaps once the layout has settled (the pilot re-fits itself a moment after a resize or a view change). */
async function settledOverlaps(page: Page): Promise<string[]> {
  let last: string[] = [];
  await expect.poll(async () => (last = await overlaps(page)), { timeout: 2500 }).toEqual([]).catch(() => {});
  return last;
}

test('pilot follows spoken commands', async ({ page }, info) => {
  test.setTimeout(240_000);
  const shots = String((info.config.metadata as { shots?: string })?.shots ?? 'test-results/jarvis');
  mkdirSync(shots, { recursive: true });

  const errors: string[] = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  if (!LIVE) await stubServer(page);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  const start = page.getByRole('button', { name: 'Start building' });
  try { await start.waitFor({ timeout: 10_000 }); await start.click(); } catch { /* already started */ }
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __jarvisHeard?: unknown }).__jarvisHeard === 'function', null, { timeout: 20_000 });
  await page.waitForFunction(() => (window as unknown as { __jarvisReady?: boolean }).__jarvisReady === true, null, { timeout: 20_000 })
    .catch(() => { errors.push('core never reported ready'); });
  await expect(page.locator('section[aria-label="Pilot"]')).toBeVisible();

  // Controls: voice-out toggle and collapse to the helmet button.
  const voiceOut = () => page.evaluate(() => (window as unknown as { __jarvis: { getState: () => { voiceOut: boolean } } }).__jarvis.getState().voiceOut);
  const was = await voiceOut();
  await page.getByRole('button', { name: 'Spoken replies' }).click();
  expect.soft(await voiceOut(), 'voice-out toggles').toBe(!was);
  await page.getByRole('button', { name: 'Spoken replies' }).click();
  await page.getByRole('button', { name: 'Hide pilot' }).click();
  await expect(page.getByRole('button', { name: 'Show pilot' })).toBeVisible();
  await page.screenshot({ path: join(shots, 'collapsed-1280x720.png') });
  await page.getByRole('button', { name: 'Show pilot' }).click();
  await expect(page.locator('section[aria-label="Pilot"]')).toBeVisible();

  const results: { phrase: string; ok: boolean; why: string; route: string | null; routeMs: number | null; totalMs: number | null; wallMs: number; reply: string; steps: string[]; rendered: boolean }[] = [];

  for (const ph of PHRASES) {
    const before = await probe(page);
    await page.evaluate(() => (window as unknown as { __jarvis: { getState: () => { set: (p: object) => void } } }).__jarvis.getState()
      .set({ reply: '', steps: [], route: null, latency: {}, error: null }));
    const t0 = Date.now();
    await page.evaluate(t => (window as unknown as { __jarvisHeard: (t: string, f?: boolean) => void }).__jarvisHeard(t, true), ph.text);
    let p: Pilot = await pilot(page);
    try {
      await page.waitForFunction(() => {
        const j = (window as unknown as { __jarvis: { getState: () => Pilot } }).__jarvis.getState();
        return j.route !== null && (j.phase === 'idle' || j.phase === 'speaking') && (j.reply !== '' || j.steps.length > 0 || j.error !== null);
      }, null, { timeout: LIVE ? 25_000 : 12_000, polling: 50 });
    } catch { /* recorded as a failure below */ }
    const wallMs = Date.now() - t0;
    // An edit can land a moment after the reply (the pilot's hand reaches first): wait for it, briefly.
    let ok = false;
    await expect.poll(async () => (ok = ph.expect(before, await probe(page), p = await pilot(page))), { timeout: 3000 }).toBe(true).catch(() => {});

    // What the pilot reports must be on screen.
    const panel = page.locator('section[aria-label="Pilot"]');
    const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const onScreen = async () => {
      p = await pilot(page);
      if (!p.reply && !p.steps.length) return false;
      if (p.reply && !(await panel.getByText(p.reply, { exact: false }).count())) return false;
      // Steps that only repeat the reply are folded into it; once the reply lands only failed steps stay up.
      const settled = !!p.reply && p.phase !== 'thinking' && p.phase !== 'acting';
      const own = p.steps.filter(st => !(p.reply && norm(p.reply).startsWith(norm(st.text))) && (!settled || st.status === 'failed')).length;
      return (await panel.locator('[aria-label="Steps"] li').count()) === Math.min(own, 3);
    };
    let rendered = false;
    await expect.poll(async () => (rendered = await onScreen()), { timeout: 2000 }).toBe(true).catch(() => {});

    results.push({
      phrase: ph.text, ok, why: ph.why, route: p.route, routeMs: p.latency.route ?? null, totalMs: p.latency.total ?? null, wallMs,
      reply: p.reply || p.error || '', steps: p.steps.map(s => `${s.status === 'done' ? '✓' : s.status === 'failed' ? '✕' : '•'} ${s.text}`), rendered,
    });
    expect.soft(ok, `"${ph.text}": ${ph.why} (reply: ${p.reply || p.error || 'none'})`).toBe(true);
    expect.soft(rendered, `"${ph.text}": reply and steps on screen`).toBe(true);

    if (ph.text.startsWith('why is the morning')) {
      const o1 = await settledOverlaps(page);
      await page.screenshot({ path: join(shots, 'panel-1280x720.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
      const o2 = await settledOverlaps(page);
      await page.screenshot({ path: join(shots, 'panel-1440x900.png') });
      await page.setViewportSize({ width: 1920, height: 1080 });
      const o3 = await settledOverlaps(page);
      await page.screenshot({ path: join(shots, 'panel-1920x1080.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
      expect.soft(o1, 'panel overlaps at 1280x720').toEqual([]);
      expect.soft(o2, 'panel overlaps at 1440x900').toEqual([]);
      expect.soft(o3, 'panel overlaps at 1920x1080').toEqual([]);
      writeFileSync(join(shots, 'overlaps.json'), JSON.stringify({ '1280x720': o1, '1440x900': o2, '1920x1080': o3 }, null, 2));
    }
  }

  // Walk view: the cam folds to the round avatar (the pilot walks in the world), steps and reply sit above the walk chips.
  const walkView = (await probe(page)).view;
  if (walkView === 'walk') await expect.soft(page.locator('[data-pilot][data-avatar] button'), 'avatar in walk view').toHaveCount(1);
  await page.screenshot({ path: join(shots, 'walk-1440x900.png') });
  await page.setViewportSize({ width: 1280, height: 720 });
  const walkOverlaps = await settledOverlaps(page);
  await page.screenshot({ path: join(shots, 'walk-1280x720.png') });
  if (walkView === 'walk') {
    expect.soft(await page.locator('[data-pilot] canvas').count(), 'no cam figure in walk view').toBe(0);
    expect.soft(walkOverlaps, 'walk pill overlaps').toEqual([]);
  }

  writeFileSync(join(shots, 'results.json'), JSON.stringify({ live: LIVE, results, errors }, null, 2));
  console.log('\nphrase | ok | route | route ms | total ms | wall ms | reply');
  for (const r of results) console.log(`${r.phrase} | ${r.ok ? 'PASS' : 'FAIL'}${r.rendered ? '' : ' (not rendered)'} | ${r.route} | ${r.routeMs ?? '-'} | ${r.totalMs ?? '-'} | ${r.wallMs} | ${r.reply}`);
  console.log('console errors:', JSON.stringify(errors));
  expect.soft(errors, 'console errors').toEqual([]);
});

test('typed requests share the pilot conversation', async ({ page }, info) => {
  test.setTimeout(120_000);
  const shots = String((info.config.metadata as { shots?: string })?.shots ?? 'test-results/jarvis');
  mkdirSync(shots, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  if (!LIVE) await stubServer(page);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  const start = page.getByRole('button', { name: 'Start building' });
  try { await start.waitFor({ timeout: 10_000 }); await start.click(); } catch { /* already started */ }
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForFunction(() => (window as unknown as { __jarvisReady?: boolean }).__jarvisReady === true, null, { timeout: 20_000 });
  const idle = () => page.waitForFunction(() => (window as unknown as { __jarvis: { getState: () => Pilot } }).__jarvis.getState().phase === 'idle', null, { timeout: 15_000 });

  // One keystroke opens it; an empty conversation offers three requests.
  await page.keyboard.press('/');
  const chat = page.getByRole('dialog', { name: 'Pilot conversation' });
  await expect(chat).toBeVisible();
  const box = chat.getByRole('combobox', { name: 'Ask the pilot' });
  await expect(box).toBeFocused();
  await expect(chat.getByRole('group', { name: 'Examples' }).getByRole('button')).toHaveCount(3);
  const sizes = [[1280, 720], [1440, 900], [1920, 1080]] as const;
  const check = async (label: string) => {
    for (const [w, h] of sizes) {
      await page.setViewportSize({ width: w, height: h });
      expect.soft(await settledOverlaps(page), `conversation (${label}) overlaps at ${w}x${h}`).toEqual([]);
      await page.screenshot({ path: join(shots, `chat-${label}-${w}x${h}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 720 });
  };
  await check('empty');

  // Typed requests go to the pilot: a local command, then a question for the model, in one scrollback.
  await box.fill('plan view');
  await box.press('Enter');
  await idle();
  expect.soft(await page.evaluate(() => (window as unknown as { __svea: { getState: () => { view: string } } }).__svea.getState().view)).toBe('plan');
  await box.fill('why is the morning shift slower than the afternoon');
  await box.press('Enter');
  await idle();
  const log = chat.getByRole('list', { name: 'Conversation' });
  await expect(log.getByText('You: plan view', { exact: true })).toBeVisible();
  if (!LIVE) await expect(log.getByText('M4 band saw. Queue builds before noon.')).toBeVisible();
  const turns = await page.evaluate(() => (window as unknown as { __jarvis: { getState: () => { turns: { role: string; typed?: boolean }[] } } }).__jarvis.getState().turns);
  expect.soft(turns.filter(t => t.role === 'user').every(t => t.typed), 'typed turns are marked typed').toBe(true);
  // The cam's caption stands down while the conversation shows the same answer.
  await expect(page.locator('section[aria-label="Pilot"] [aria-label="Steps"]')).toHaveCount(0);
  await check('answered');

  // A request that runs on can be stopped; it is marked as such and typing carries on.
  if (!LIVE) {
    await box.fill('think this through slowly');
    await box.press('Enter');
    const stop = chat.getByRole('button', { name: 'Stop' });
    await expect(stop).toBeVisible();
    await page.screenshot({ path: join(shots, 'chat-working-1280x720.png') });
    await stop.click();
    await idle();
    await expect(log.getByText('Stopped', { exact: true })).toBeVisible();
    await expect(box).toBeFocused();
  }

  await box.press('Escape');
  await expect(chat).toHaveCount(0);
  expect.soft(errors, 'console errors').toEqual([]);
});
