import { useStore } from '../../core/store';
import { say as speakOut, stopSpeaking, useJarvis, type BrainEvent, type HeardOptions, type JarvisState } from '../contract';
import { closest, type AppCommand } from '../../ai/commands';
import { useLens } from '../../render/look/lensStore';
import { restore, snapshot } from '../../nav/history';
import { classify, commandKey, speculative, type Act } from './classify';
import { runAct, runApp, type Outcome } from './act';
import { liveRefs, noteTurn } from './context';
import { plain, stripWake } from './text';
import { dropFillers } from './asr';
import { BrainHttpError, streamBrain } from './brain';
import { context, summary } from './summary';
import { execute, MAX_REMOVALS, type ExecResult } from './execute';
import { confirmTools } from './confirm';

// The utterance handler: live transcripts may pre-run safe navigation; finished ones go reflex first
// (the app's own parsers), then to the brain, otherwise ask the user to say it again.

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

// ---------------------------------------------------------------- speculation on live transcripts

interface Spec { key: string; line: string; undo: (() => void)[] }
let pending: { text: string; timer: ReturnType<typeof setTimeout> } | null = null;
let spec: Spec | null = null;

function undoFor(cmd: AppCommand): () => void {
  if (cmd.kind === 'lens') { const prev = useLens.getState().lens; return () => useLens.getState().setLens(prev); }
  const stop = snapshot();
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

async function finish(id: number, line: string, reply?: string) {
  if (id !== seq) return;
  const t = now();
  J().set({ phase: 'speaking' });
  const done = say(line).catch(() => {});
  if (reply && reply !== line) J().set({ reply });
  await done;
  const rest = HOLD_MS - (now() - t);
  if (rest > 0) await wait(rest);
  if (id === seq) J().set({ phase: 'idle', gesture: 'idle' });
}

// ---------------------------------------------------------------- routes

async function reflex(id: number, acts: Act[], sp: Spec | null, t0: number, text = '') {
  J().set({ route: 'reflex', phase: 'acting' });
  const from = useStore.getState().past.length;
  const moves = acts.some(a => a.kind === 'history' || (a.kind === 'app' && (a.cmd.kind === 'undo' || a.cmd.kind === 'redo')));
  const tAct = now();
  const lines: string[] = [];
  let detail: string | undefined;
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
    if (!o.ok && o.detail) detail = detail ? `${detail} ${o.detail}` : o.detail;
  }
  if (sp && !reused && !nav) revert(sp);
  if (!moves && acts.length > 1) foldHistory(from, turnLabel(text));
  lat({ act: now() - tAct, total: now() - t0 });
  const line = lines.join(' ');
  noteTurn(text, line);
  await finish(id, line, detail ? `${line} ${detail}` : undefined);
}

/** Spoken when the brain cannot be reached at all; local commands keep working. */
export const OFFLINE_LINE = 'No connection. Basic commands only.';

async function none(id: number, text: string, suggestions: string[], t0: number, line = quiet ? 'Try again.' : 'Say again.') {
  if (id !== seq) return;
  J().set({ route: 'none', gesture: 'shake' });
  lat({ total: now() - t0 });
  await finish(id, line, suggestions.length ? `${line} Try: ${suggestions.join(' · ')}` : undefined);
}

function suggestionsFor(text: string): string[] {
  const s = useStore.getState();
  return closest(text, s.project, { view: s.view, theme: s.theme }, 2).map(x => x.label);
}

const BLANKET = /\b(everything|every (item|machine|thing|piece)|all (the )?(items|machines|equipment|stuff|of it|of them)|the whole (layout|hall|building|floor|room)|(clear|empty|wipe) (out )?(the )?(hall|floor|layout|building|room|zone|area)|start (over|again|fresh) with an empty)\b|^(delete|remove|clear) all\b/i;

/**
 * The model decides what to remove, so the request itself must back a bulk removal: "clear the hall" (one step,
 * one undo brings it all back) only when the user asked to clear or remove everything, and named removals up to
 * MAX_REMOVALS per request.
 */
