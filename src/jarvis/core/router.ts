import { useStore } from '../../core/store';
import {
  newJob, registerCancel, say as speakOut, stopSpeaking, useJarvis,
  type AssistantBlock, type BrainEvent, type BrainMessage, type HeardOptions, type JarvisState, type TurnStep,
} from '../contract';
import { closest, type AppCommand } from '../../ai/commands';
import { useLens } from '../../render/look/lensStore';
import { restore, snapshot as navSnapshot } from '../../nav/history';
import { classify, commandKey, speculative, type Act, type Decision } from './classify';
import { runAct, runApp, type Outcome } from './act';
import { dropNotes, liveRefs, noteLocal, pendingNotes, recap, setActing } from './context';
import { plain, stripWake } from './text';
import { dropFillers } from './asr';
import { BrainHttpError, Conversation, MAX_ROUNDS, streamBrain, toolCalls, toolResult, type ToolResult } from './brain';
import { context, fullState, snapshot, stateDelta, type Snapshot } from './summary';
import { execute, MAX_REMOVALS, type ExecResult } from './execute';
import { confirmTools } from './confirm';

// The utterance handler: live transcripts may pre-run safe navigation; finished ones go reflex first
// (the app's own parsers), then to the brain, otherwise ask the user to say it again. The brain keeps one
// conversation per page session and works in rounds: its calls run as they stream in, and when one fails,
// only partly works or reads something, the results go straight back so it can carry on.

type Stage = keyof JarvisState['latency'];

export const STABLE_MS = 250;
const HOLD_MS = 900; // a nod or point stays up at least this long before the pilot rests

const J = () => useJarvis.getState();
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

function lat(patch: Partial<Record<Stage, number>>) {
  const out: Partial<Record<Stage, number>> = {};
  for (const [k, v] of Object.entries(patch)) if (typeof v === 'number') out[k as Stage] = Math.round(v);
  J().set({ latency: { ...J().latency, ...out } });
}

let seq = 0;
let ctl: AbortController | null = null;
/** The current request was typed: show replies, do not speak them. */
let quiet = false;

/** Speak a line, or only show it when the request was typed. */
function say(text: string): Promise<void> {
  if (!quiet) return speakOut(text);
  J().set({ reply: text });
  return Promise.resolve();
}

// ---------------------------------------------------------------- conversation turns

/** The request being worked on, for its line in the conversation. */
let live: { id: number; steps: Map<string, TurnStep> } | null = null;
const STEP: Record<string, TurnStep['status']> = { doing: 'run', done: 'done', failed: 'failed' };

function openTurn(id: number, text: string) {
  live = { id, steps: new Map() };
  const at = Date.now();
  J().turn({ id: `u${id}`, role: 'user', text: text.trim(), steps: [], at, ...(quiet ? { typed: true } : {}) });
  J().turn({ id: `p${id}`, role: 'pilot', text: '', steps: [], at });
}

// Steps and the reply of the current request flow into its pilot line as they change.
useJarvis.subscribe((s, p) => {
  if (!live || (s.reply === p.reply && s.steps === p.steps)) return;
  for (const st of s.steps) live.steps.set(st.id, { text: st.text, status: STEP[st.status] });
  const turn = s.turns.find(t => t.id === `p${live!.id}`);
  if (turn) J().turn({ ...turn, text: s.reply, steps: [...live.steps.values()] });
});

// ---------------------------------------------------------------- speculation on live transcripts

interface Spec { key: string; line: string; undo: (() => void)[] }
let pending: { text: string; timer: ReturnType<typeof setTimeout> } | null = null;
let spec: Spec | null = null;

function undoFor(cmd: AppCommand): () => void {
  if (cmd.kind === 'lens') { const prev = useLens.getState().lens; return () => useLens.getState().setLens(prev); }
  const stop = navSnapshot();
  return () => restore(stop);
}

function ctx() {
  const s = useStore.getState();
  return { view: s.view, theme: s.theme };
}

