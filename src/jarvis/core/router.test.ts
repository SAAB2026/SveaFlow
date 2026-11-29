import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../../core/store';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { useLens } from '../../render/look/lensStore';
import { registerSpeaker, useJarvis, type AssistantBlock, type BrainEvent, type BrainMessage, type JarvisPhase } from '../contract';
import { checkConversation } from '../../../server/jarvis/conversation';
import { dropNotes, pendingNotes } from './context';
import { handle, offers, resetConversation } from './router';

const spoken: string[] = [];
let phases: JarvisPhase[] = [];
let unsub: () => void = () => {};

beforeEach(() => {
  spoken.length = 0;
  useStore.getState().load(sampleWorkshopProject());
  useStore.setState({ view: 'orbit', selection: [], hover: null });
  useLens.getState().setLens('normal');
  useJarvis.setState({ phase: 'idle', smart: false, limit: false, enabled: true, voiceOut: true, steps: [], reply: '', route: null, latency: {}, error: null, turns: [], round: 0 });
  resetConversation();
  dropNotes(pendingNotes().length);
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

  it('none: without the brain, a request only it could handle says so', async () => {
    handle('make it look nicer please', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(spoken).toEqual(['Not a local command.']);
    expect(J().reply).toMatch(/^Not a local command\./); // with suggestions only when they clearly match
  });

  it('a new request clears the last answer at once', async () => {
    useJarvis.setState({ reply: 'Score is 91.' });
    let first: string | null = null;
    const unsub2 = useJarvis.subscribe(s => { if (first === null && s.phase === 'thinking') first = s.reply; });
    handle('plan view', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    unsub2();
    expect(first).toBe('');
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
    expect(body).toMatchObject({ text: 'make space for a bench by the saw and show me the traffic afterwards', round: 1 });
    const opening = (body.messages as { content: { text: string }[] }[])[0].content.map(b => b.text).join(' ');
    expect(opening).toContain('M4 Band saw');
    expect(opening).toContain('Request: make space for a bench');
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

  it('brain off (503): says it is not a local command and turns smart off', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"off"}', { status: 503 })));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(J().smart).toBe(false);
    expect(J().limit).toBe(false);
    expect(spoken).toEqual(['Not a local command.']);
  });

  it('never offers a project-replacing action as a way out of a failure', () => {
    expect(offers(['Load Airfield', 'Show traffic', 'Open presets', 'load assembly campus', 'Plan view'])).toEqual(['Show traffic', 'Plan view']);
  });

  it('a passing brain error still invites a retry', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([{ type: 'error', message: 'Brain unavailable.' }])));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(J().smart).toBe(true);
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

  it('brain command tool: a counted placement places what fits and says how many', async () => {
    useJarvis.setState({ smart: true });
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      { type: 'tool', id: 'tu1', name: 'command', input: { phrase: 'fit two workbenches near storage without reducing the corridor', why: 'Benches by storage' } },
      { type: 'done', ms: 500, model: 'test' },
    ])));
    const before = useStore.getState().project.items.length;
    handle('place two benches near storage and keep the corridor clear', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    // The storage side of the sample workshop has room for one more bench, clear of the corridor.
    expect(useStore.getState().project.items.length).toBe(before + 1);
    expect(spoken[0]).toMatch(/^Placed 1 of 2\. Tool store full\./);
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

  it('brain: a bulk remove or move needs a request that asks for it', async () => {
    useJarvis.setState({ smart: true });
    const events = (action: string): BrainEvent[] => [
      { type: 'tool', id: `b_${action}`, name: 'bulk', input: { action, where: { asset: 'all' }, dx: 2, dy: 0, why: 'Everything' } },
      { type: 'done', ms: 400, model: 'test' },
    ];
    const count = () => useStore.getState().project.items.length;
    const xs = () => useStore.getState().project.items.map(i => i.position.x).join();
    const before = count(), at = xs();
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(events('remove'))));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(count()).toBe(before);
    expect(spoken).toEqual(['Say what to remove.']);
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(events('move'))));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(xs()).toBe(at);
    expect(spoken.at(-1)).toBe('Say what to change.');
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(events('select'))));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(spoken.at(-1)).not.toMatch(/^Say what/); // selecting changes nothing
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(events('remove'))));
    handle('remove all the equipment from this hall please', true);
    await until(() => J().phase === 'idle' && J().route === 'brain');
    expect(count()).toBeLessThan(before);
  }, 20000);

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

  it('brain: a counted place call lands what fits as one undo step, with several tools folded together', async () => {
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
    // The north wall holds two benches clear of the doorways and machines.
    expect(useStore.getState().project.items.length).toBe(before + 2);
    expect(spoken[0]).toBe('Placed 2 of 4. North wall full. One turned.');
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

// ---- conversation and loop ----

type Body = { text: string; round: number; messages: BrainMessage[] };
type Script = (body: Body, call: number) => BrainEvent[] | Response | Promise<BrainEvent[] | Response>;

/** A brain server stand-in: answers each round from the script and checks every conversation the way the server does. */
function brainServer(script: Script) {
  const bodies: Body[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Body;
    bodies.push(body);
    const checked = checkConversation(body.messages);
    if (!checked.ok) throw new Error(`server would refuse: ${checked.error}`);
    const out = await script(body, bodies.length - 1);
    return out instanceof Response ? out : sseResponse(out);
  });
  vi.stubGlobal('fetch', fetchMock);
  return bodies;
}

const turnOf = (...content: AssistantBlock[]): BrainEvent => ({ type: 'turn', content, stop: content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn' });
/** A spoken answer as the server streams it: the sentence, then the turn holding it. */
const answer = (text: string): BrainEvent[] => [{ type: 'say', text }, turnOf({ type: 'text', text }), { type: 'done', ms: 1, model: 't' }];
const think = (sig: string): AssistantBlock => ({ type: 'thinking', thinking: '', signature: sig });
const call = (id: string, name: string, input: Record<string, unknown>): AssistantBlock => ({ type: 'tool_use', id, name, input });
const toolEv = (b: AssistantBlock): BrainEvent => (b.type === 'tool_use' ? { type: 'tool', id: b.id, name: b.name, input: b.input } : { type: 'say', text: '' });
const textOf = (m: BrainMessage) => m.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n');
const bench = call('tu_b1', 'place', { asset: 'Workbench', near: 'M4', why: 'Bench by the saw' });
const ask = async (text: string) => {
  handle(text, true);
  await until(() => J().phase === 'idle' && J().route === 'brain', 8000);
};

describe('conversation', { timeout: 20000 }, () => {
  beforeEach(() => useJarvis.setState({ smart: true }));

  it('remembers the conversation: the next request carries the earlier turns, reasoning unchanged, and only what changed', async () => {
    const bodies = brainServer((_b, k) => (k === 0
      ? [toolEv(bench), turnOf(think('sig-1'), bench), { type: 'done', ms: 1, model: 't' }]
      : answer('Done.')));
    const items = useStore.getState().project.items.length;
    await ask('make space for a bench by the saw and keep the aisle');
    expect(useStore.getState().project.items.length).toBe(items + 1);
    expect(bodies).toHaveLength(1); // every call worked: no follow-up round
    await ask('now do the same by the other machine please');
    expect(bodies).toHaveLength(2);
    const [first, second] = bodies;
    expect(second.round).toBe(1);
    expect(second.messages).toHaveLength(3);
    expect(second.messages.slice(0, 1)).toEqual(first.messages);
    expect(second.messages[1]).toEqual({ role: 'assistant', content: [think('sig-1'), bench] });
    const next = second.messages[2];
    // The deferred result opens the next request, then what changed, then the request.
    expect(next.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_b1' });
    expect(textOf(next)).toMatch(/^Layout changes:\n/m);
    expect(textOf(next)).toMatch(/^\+ \S+ Workbench\|/m);
    expect(textOf(next)).toContain('Request: now do the same by the other machine please');
    expect(textOf(next)).not.toContain('Catalogue');
    expect(textOf(next).length).toBeLessThan(textOf(first.messages[0]).length / 2);
  });

  it('sends failed results straight back and keeps going until the model is done', async () => {
    const bad = call('tu_x', 'place', { asset: 'Unicorn stable', why: 'Unicorns' });
    const rounds: number[] = [];
    useJarvis.subscribe(s => { if (s.round && rounds[rounds.length - 1] !== s.round) rounds.push(s.round); });
    const bodies = brainServer((_b, k) => (k === 0
      ? [toolEv(bad), turnOf(think('s1'), bad), { type: 'done', ms: 1, model: 't' }]
      : k === 1
        ? [toolEv(bench), turnOf(think('s2'), bench), { type: 'done', ms: 1, model: 't' }]
        : answer('x')));
    await ask('put a unicorn stable somewhere sensible');
    expect(bodies).toHaveLength(2); // the second round worked, so its result waits
    const follow = bodies[1];
    expect(follow.round).toBe(2);
    expect(follow.text).toBe('put a unicorn stable somewhere sensible');
    expect(follow.messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_x', is_error: true });
    expect(rounds).toEqual([1, 2]);
    expect(J().round).toBe(0);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatch(/^Workbench placed\./); // the failure was fixed, so only the outcome is spoken
  });

  it('follows up at once when the model builds something to work on, with one confirmation at the end', async () => {
    const zone = call('tu_z', 'zone', { action: 'add', name: 'Inspection', kind: 'work', side: 'southeast', w: 4, d: 3, why: 'Inspection corner' });
    const bodies = brainServer((_b, k) => (k === 0
      ? [toolEv(zone), turnOf(think('s1'), zone), { type: 'done', ms: 1, model: 't' }]
      : [toolEv(bench), turnOf(think('s2'), bench), { type: 'done', ms: 1, model: 't' }]));
    await ask('set up an inspection corner with a bench in it');
    expect(bodies.map(b => b.round)).toEqual([1, 2]);
    expect(bodies[1].messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_z' });
    expect(spoken).toEqual(['Zone added. Workbench placed.']);
  });

  it('asks again shortly when the server is still finishing the last call, and the brain stays on', async () => {
    const bodies = brainServer((_b, k) => (k < 2 ? new Response(JSON.stringify({ error: 'Busy.' }), { status: 429 }) : answer('Score 91.')));
    await ask('why is the score not higher');
    expect(bodies).toHaveLength(3);
    expect(spoken).toEqual(['Score 91.']);
    expect(J().smart).toBe(true);
  });

  it('follows up at once when a request for many got a single placement', async () => {
    const bodies = brainServer((_b, k) => (k === 0
      ? [toolEv(bench), turnOf(bench), { type: 'done', ms: 1, model: 't' }]
      : answer('One fits there.')));
    await ask('fill the space by the saw with workbenches');
    expect(bodies.map(b => b.round)).toEqual([1, 2]);
    expect(spoken).toEqual(['One fits there.']);
  });

  it('does not speak notes written beside calls, and follows up because the model is mid-plan', async () => {
    const bodies = brainServer((_b, k) => (k === 0
      ? [{ type: 'say', text: 'Bench first.' }, toolEv(bench), turnOf({ type: 'text', text: 'Bench first.' }, bench), { type: 'done', ms: 1, model: 't' }]
      : answer('All set.')));
    await ask('make space for a bench by the saw and keep the aisle');
    expect(bodies.map(b => b.round)).toEqual([1, 2]);
    expect(spoken).toEqual(['All set.']);
  });

  it('answers a call the server could not pass on with an error, and follows up', async () => {
    const skipped = call('tu_s', 'move', { target: 42 });
    const bodies = brainServer((_b, k) => (k === 0
      ? [turnOf(skipped), { type: 'done', ms: 1, model: 't' }]
      : answer('Which item?')));
    await ask('shift the thing over by the far wall a bit');
    expect(bodies[1].messages[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 'tu_s', content: 'Not run: the input did not match the tool.', is_error: true });
    expect(spoken).toEqual(['Which item?']);
  });

  it('stops after eight rounds and tells the model on the last one', async () => {
    const bodies = brainServer((_b, k) => {
      const b = call(`tu_${k}`, 'place', { asset: 'Unicorn stable', why: 'Again' });
      return [toolEv(b), turnOf(b), { type: 'done', ms: 1, model: 't' }];
    });
    await ask('put a unicorn stable somewhere sensible');
    expect(bodies).toHaveLength(8);
    expect(textOf(bodies[7].messages.at(-1)!)).toContain('Last turn for this request');
    expect(bodies.slice(0, 7).every(b => !textOf(b.messages.at(-1)!).includes('Last turn'))).toBe(true);
    // The last results wait for the next request, so the conversation stays whole.
    brainServer(() => answer('Score 91.'));
    await ask('why is the score not higher');
  });

  it('a new request interrupts the loop and the conversation stays valid', async () => {
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const bad = call('tu_x', 'place', { asset: 'Unicorn stable', why: 'Unicorns' });
    const bodies = brainServer(async (_b, k) => {
      if (k === 0) return [toolEv(bad), turnOf(think('s1'), bad), { type: 'done', ms: 1, model: 't' }];
      if (k === 1) { await held; return answer('late'); }
      return answer('Score 91.');
    });
    handle('put a unicorn stable somewhere sensible', true);
    await until(() => bodies.length === 2);
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && spoken.includes('Score 91.'));
    release();
    // The interrupted round's results still answer the first call.
    expect(bodies[2].messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_x', is_error: true });
    expect(spoken).not.toContain('late');
  });

  it('cancel stops the request and the pilot rests', async () => {
    const bodies = brainServer(() => new Promise<Response>(() => {}));
    handle('why is the score not higher', true);
    await until(() => bodies.length === 1 && J().round === 1);
    J().cancel();
    expect(J().phase).toBe('idle');
    expect(J().round).toBe(0);
    await new Promise(r => setTimeout(r, 30));
    expect(spoken).toEqual([]);
  });

  it('records the conversation as turns with their steps', async () => {
    brainServer(() => [toolEv(bench), turnOf(bench), { type: 'done', ms: 1, model: 't' }]);
    await ask('make space for a bench by the saw and keep the aisle');
    const turns = J().turns;
    expect(turns.map(t => t.role)).toEqual(['user', 'pilot']);
    expect(turns[0].text).toBe('make space for a bench by the saw and keep the aisle');
    expect(turns[1].text).toMatch(/^Workbench placed\./);
    expect(turns[1].steps).toEqual([{ text: 'Bench by the saw', status: 'done' }]);
  });

  it('tells the model what the user did by hand and what the app ran without it', async () => {
    const bodies = brainServer(() => answer('Score 91.'));
    await ask('why is the score not higher');
    handle('plan view', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    const st = useStore.getState();
    st.apply({ t: 'updateItems', patches: [{ id: st.project.items[0].id, patch: { rotation: 45 } }] }, 'Turn M1');
    await ask('why is the score not higher');
    expect(textOf(bodies[1].messages.at(-1)!)).toMatch(/^Since your last turn: App ran "plan view" -> Plan view\.; User Turn M1\./);
    await ask('why is the score not higher');
    expect(textOf(bodies[2].messages.at(-1)!)).not.toContain('Since your last turn');
  });

  it('starts a fresh conversation with a recap when the server says it is too long', async () => {
    const bodies = brainServer((b, k) => (k === 1
      ? new Response(JSON.stringify({ error: 'Conversation too long.' }), { status: 413 })
      : answer('Ok.')));
    await ask('why is the score not higher');
    await ask('and what limits the bottleneck most');
    expect(bodies).toHaveLength(3);
    expect(bodies[2].messages).toHaveLength(1);
    const opening = bodies[2].messages[0].content.map(b => (b.type === 'text' ? b.text : '')).join('\n');
    expect(opening).toContain('Earlier this session');
    expect(opening).toContain('User: "why is the score not higher"');
    expect(opening).toContain('Request: and what limits the bottleneck most');
  });

  it('asks again at once when the request also asked something and the round only acted', async () => {
    const overlay = call('tu_o', 'app', { action: 'overlay', value: 'solar', why: 'Solar overlay' });
    const bodies = brainServer((_b, k) => (k === 0
      ? [toolEv(overlay), turnOf(think('s1'), overlay), { type: 'done', ms: 1, model: 't' }]
      : answer('Paint shop roof: most sun, no shade.')));
    await ask('turn on the solar overlay and tell me which roof is best');
    expect(bodies.map(b => b.round)).toEqual([1, 2]);
    expect(bodies[1].messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_o' });
    expect(bodies[1].messages[2].content[0]).not.toHaveProperty('is_error');
    expect(spoken).toEqual(['Paint shop roof: most sun, no shade.']); // the answer, no confirmation pile before it
  });

  it('a local command that is blocked goes on to the brain, which sees what ran', async () => {
    const bodies = brainServer(() => answer('M4 can go 2 m left at most.'));
    await ask('move M4 30 m left');
    expect(bodies).toHaveLength(1);
    expect(textOf(bodies[0].messages[0])).toMatch(/Since your last turn: App ran "move M4 30 m left" -> Blocked there/);
    expect(spoken).toEqual(['M4 can go 2 m left at most.']);
  });

  it('with the brain out of reach, the local parsers still run what they can read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    handle('move M4', true); // vague: the brain's, but the parsers have a safe reading
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(spoken[0]).not.toBe('No connection. Basic commands only.');
    handle('place 400 workbenches', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(spoken.at(-1)).toBe('How many?');
    brainServer(() => new Response(JSON.stringify({ error: 'Daily budget reached.' }), { status: 429 }));
    handle('move M4', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(J().limit).toBe(true);
  });

  it('says so in one line when the daily budget is spent, and stays on local commands', async () => {
    brainServer(() => new Response(JSON.stringify({ error: 'Daily budget reached.' }), { status: 429 }));
    handle('why is the score not higher', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(spoken).toEqual(['Not a local command.']);
    expect(J()).toMatchObject({ smart: false, limit: true });
    handle('why is the bottleneck so slow today', true);
    await until(() => J().phase === 'idle' && J().route === 'none');
    expect(spoken.at(-1)).toBe('Not a local command.');
    handle('plan view', true);
    await until(() => J().phase === 'idle' && J().route === 'reflex');
    expect(useStore.getState().view).toBe('plan');
  });
});