export function guardTool(tool: string, input: Record<string, unknown>, request: string, removed: number): ExecResult | null {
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

const turnLabel = (text: string) => `Pilot: ${text.trim().replace(/\s+/g, ' ').slice(0, 48)}`;

async function brain(id: number, text: string, t0: number) {
  J().set({ route: 'brain', phase: 'thinking', gesture: 'think' });
  const c = new AbortController();
  ctl = c;
  const tB = now();
  let first = false, n = 0, tools = 0, failed = 0, actMs = 0, removals = 0, history = false;
  const from = useStore.getState().past.length;
  let error: string | null = null;
  let queue: Promise<void> = Promise.resolve();
  const spoken: string[] = [];
  const speech: Promise<void>[] = [];
  const results: ExecResult[] = [];
  let open: string | null = null;

  const close = () => {
    if (!open) return;
    const s = J().steps.find(x => x.id === open);
    if (s && s.status === 'doing') J().step({ ...s, status: 'done' });
    open = null;
  };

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
        queue = queue.then(async () => {
          if (id !== seq) return;
          J().set({ phase: 'acting' });
          const t = now();
          const r = guardTool(ev.name, ev.input ?? {}, text, removals) ?? await execute(ev);
          if (ev.name === 'remove' && r.ok) removals += (Array.isArray(ev.input?.targets) ? ev.input.targets.length : 1);
          if (r.history) history = true;
          actMs += now() - t;
          tools++;
          results.push(r);
          if (!r.ok) failed++;
          if (id === seq) J().step({ id: sid, text: why, status: r.ok ? 'done' : 'failed' });
        });
        break;
      }
      case 'say':
        queue = queue.then(() => {
          // Plain words only: no markdown emphasis or code marks in speech or captions.
          const line = ev.text.replace(/\*\*|__|`/g, '').replace(/^\s*[-*]\s+/, '').trim();
          if (id !== seq || !line) return;
          close();
          spoken.push(line);
          J().set({ phase: 'speaking' });
          speech.push(say(line).catch(() => {}));
          J().set({ reply: spoken.join(' ') });
        });
        break;
      case 'error':
        error = ev.message;
        break;
      case 'done':
        break;
    }
  };

  let unreachable = false;
  try {
    await streamBrain(text, summary(), onEvent, c.signal, context());
  } catch (e) {
    if (c.signal.aborted || id !== seq) return;
    error = e instanceof Error ? e.message : String(e);
    if (e instanceof BrainHttpError) { if ([402, 403, 429, 503].includes(e.status)) J().set({ smart: false }); }
    else unreachable = !first; // the request never reached the server: no network
  }
  await queue;
  if (ctl === c) ctl = null;
  // Whatever the turn changed comes back with one undo.
  if (!history) foldHistory(from, turnLabel(text));
  if (id !== seq) return;
  close();
  lat({ brain_total: now() - tB, act: actMs, total: now() - t0 });
  if (error) J().set({ error });
  if (error && !tools && !spoken.length) {
    // "Say again" would only invite the same failed request: say that the line is down and what still works.
    noteTurn(text, 'not understood');
    if (unreachable) await none(id, text, suggestionsFor(text), t0, OFFLINE_LINE);
    else await none(id, text, suggestionsFor(text), t0);
    return;
  }

  if (!spoken.length && !results.length) {
    // The model neither acted nor answered: offer the nearest commands instead of a bare retry.
    await none(id, text, suggestionsFor(text), t0);
    return;
  }

  const t = now();
  if (!spoken.length) {
    // Tool turns usually end without words from the model: confirm from what the tools did.
    const hasCorridor = useStore.getState().project.zones.some(z => z.kind === 'corridor');
    const line = confirmTools(results, hasCorridor);
    const why = results.find(r => !r.ok)?.text;
    J().set({ phase: 'speaking' });
    speech.push(say(line).catch(() => {}));
    if (why && why !== line) J().set({ reply: `${line} ${why}` });
    if (!failed && tools) J().set({ gesture: 'nod' });
    noteTurn(text, results.map(r => r.text).join(' ') || line);
  } else noteTurn(text, [...results.map(r => r.text), spoken.join(' ')].join(' '));
  await Promise.all(speech);
  const rest = HOLD_MS - (now() - t);
  if (rest > 0) await wait(rest);
  if (id === seq) J().set({ phase: 'idle', gesture: 'idle' });
}

async function onFinal(raw: string, opts?: HeardOptions) {
  if (pending) { clearTimeout(pending.timer); pending = null; }
  const text = stripWake(raw);
  const id = ++seq;
  quiet = !!opts?.silent;
  ctl?.abort();
  ctl = null;
  const t0 = now();
  const stt = J().latency.stt;
  J().set({
    heard: raw.trim(), partial: '', steps: [], error: null, route: null, phase: 'thinking', gesture: 'think',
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
  const s = useStore.getState();
  const decision = classify(text, s.project, { view: s.view, theme: s.theme, smart: J().smart, refs: liveRefs() });
  lat({ route: now() - t0 });
  if (decision.route === 'reflex') return reflex(id, decision.acts, sp, t0, text);
  if (sp) revert(sp);
  if (decision.route === 'brain') return brain(id, text, t0);
  return none(id, text, decision.suggestions, t0);
}

/** Registered with the contract: voice calls it with live (final=false) and finished (final=true) text. */
export function handle(text: string, final: boolean, opts?: HeardOptions): void {
  if (!J().enabled) return;
  if (!final) { onInterim(text); return; }
  onFinal(text, opts).catch(e => {
    J().set({ error: e instanceof Error ? e.message : String(e), phase: 'idle', gesture: 'shake' });
  });
}