function fire(text: string) {
  pending = null;
  const cmd = speculative(text, useStore.getState().project, ctx());
  if (!cmd) return;
  const key = commandKey(cmd);
  if (spec?.key === key) return;
  const undo = undoFor(cmd);
  const out = runApp(cmd);
  if (!out.ok) return;
  spec = { key, line: out.line, undo: [...(spec?.undo ?? []), undo] };
}

function revert(sp: Spec) {
  for (const u of [...sp.undo].reverse()) { try { u(); } catch { /* the place is gone */ } }
}

function onInterim(raw: string) {
  const text = stripWake(raw);
  const j = J();
  const busy = j.phase === 'thinking' || j.phase === 'acting';
  j.set(busy ? { partial: raw } : { partial: raw, phase: 'listening', gesture: 'listen' });
  if (pending?.text === text) return; // unchanged: let the stability timer run
  if (pending) clearTimeout(pending.timer);
  pending = null;
  if (!speculative(text, useStore.getState().project, ctx())) return;
  pending = { text, timer: setTimeout(() => fire(text), STABLE_MS) };
}

// ---------------------------------------------------------------- speaking

/** The request is over: the pilot rests and the loop round goes back to 0. */
function rest(id: number) {
  if (id !== seq) return;
  J().set({ phase: 'idle', gesture: 'idle', round: 0, progress: null });
  setActing(false);
  live = null;
}

async function finish(id: number, line: string, reply?: string) {
  if (id !== seq) return;
  const t = now();
  J().set({ phase: 'speaking' });
  const done = say(line).catch(() => {});
  if (reply && reply !== line) J().set({ reply });
  await done;
  const left = HOLD_MS - (now() - t);
  if (left > 0) await wait(left);
  rest(id);
}

// ---------------------------------------------------------------- routes

/** `handoff`: a blocked part may go on to the brain (not when the brain just failed and this is the fallback). */
async function reflex(id: number, acts: Act[], sp: Spec | null, t0: number, text = '', handoff = true): Promise<void> {
  J().set({ route: 'reflex', phase: 'acting' });
  setActing(true);
  const from = useStore.getState().past.length;
  const moves = acts.some(a => a.kind === 'history' || (a.kind === 'app' && (a.cmd.kind === 'undo' || a.cmd.kind === 'redo')));
  const tAct = now();
  const lines: string[] = [];
  let detail: string | undefined;
  let blocked = false;
  const nav = acts.some(a => a.kind === 'app' && (a.cmd.kind === 'view' || a.cmd.kind === 'goto' || a.cmd.kind === 'lens'));
  let reused = false;
  for (let k = 0; k < acts.length; k++) {
    if (id !== seq) return;
    const a = acts[k];
    let o: Outcome;
    if (sp && acts.length === 1 && a.kind === 'app' && commandKey(a.cmd) === sp.key) { o = { ok: true, line: sp.line }; reused = true; }
    else o = await runAct(a);
    if (id !== seq) return;
    J().step({ id: `r${id}-${k}`, text: o.line.replace(/\.$/, ''), status: o.ok ? 'done' : 'failed' });
    lines.push(o.line);
    // Every part runs: a blocked part is reported, it does not cancel the rest.
    if (!o.ok) blocked = true;
    if (!o.ok && o.detail) detail = detail ? `${detail} ${o.detail}` : o.detail;
  }
  if (sp && !reused && !nav) revert(sp);
  const line = lines.join(' ');
  noteLocal(text, detail ? `${line} ${detail}` : line);
  if (blocked && handoff && !moves && J().smart) {
    // The brain takes over a blocked part: it sees what ran and why the rest did not, and finds another way.
    lat({ act: now() - tAct });
    return brain(id, text, t0, from);
  }
  if (!moves && acts.length > 1) foldHistory(from, turnLabel(text));
  lat({ act: now() - tAct, total: now() - t0 });
  await finish(id, line, detail ? `${line} ${detail}` : undefined);
}

