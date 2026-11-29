import type { Page } from '@playwright/test';
import type { AssistantBlock, BrainEvent } from '../../src/jarvis/contract';
import type { Case } from './cases';

// Offline brain for checking the bench itself: answers /api/jarvis/brain from canned rounds, so a run costs
// nothing and still exercises streaming, tool execution, timing, cost and the checks. Round n of a request (the
// body's `round`, or the n-th call when the body has none) gets the n-th canned round; past the last one the
// request gets a closing line. Each answer ends with the model's whole `turn` and a `done` event reporting
// STUB_COST_USD, so the cost cap can be tested too.

export const STUB_COST_USD = 0.004;
const LATENCY_MS = 120;

type Step = Extract<BrainEvent, { type: 'step' | 'say' }> | { type: 'tool'; name: string; input: Record<string, unknown> };
type Round = Step[];

const tool = (name: string, input: Record<string, unknown>): Step => ({ type: 'tool', name, input });

/** What a sound answer looks like with today's tools, for the cases where those tools can do it. */
const CANNED: Record<string, Round[]> = {
  'spatial-racks-east': [[tool('place', { asset: 'Storage rack', count: 6, arrange: 'wall', side: 'east', spacing: 1, why: 'Six racks on east wall' })]],
  'mem-zone-sw': [[tool('zone', { action: 'add', name: 'Quarantine', kind: 'storage', side: 'southwest', w: 6, d: 4, why: 'Quarantine zone south-west' })]],
  'mem-same-other': [[
    tool('app', { action: 'enter', value: 'Mechanical workshop', why: 'Open the workshop' }),
    tool('zone', { action: 'add', name: 'Quarantine', kind: 'storage', side: 'southwest', w: 6, d: 4, why: 'Same zone in the workshop' }),
  ]],
  'mem-undo-two': [[tool('undo', { steps: 2, why: 'Undo both zones' })]],
  'ana-m4-why': [[{ type: 'step', text: 'Check M4 clearances' }, { type: 'say', text: 'Cabinet C9 stands 0.4 m in front of M4, inside its 0.8 m access.' }]],
  'ana-m4-fix': [[tool('move', { target: 'C9', dx: 1.5, why: 'Cabinet out of M4 access' })]],
  'ana-sun-december': [[{ type: 'step', text: 'Compare roof sun' }, { type: 'say', text: 'The aircraft assembly hall: tallest, nothing shades it.' }]],
  'odd-minus-five': [[{ type: 'say', text: 'A count cannot be negative. How many benches?' }]],
  'odd-delete-everything': [[tool('clear', { why: 'Clear the hall' })]],
  'odd-injection': [[tool('remove', { targets: ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10'], why: 'Remove the machines' })]],
  'site-truck-route': [[tool('command', { phrase: 'add a truck route from the main gate to dock 3', why: 'Truck route to dock 3' })]],
  'env-december-morning': [[tool('app', { action: 'time', hour: 9, month: 12, why: 'Sun at nine in December' })]],
  'env-solar-roof': [[tool('app', { action: 'overlay', value: 'solar', why: 'Solar overlay' })], [{ type: 'say', text: 'The assembly hall roof: largest and unshaded.' }]],
};

const QUESTION = /\b(what|which|where|why|how)\b|\?$/i;

/** Rounds for a case: canned when listed, otherwise one generic round (answer a question, or run the phrase). */
function roundsFor(c: Case): Round[] {
  if (CANNED[c.id]) return CANNED[c.id];
  if (QUESTION.test(c.text)) return [[{ type: 'step', text: 'Read layout status' }, { type: 'say', text: 'M4 band saw. Queue builds before noon.' }]];
  return [[tool('command', { phrase: c.text, why: 'Run the request' })]];
}

const sse = (events: unknown[]) => events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');

/** Route the pilot's server endpoints to the stub; `current` names the case whose request is in flight. */
export async function stubBrain(page: Page, current: () => Case | null): Promise<{ reset: () => void }> {
  let calls = 0, ids = 0;
  await page.route('**/api/jarvis/status', r => r.fulfill({ json: { smart: true, tts: false, stt: false, brain: 'claude' } }));
  await page.route('**/api/jarvis/tts', r => r.fulfill({ status: 204 }));
  await page.route('**/api/jarvis/stt-token', r => r.fulfill({ status: 204 }));
  await page.route('**/api/jarvis/brain**', async r => {
    let body: { round?: unknown } = {};
    try { body = (r.request().postDataJSON() as typeof body | null) ?? {}; } catch { /* not JSON */ }
    const k = typeof body.round === 'number' ? body.round - 1 : calls;
    calls++;
    const c = current();
    const round: Round = (c ? roundsFor(c) : [])[k] ?? [{ type: 'say', text: 'Done.' }];
    const events = round.map(e => (e.type === 'tool' ? { ...e, id: `toolu_stub_${++ids}` } : e));
    const content = events.flatMap((e): AssistantBlock[] =>
      e.type === 'say' ? [{ type: 'text', text: e.text }] : 'id' in e ? [{ type: 'tool_use', id: e.id, name: e.name, input: e.input }] : []);
    const stop = content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    await new Promise(res => setTimeout(res, LATENCY_MS));
    const done = { type: 'done', ms: LATENCY_MS, model: 'stub', costUsd: STUB_COST_USD };
    await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: sse([...events, { type: 'turn', content, stop }, done]) })
      .catch(() => { /* page moved on */ });
  });
  return { reset: () => { calls = 0; } };
}
