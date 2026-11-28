import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../../core/store';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { useLens } from '../../render/look/lensStore';
import { registerSpeaker, useJarvis, type BrainEvent, type JarvisPhase } from '../contract';
import { handle } from './router';

const spoken: string[] = [];
let phases: JarvisPhase[] = [];
let unsub: () => void = () => {};

beforeEach(() => {
  spoken.length = 0;
  useStore.getState().load(sampleWorkshopProject());
  useStore.setState({ view: 'orbit', selection: [], hover: null });
  useLens.getState().setLens('normal');
  useJarvis.setState({ phase: 'idle', smart: false, enabled: true, voiceOut: true, steps: [], reply: '', route: null, latency: {}, error: null });
  registerSpeaker(async t => { spoken.push(t); }, () => {});
  phases = [];
  unsub = useJarvis.subscribe((s, p) => { if (s.phase !== p.phase) phases.push(s.phase); });
});
afterEach(() => { unsub(); vi.unstubAllGlobals(); });

async function until(ok: () => boolean, ms = 4000) {
  const t = Date.now();
  while (!ok()) {
    if (Date.now() - t > ms) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}
const J = () => useJarvis.getState();

function sseResponse(events: BrainEvent[]) {
  const body = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    start(c) { for (let k = 0; k < bytes.length; k += 37) c.enqueue(bytes.slice(k, k + 37)); c.close(); },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('router', () => {
  it('reflex: runs the command, confirms in a few words, records latency', async () => {
    handle('Pilot, plan view', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(useStore.getState().view).toBe('plan');
    expect(spoken).toEqual(['Plan view.']);
    expect(J().heard).toBe('Pilot, plan view');
    expect(J().latency.route).toBeGreaterThanOrEqual(0);
    expect(J().latency.act).toBeGreaterThanOrEqual(0);
    expect(J().latency.total).toBeGreaterThanOrEqual(0);
    expect(phases).toEqual(['thinking', 'acting', 'speaking', 'idle']);
  });

  it('reflex edit: places through the planner and says so', async () => {
    handle('put a bench next to A2', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(spoken).toEqual(['Workbench placed.']);
    expect(useStore.getState().pastLabels.at(-1)).toBe('Pilot: place workbench');
  });

  it('none: asks to say again with two suggestions', async () => {
    handle('make it look nicer please', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(spoken).toEqual(['Say again.']);
    expect(J().reply.startsWith('Say again.')).toBe(true);
  });

  it('brain: streams steps and tools, executes each, confirms from the outcome when no words come', async () => {
    useJarvis.setState({ smart: true });
    const fetchMock = vi.fn(async () => sseResponse([
      { type: 'step', text: 'Free space near M4' },
      { type: 'tool', id: 'tu1', name: 'place', input: { asset: 'workbench', near: 'M4', why: 'Bench by the saw' } },
      { type: 'tool', id: 'tu2', name: 'command', input: { phrase: 'show traffic', why: 'Check flow' } },
      { type: 'done', ms: 900, model: 'test' },
    ]));
    vi.stubGlobal('fetch', fetchMock);
    handle('make space for a bench by the saw and show me the traffic afterwards', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.state).toContain('M4 Band saw');
    expect(useStore.getState().pastLabels.at(-1)).toBe('Pilot: place workbench');
    expect(useLens.getState().lens).toBe('flow');
    expect(J().steps.map(s => [s.text, s.status])).toEqual([['Free space near M4', 'done'], ['Bench by the saw', 'done'], ['Check flow', 'done']]);
    expect(spoken).toEqual(['Workbench placed. Traffic lens.']);
    expect(J().latency.brain_first).toBeGreaterThanOrEqual(0);
    expect(J().latency.brain_total).toBeGreaterThanOrEqual(0);
  });

  it('brain: speaks the model\'s sentences as they arrive', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      { type: 'say', text: 'Score is 91.' },
      { type: 'say', text: 'Conflicts cost most.' },
      { type: 'done', ms: 300, model: 'test' },
    ])));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(spoken).toEqual(['Score is 91.', 'Conflicts cost most.']);
    expect(J().reply).toBe('Score is 91. Conflicts cost most.');
  });

  it('brain off (503): falls back to say again and turns smart off', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"off"}', { status: 503 })));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(J().smart).toBe(false);
    expect(spoken).toEqual(['Say again.']);
  });

  it('offline: the brain cannot be reached, says so in a short line and keeps smart on', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(spoken).toEqual(['No connection. Basic commands only.']);
    expect(J().smart).toBe(true);
    handle('plan view', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(useStore.getState().view).toBe('plan');
  });

  it('a new request stops the reply still being spoken', async () => {
    let stops = 0;
    registerSpeaker(async t => { spoken.push(t); }, () => { stops++; });
    handle('plan view', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(stops).toBe(1);
  });

  it('a lone hesitation is not a request', async () => {
    handle('um', true);
    await new Promise(r => setTimeout(r, 50));
    expect(spoken).toEqual([]);
    expect(J().phase).toBe('idle');
    expect(J().route).toBeNull();
  });

  it('answers a status question about one item', async () => {
    handle('is M4 blocked', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(spoken[0]).toMatch(/^M4 (ready|tight|blocked)/);
  });

  it('brain command tool: a counted placement places every item', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      { type: 'tool', id: 'tu1', name: 'command', input: { phrase: 'fit two workbenches near storage without reducing the corridor', why: 'Benches by storage' } },
      { type: 'done', ms: 500, model: 'test' },
    ])));
    const before = useStore.getState().project.items.length;
    handle('place two benches near storage and keep the corridor clear', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(useStore.getState().project.items.length).toBe(before + 2);
    expect(spoken[0]).toMatch(/^Two workbenches placed\./);
  });

  it('brain: a blanket "delete everything" removes nothing, even when the model sends the removals', async () => {
    useJarvis.setState({ smart: true });
    const tags = ['M1', 'M2', 'M3', 'M4', 'A1'];
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      ...tags.map((t, k) => ({ type: 'tool' as const, id: `r${k}`, name: 'remove', input: { target: t, why: 'Clear hall' } })),
      { type: 'done', ms: 400, model: 'test' },
    ])));
    const before = useStore.getState().project.items.length;
    handle('delete everything', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(useStore.getState().project.items.length).toBe(before);
    expect(spoken).toEqual(['Name each item to remove.']);
  });

  it('brain: removals are capped per request', async () => {
    useJarvis.setState({ smart: true });
    const tags = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'A1', 'A2', 'A3'];
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      { type: 'tool', id: 'r1', name: 'remove', input: { targets: tags.slice(0, 6), why: 'Remove' } },
      { type: 'tool', id: 'r2', name: 'remove', input: { targets: tags.slice(6), why: 'Remove' } },
      { type: 'done', ms: 400, model: 'test' },
    ])));
    const before = useStore.getState().project.items.length;
    handle('get rid of the old machines', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(useStore.getState().project.items.length).toBe(before - 6);
    expect(spoken).toEqual(['Six items removed. Name each item to remove.']);
  });

  it('brain: "clear the hall" empties it in one step that one undo restores', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      { type: 'tool', id: 'c1', name: 'clear', input: { why: 'Empty the hall' } },
      { type: 'done', ms: 400, model: 'test' },
    ])));
    const before = useStore.getState().project.items;
    handle('clear the hall', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(useStore.getState().project.items.filter(i => !i.locked)).toHaveLength(0);
    useStore.getState().undo();
    expect(useStore.getState().project.items).toEqual(before);
  });

  it('brain: clear without an explicit request does nothing', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      { type: 'tool', id: 'c1', name: 'clear', input: { why: 'Empty the hall' } },
      { type: 'done', ms: 400, model: 'test' },
    ])));
    const before = useStore.getState().project.items.length;
    handle('make some room', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(useStore.getState().project.items.length).toBe(before);
  });

  it('brain: four benches in one place call land as one undo step, with several tools folded together', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      { type: 'tool', id: 'p1', name: 'place', input: { asset: 'Workbench', count: 4, arrange: 'wall', side: 'north', why: 'Benches on north wall' } },
      { type: 'tool', id: 'm1', name: 'edit', input: { action: 'rotate', targets: ['M4'], angle: 90, why: 'Turn the saw' } },
      { type: 'done', ms: 400, model: 'test' },
    ])));
    const st = useStore.getState();
    const before = st.project.items.length, past = st.past.length;
    handle('four workbenches along the north wall and turn M4', true);
    await until(() => J().phase === 'idle' && J().route === 'brain', 15000);
    expect(useStore.getState().project.items.length).toBe(before + 4);
    expect(useStore.getState().past.length).toBe(past + 1);
    useStore.getState().undo();
    expect(useStore.getState().project.items.length).toBe(before);
  }, 20000);

  it('reflex: "undo the last 3" steps back three changes', async () => {
    const st = useStore.getState();
    for (const deg of [10, 20, 30]) st.apply({ t: 'updateItems', patches: [{ id: st.project.items[0].id, patch: { rotation: deg } }] }, `Turn ${deg}`);
    const past = useStore.getState().past.length;
    handle('undo the last 3', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(useStore.getState().past.length).toBe(past - 3);
    expect(spoken.at(-1)).toBe('Undid three changes.');
  });

  it('interim: runs stable navigation early and does not repeat it on the final', async () => {
    handle('3d view', false);
    expect(useStore.getState().view).toBe('orbit');
    handle('plan view', false);
    await new Promise(r => setTimeout(r, 300));
    expect(useStore.getState().view).toBe('plan');
    expect(J().phase).toBe('listening');
    const pastBefore = useStore.getState().view;
    handle('plan view', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(pastBefore).toBe('plan');
    expect(spoken).toEqual(['Plan view.']);
  });

  it('interim: undoes a speculated lens when the final asks for something else', async () => {
    handle('show traffic', false);
    await new Promise(r => setTimeout(r, 300));
    expect(useLens.getState().lens).toBe('flow');
    handle('show traffic for the welded frame please and explain it', true);
    await until(() => J().phase === 'idle');
    expect(useLens.getState().lens).toBe('normal');
  });

  it('interim: unstable text runs nothing', async () => {
    handle('plan', false);
    await new Promise(r => setTimeout(r, 100));
    handle('plan a new line', false);
    await new Promise(r => setTimeout(r, 300));
    expect(useStore.getState().view).toBe('orbit');
  });
});