/** Spoken when the brain cannot be reached at all; local commands keep working. */
export const OFFLINE_LINE = 'No connection. Basic commands only.';
/** Spoken when only the brain could handle a request and it is out of reach (offline, or the daily limit). */
export const LOCAL_LINE = 'Not a local command.';
/** Spoken when the local parsers will not guess a count ("put some benches", "place 400 racks"). */
export const HOW_MANY = 'How many?';

/** UTC day on which the server reported the daily budget spent, or null. */
let limitOn: string | null = null;
const utcDay = () => new Date().toISOString().slice(0, 10);

/** Suggestions that would replace the whole project ("Load Airfield"): never offered as a one-click way out. */
const REPLACES = /^(load|open presets?|new project|import)\b/i;

/** The suggestions safe to offer after a miss: nothing that replaces the project. */
export const offers = (suggestions: string[]) => suggestions.filter(x => !REPLACES.test(x.trim()));

async function none(id: number, suggestions: string[], t0: number, line = quiet ? 'Try again.' : 'Say again.') {
  if (id !== seq) return;
  J().set({ route: 'none', gesture: 'shake' });
  lat({ total: now() - t0 });
  const offer = offers(suggestions);
  await finish(id, line, offer.length ? `${line} Try: ${offer.join(' · ')}` : undefined);
}

function suggestionsFor(text: string): string[] {
  const s = useStore.getState();
  return closest(text, s.project, { view: s.view, theme: s.theme }, 2).map(x => x.label);
}

const BLANKET = /\b(everything|every (item|machine|thing|piece)|all (the )?(items|machines|equipment|stuff|of it|of them)|the whole (layout|hall|building|floor|room)|(clear|empty|wipe) (out )?(the )?(hall|floor|layout|building|room|zone|area)|start (over|again|fresh) with an empty)\b|^(delete|remove|clear) all\b/i;

/** The request asks for something to go. */
const REMOVING = /\b(remove|delete|clear|empty|wipe|erase|scrap|bin|get rid|take (out|away)|throw (out|away)|clean out|drop)\b/i;
/** The request asks for things to move, turn or change look. */
const CHANGING = /\b(move|shift|push|pull|slide|nudge|relocate|transfer|bring|send|put|place|pack|re-?pack|stack|park|spread|gather|squeeze|line|align|arrange|re-?arrange|organi[sz]e|re-?organi[sz]e|tidy|sort|group|swap|centre|center|rotate|turn|face|spin|flip|colou?r|re-?colou?r|paint|mark|highlight|make)\b/i;

/**
 * The model decides what to remove, so the request itself must back a bulk removal: "clear the hall" (one step,
 * one undo brings it all back) only when the user asked to clear or remove everything, and named removals up to
 * MAX_REMOVALS per request. A bulk remove needs a request to remove things; a bulk move, turn or recolour needs a
 * request to change things.
 */
export function guardTool(tool: string, input: Record<string, unknown>, request: string, removed: number): ExecResult | null {
  if (tool === 'bulk') {
    const action = typeof input.action === 'string' ? input.action : '';
    const backed = action === 'remove' ? REMOVING.test(request) : ['move', 'rotate', 'recolour'].includes(action) ? CHANGING.test(request) || REMOVING.test(request) : true;
    if (backed) return null;
    J().set({ gesture: 'shake' });
    return action === 'remove'
      ? { ok: false, line: 'Say what to remove.', text: 'Bulk remove refused: the request does not ask to remove anything.' }
      : { ok: false, line: 'Say what to change.', text: `Bulk ${action} refused: the request does not ask to move or change anything.` };
  }
  if (tool === 'clear') {
    if (BLANKET.test(request)) return null;
    J().set({ gesture: 'shake' });
    return { ok: false, line: 'Say clear the hall to confirm.', text: 'Clearing needs an explicit request to clear or remove everything.' };
  }
  if (tool !== 'remove') return null;
  if (BLANKET.test(request)) {
    // "Delete everything" is one clear step that one undo restores, never a string of removals.
    J().set({ gesture: 'shake' });
    return { ok: false, line: 'Name each item to remove.', text: 'Say "clear the hall" to empty it in one undoable step.' };
  }
  const n = (Array.isArray(input.targets) ? input.targets.length : 0) + (typeof input.target === 'string' ? 1 : 0);
  if (removed + n <= MAX_REMOVALS) return null;
  J().set({ gesture: 'shake' });
  return { ok: false, line: 'Name each item to remove.', text: `Removal refused: name the items, at most ${MAX_REMOVALS} per request.` };
}

/** Fold every history entry since `from` into one, so a single undo takes back the whole request. */
export function foldHistory(from: number, label: string) {
  const s = useStore.getState();
  if (s.past.length - from < 2 || s.gestureBase) return;
  useStore.setState({
    past: s.past.slice(0, from + 1),
    pastLabels: [...s.pastLabels.slice(0, from), label],
  });
}

/** Route a request: with `smart` only exact local commands stay local, without it the parsers take what they read safely. */
function decide(text: string, smart: boolean): Decision {
  const s = useStore.getState();
  return classify(text, s.project, { view: s.view, theme: s.theme, smart, refs: liveRefs() });
}

const turnLabel = (text: string) => `Pilot: ${text.trim().replace(/\s+/g, ' ').slice(0, 48)}`;

// ---------------------------------------------------------------- brain

/** The session with the model, the state it last saw, and the message of the round in flight. */
const conv = new Conversation();
let shown: Snapshot | null = null;
let flying: BrainMessage | null = null;

/** Stops the brain call in flight. Its message is left out at once, before a new request builds on the conversation. */
function abandon() {
  ctl?.abort();
  ctl = null;
  if (flying) conv.drop(flying);
  flying = null;
}

/** Start the next brain request in a fresh conversation (tests, a new project). */
export function resetConversation() {
  conv.reset();
  shown = null;
}

/** Calls whose outcome the model needs before it is done: answers and checks, and things it builds on next. */
const LOOKS = new Set(['inspect', 'script', 'building', 'zone', 'hall', 'flow']);
const builds = (name: string, input: Record<string, unknown>) => LOOKS.has(name) || (name === 'app' && input.action === 'new_building');
/** The request asks something ("... and tell me which roof is best"): it wants words, not only actions. */
const ASKS = /\?|\b(tell me|explain|what|which|why|how|who|when|is there|are there|is it|are they)\b/i;
/** The request wants many of something ("fill the warehouse with racks", "a thousand pallets"). */
const MANY = /\b(fill|full|all|every|many|lots|dozens?|hundreds?|thousands?|millions?|billions?|max(imum)?|pack)\b/i;
/** The request asks to fix or improve: after acting, the model checks that it worked. */
const FIXES = /\b(fix|improve|better|optimi[sz]e|sort out|solve|resolve)\b/i;
/** What a tool did, for the model. */
const resultText = (r: ExecResult) => r.result?.trim() || r.text || r.line;

/**
 * The first user message of a request. A fresh conversation opens with the catalogue, a recap of the session
 * and the whole layout; a running one gets what changed since the model last looked.
 */
function requestMessage(text: string, id: number, state: Snapshot, notes: string[]): BrainMessage {
  const head = notes.length ? `Since your last turn: ${notes.join('; ')}.` : '';
  const ask = `Request: ${text}`;
  const cat = context();
  if (conv.empty) {
    conv.context = cat;
    const earlier = recap(J().turns.filter(t => t.id !== `u${id}` && t.id !== `p${id}`));
    return conv.user([cat, earlier, [head, fullState(state), ask].filter(Boolean).join('\n\n')]);
  }
  const restated = cat !== conv.context ? `Catalogue now: ${cat}` : '';
  conv.context = cat;
  const changed = shown ? stateDelta(shown, state) : fullState(state);
  return conv.user([restated, [head, changed, ask].filter(Boolean).join('\n\n')]);
}

/** A follow-up message: the round's tool results, then what they changed. */
function resultsMessage(results: ToolResult[], state: Snapshot, round: number): BrainMessage {
  const changed = shown ? stateDelta(shown, state) : '';
  const last = round === MAX_ROUNDS ? 'Last turn for this request: finish now or say what is left.' : '';
  return conv.user([[changed, last].filter(Boolean).join('\n\n')], results);
}

/** `from`: the history entry where this request's changes start, so one undo takes them all back. */
async function brain(id: number, text: string, t0: number, from = useStore.getState().past.length): Promise<void> {
  J().set({ route: 'brain', phase: 'thinking', gesture: 'think' });
  setActing(true);
  const c = new AbortController();
  ctl = c;
  const tB = now();
  let first = false, n = 0, tools = 0, actMs = 0, removals = 0, history = false;
  let error: string | null = null;
  let unreachable = false;
  /** The model's spoken answer: only words from a round without tool calls (words beside calls are its notes). */
  const spoken: string[] = [];
  const speech: Promise<void>[] = [];
  const results: ExecResult[] = [];
  let lastRound: ExecResult[] = [];
  let open: string | null = null;
  const hasCorridor = () => useStore.getState().project.zones.some(z => z.kind === 'corridor');

  const close = () => {
    if (!open) return;
    const s = J().steps.find(x => x.id === open);
    if (s && s.status === 'doing') J().step({ ...s, status: 'done' });
    open = null;
  };

  if (conv.full) resetConversation();
  let notes = pendingNotes();
  let state = snapshot();
  let message = requestMessage(text, id, state, notes);

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    J().set({ round });
    let queue: Promise<void> = Promise.resolve();
    const ran = new Map<string, ExecResult>();
    let answer: { content: AssistantBlock[]; stop: string | null } | null = null;
    /** This round's words, held until the round shows whether they answer or only accompany calls. */
    let words: string[] = [];
    let acted = false;

    const onEvent = (ev: BrainEvent) => {
      if (id !== seq) return;
      if (!first) { first = true; lat({ brain_first: now() - tB }); }
      switch (ev.type) {
        case 'step':
          close();
          open = `b${id}-${n++}`;
          J().step({ id: open, text: ev.text, status: 'doing' });
          break;
        case 'tool': {
          const why = typeof ev.input?.why === 'string' && ev.input.why.trim() ? ev.input.why.trim() : ev.name;
          // The server sends the reason as a step just before its tool: reuse that line instead of repeating it.
          const prev = open ? J().steps.find(x => x.id === open) : undefined;
          const sid = prev && prev.text === why ? prev.id : `t${id}-${ev.id}`;
          if (sid === open) open = null; else { close(); J().step({ id: sid, text: why, status: 'doing' }); }
          acted = true;
          words = [];
          queue = queue.then(async () => {
            if (id !== seq) return;
            J().set({ phase: 'acting' });
            const t = now();
            const r = guardTool(ev.name, ev.input ?? {}, text, removals) ?? await execute(ev);
            if (ev.name === 'remove' && r.ok) removals += (Array.isArray(ev.input?.targets) ? ev.input.targets.length : 1);
            if (r.history) history = true;
            actMs += now() - t;
            tools++;
            ran.set(ev.id, r);
            if (id === seq) J().step({ id: sid, text: why, status: r.ok ? 'done' : 'failed' });
          });
          break;
        }
        case 'say':
          queue = queue.then(() => {
            // Plain words only: no markdown emphasis or code marks in speech or captions.
            const line = ev.text.replace(/\*\*|__|`/g, '').replace(/^\s*[-*]\s+/, '').trim();
            if (id !== seq || !line || acted) return;
            words.push(line);
          });
          break;
        case 'turn':
          answer = { content: ev.content, stop: ev.stop };
          break;
        case 'error':
          error = ev.message;
          break;
        case 'done':
          break;
      }
    };

    let retry = false;
    flying = message;
    try {
      await streamBrain({ text, messages: [...conv.messages, message], round }, onEvent, c.signal);
    } catch (e) {
      if (!c.signal.aborted && id === seq) {
        if (e instanceof BrainHttpError && e.status === 413 && round === 1 && !conv.empty) retry = true;
        else {
          error = e instanceof Error ? e.message : String(e);
          if (e instanceof BrainHttpError) {
            // A busy server is a moment, not an outage: the brain stays on.
            if ([402, 403, 429, 503].includes(e.status) && e.message !== 'Busy.') J().set({ smart: false });
            if (e.status === 429 && /budget/i.test(e.message)) { limitOn = utcDay(); J().set({ limit: true }); }
          } else unreachable = !first; // the request never reached the server: no network
        }
      }
    }
    await queue;
    const done = [...ran.values()];
    results.push(...done);
    if (done.length) lastRound = done;
    // A newer request or a cancel already left this round out.
    if (flying !== message) break;
    flying = null;
    if (retry) {
      // The conversation outgrew what the server takes: start over with a recap and ask again.
      resetConversation();
      notes = pendingNotes();
      message = requestMessage(text, id, state, notes);
      round--;
      continue;
    }
    const got = answer as { content: AssistantBlock[]; stop: string | null } | null;
    if (words.length && (got ? !toolCalls(got.content).length : !acted)) {
      // A round of words alone is the answer: say it.
      close();
      spoken.push(...words);
      J().set({ phase: 'speaking' });
      for (const w of words) speech.push(say(w).catch(() => {}));
      J().set({ reply: spoken.join(' ') });
    }
    if (!got || !conv.commit(message, got.content)) {
      conv.drop(message);
      // What ran in a round the model never finished goes into the next request as something the app did.
      if (done.length) noteLocal(text, done.map(resultText).join(' '));
      break;
    }
    shown = state;
    if (round === 1) dropNotes(notes.length);
    const calls = toolCalls(got.content);
    if (!calls.length) break;
    const answers = calls.map(call => {
      const r = ran.get(call.id);
      return r ? toolResult(call.id, r.ok, resultText(r)) : toolResult(call.id, false, 'Not run: the input did not match the tool.');
    });
    // The model looks at the results now when something failed or fell short (also a single placement for a
    // request to fill or place many), when it read or built something it works on next, when it wrote notes beside
    // its calls (it is mid-plan), when the request asked something not yet answered, or after the first round of a
    // request to fix or improve. Otherwise everything asked is done, and the results wait for the next request
    // instead of costing a round now.
    const failed = calls.some(call => {
      const r = ran.get(call.id);
      return !r || !r.ok || r.partial || (call.name === 'place' && MANY.test(text) && !(Number(call.input.count) > 1) && call.input.arrange !== 'fill');
    });
    const unanswered = ASKS.test(text) && !spoken.length;
    const check = round === 1 && FIXES.test(text);
    const look = failed || unanswered || check || got.stop === 'max_tokens' || got.content.some(b => b.type === 'text') || calls.some(call => builds(call.name, call.input));
    if (!look || round === MAX_ROUNDS) {
      conv.pending = answers;
      break;
    }
    J().set({ phase: 'thinking', gesture: 'think' });
    state = snapshot();
    message = resultsMessage(answers, state, round + 1);
  }

  if (ctl === c) ctl = null;
  // Whatever the request changed comes back with one undo.
  if (!history) foldHistory(from, turnLabel(text));
  if (id !== seq) return;
  close();
  lat({ brain_total: now() - tB, act: actMs, total: now() - t0 });
  if (error) J().set({ error });
  if (error && !tools && !spoken.length) {
    if (unreachable || !J().smart) {
      // The brain is out of reach: the local parsers still do what they can read safely.
      const local = decide(text, false);
      if (local.route === 'reflex') return reflex(id, local.acts, null, t0, text, false);
      if (local.route === 'none' && local.why === 'count') return none(id, local.suggestions, t0, HOW_MANY);
    }
    // "Say again" would only invite the same failed request: say that the line is down and what still works.
    await none(id, suggestionsFor(text), t0, unreachable ? OFFLINE_LINE : J().smart ? undefined : LOCAL_LINE);
    return;
  }

  if (!spoken.length && !results.length) {
    // The model neither acted nor answered: offer the nearest commands instead of a bare retry.
    await none(id, suggestionsFor(text), t0);
    return;
  }

  const t = now();
  if (!spoken.length) {
    // Tool turns usually end without words from the model: one confirmation for the whole request, from what
    // the tools did, keeping only the failures the last round left standing.
    const outcome = [...results.filter(r => r.ok), ...lastRound.filter(r => !r.ok)];
    const line = confirmTools(outcome, hasCorridor());
    const why = outcome.find(r => !r.ok)?.text;
    J().set({ phase: 'speaking' });
    speech.push(say(line).catch(() => {}));
    J().set({ reply: why && why !== line ? `${line} ${why}` : line });
    if (!outcome.some(r => !r.ok)) J().set({ gesture: 'nod' });
  }
  await Promise.all(speech);
  const left = HOLD_MS - (now() - t);
  if (left > 0) await wait(left);
  rest(id);
}

/** Stops the current request: the brain call, the remaining tool calls, any long job and the speech. */
function cancel() {
  const id = ++seq;
  abandon();
  if (pending) { clearTimeout(pending.timer); pending = null; }
  stopSpeaking();
  J().set({ steps: J().steps.map(s => (s.status === 'doing' ? { ...s, status: 'failed' as const } : s)) });
  rest(id);
}
registerCancel(cancel);

async function onFinal(raw: string, opts?: HeardOptions) {
  if (pending) { clearTimeout(pending.timer); pending = null; }
  const text = stripWake(raw);
  const id = ++seq;
  quiet = !!opts?.silent;
  abandon();
  newJob();
  const t0 = now();
  const stt = J().latency.stt;
  J().set({
    heard: raw.trim(), partial: '', reply: '', steps: [], error: null, route: null, phase: 'thinking', gesture: 'think', round: 0, progress: null,
    latency: stt !== undefined ? { stt } : {},
  });
  const sp = spec;
  spec = null;
  // A lone "um" is not a request.
  if (!plain(dropFillers(text))) {
    if (sp) revert(sp);
    J().set({ phase: 'idle', gesture: 'listen' });
    return;
  }
  // A new request replaces whatever the pilot was still saying about the last one.
  stopSpeaking();
  openTurn(id, raw);
  // The budget is per UTC day: on a new day the brain is worth asking again.
  if (limitOn && limitOn !== utcDay()) { limitOn = null; J().set({ smart: true, limit: false }); }
  const decision = decide(text, J().smart);
  lat({ route: now() - t0 });
  if (decision.route === 'reflex') return reflex(id, decision.acts, sp, t0, text);
  if (sp) revert(sp);
  if (decision.route === 'brain') return brain(id, text, t0);
  if (decision.why === 'count') return none(id, decision.suggestions, t0, HOW_MANY);
  // Out of reach, a request only the brain could handle gets an honest line rather than "say again".
  if (!J().smart && decide(text, true).route === 'brain') return none(id, decision.suggestions, t0, LOCAL_LINE);
  return none(id, decision.suggestions, t0);
}

/** Registered with the contract: voice calls it with live (final=false) and finished (final=true) text. */
export function handle(text: string, final: boolean, opts?: HeardOptions): void {
  if (!J().enabled) return;
  if (!final) { onInterim(text); return; }
  onFinal(text, opts).catch(e => {
    J().set({ error: e instanceof Error ? e.message : String(e), phase: 'idle', gesture: 'shake', round: 0 });
    setActing(false);
  });
}
