import { useStore } from '../../core/store';
import { jobSignal, useJarvis, type JobProgress } from '../contract';
import { LEAD_MS, wait } from '../core/act';
import type { ExecResult } from '../core/execute';
import { plan, REASON_TEXT, type Plan } from './plan';
import { snapshot } from './snapshot';
import { LIMITS, type Intents, type SandboxFailure, type SandboxResult } from './protocol';
import type { ScriptJob, ScriptReply } from './worker';

export { SCRIPT_TOOL } from './tool';

// The script tool: the pilot's program runs in a sandboxed engine on its own thread (loaded on first use),
// then everything it recorded is checked against the live layout and applied as one labelled undo step.

export interface ScriptInput { code: string; why: string }
export type ScriptResult = ExecResult & { result: string };
/** Runs a program over a JSON snapshot and returns what it recorded. */
export type Runner = (code: string, snapshot: string, signal: AbortSignal) => Promise<SandboxResult>;

const J = () => useJarvis.getState();
const RESULT_CHARS = 900;
const BIG = 200;
/** Largest record a program may hand back: room for every limit at once, far below what the sandbox could produce. */
const RECORD_CHARS = 4_000_000;

// ---------------------------------------------------------------- the sandbox thread

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, (r: SandboxResult) => void>();
const fault = (kind: SandboxFailure, message: string): SandboxResult => ({ ok: false, kind, message, logs: [], ms: 0 });

function stopWorker(r: SandboxResult) {
  worker?.terminate();
  worker = null;
  for (const done of pending.values()) done(r);
  pending.clear();
}

const inWorker: Runner = (code, snap, signal) => new Promise(resolve => {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<ScriptReply>) => { const done = pending.get(e.data.id); pending.delete(e.data.id); done?.(e.data); };
    worker.onerror = e => { e.preventDefault(); stopWorker(fault('engine', `The script engine failed to load${e.message ? `: ${e.message}` : ''}.`)); };
  }
  const id = ++seq;
  const timer = setTimeout(() => stopWorker(fault('timeout', 'The sandbox stopped answering.')), LIMITS.hardMs);
  const cancel = () => stopWorker(fault('cancelled', 'Cancelled.'));
  signal.addEventListener('abort', cancel, { once: true });
  pending.set(id, r => { clearTimeout(timer); signal.removeEventListener('abort', cancel); resolve(r); });
  const job: ScriptJob = { id, code, snapshot: snap };
  worker.postMessage(job);
});

// ---------------------------------------------------------------- reporting

const progress = (p: JobProgress | null) => J().set({ progress: p });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function failure(line: string, result: string): ScriptResult {
  J().set({ gesture: 'shake' });
  return { ok: false, line, text: result, result };
}

function withLogs(text: string, logs: string[]): string {
  if (!logs.length) return text;
  const room = RESULT_CHARS - text.length - 6;
  const all = logs.join('\n');
  return room > 40 ? `${text}\nLog: ${cut(all, room)}` : text;
}

function sandboxFailure(r: Extract<SandboxResult, { ok: false }>, code: string): ScriptResult {
  const src = r.line ? code.split('\n')[r.line - 1]?.trim() : '';
  const where = r.line ? ` on line ${r.line}${src ? ` (${cut(src, 100)})` : ''}` : '';
  switch (r.kind) {
    case 'timeout':
      return failure('Script too slow.', withLogs(`Stopped at the ${LIMITS.ms / 1000} s limit${r.fn ? ` inside ${r.fn}()` : ''}. Nothing applied. Do less work per run: fewer nested loops, compute positions directly instead of testing many spots.`, r.logs));
    case 'memory':
      return failure('Script too big.', `Stopped: over the ${LIMITS.memoryBytes >> 20} MB memory limit${where}. Nothing applied.`);
    case 'cancelled':
      return failure('Cancelled.', 'Cancelled while running. Nothing applied.');
    case 'engine':
      return failure('Script engine failed.', `The script engine could not run: ${r.message} Nothing applied.`);
    default:
      return failure(r.line ? `Script error, line ${r.line}.` : 'Script error.', withLogs(`Error${where}: ${r.message.replace(/\.$/, '')}. Nothing applied; fix and run again.`, r.logs));
  }
}

/** How many of each kind of change the program asked for. */
interface Asked { places: number; moves: number; removes: number; buildings: number; zones: number }

const ofAsked = (n: number, of: number, what: string) => (n < of ? `${n} of ${of} ${what}` : `${n} ${what}`);

function describe(pl: Plan, ms: number, label: string, asked: Asked): { line: string; text: string; partial: boolean } {
  const recorded = asked.places + asked.moves + asked.removes + asked.buildings + asked.zones;
  const out: string[] = [`Ran in ${ms} ms.`];
  for (const b of pl.built) {
    const decks = b.levels > 1 ? `, ${b.levels} levels × ${b.levelHeight} m` : `, ${b.h} m high`;
    out.push(`Built ${b.name} (${b.kind} ${b.w} × ${b.d} m${decks}) at site ${Math.round(b.origin.x)},${Math.round(b.origin.y)}.`);
  }
  if (pl.grown) out.push(`Site grown to ${pl.grown.width} × ${pl.grown.depth} m.`);
  for (const g of pl.placed.slice(0, 6)) {
    const levels = g.perLevel.length > 1 ? `, per level ${g.perLevel.join(',')}` : '';
    out.push(`Placed ${g.count} × ${g.asset} in ${g.building}: ${g.count > 1 ? `${g.first}-${g.last}` : g.first}${levels}.`);
  }
  if (pl.placed.length > 6) out.push(`And ${pl.placed.length - 6} more kinds.`);
  const edits = [pl.moved && `moved ${pl.moved}`, pl.removed && `removed ${pl.removed}`, pl.zones && `added ${plural(pl.zones, 'zone')}`].filter(Boolean).join(', ');
  if (edits) out.push(`${cap1(edits)}.`);
  for (const r of pl.refused) out.push(`Building ${r.name} refused: ${r.why}.`);
  if (pl.rejected.length) {
    const total = pl.rejected.reduce((s, r) => s + r.count, 0);
    out.push(`Rejected ${total}: ${pl.rejected.map(r => `${r.count} ${r.what} ${REASON_TEXT[r.reason]} (e.g. ${r.example})`).join('; ')}.`);
    if (pl.rejected.some(r => r.reason === 'overlap' || r.reason === 'zone')) out.push('Test spots with free() first, or keep rows() clear of b.keepouts with avoid.');
  }
  if (!pl.ops.length) out.push(recorded ? 'Nothing applied.' : 'No changes recorded.');
  else out.push(`Applied as one undo step "${label}".`);

  const placed = pl.placed.reduce((s, g) => s + g.count, 0);
  const one = (n: number, of: number, a: string, many: string) => ofAsked(n, of, n === 1 && of === 1 ? a : many);
  const said = [
    pl.built.length && (pl.built.length === 1 && asked.buildings === 1 ? `${pl.built[0].name} built` : `${one(pl.built.length, asked.buildings, 'building', 'buildings')} built`),
    placed && ofAsked(placed, asked.places, 'placed'), pl.moved && ofAsked(pl.moved, asked.moves, 'moved'),
    pl.removed && ofAsked(pl.removed, asked.removes, 'removed'), pl.zones && `${one(pl.zones, asked.zones, 'zone', 'zones')} added`,
  ].filter(Boolean).join(', ');
  const line = said ? `${cap1(said)}.` : recorded ? 'Nothing fitted.' : 'Done.';
  return { line, text: out.join('\n'), partial: pl.rejected.length > 0 || pl.refused.length > 0 };
}

/** The program's record, or why it cannot be used: every list present, every entry an object, within the limits. */
function parse(json: string): Intents | string {
  if (json.length > RECORD_CHARS) return `The program's record is ${(json.length / 1e6).toFixed(1)} MB; the limit is ${RECORD_CHARS / 1e6} MB.`;
  let x: Intents;
  try { x = JSON.parse(json) as Intents; } catch { return 'The program\'s record could not be read.'; }
  const lists = x && typeof x === 'object' ? [x.buildings, x.places, x.edits, x.zones, x.logs] : [];
  if (lists.length !== 5 || !lists.every(Array.isArray)) return 'The program\'s record could not be read.';
  if (![x.buildings, x.places, x.edits, x.zones].every((l: unknown[]) => l.every(e => e && typeof e === 'object'))) return 'The program\'s record has broken entries.';
  const over = [[x.places, LIMITS.places, 'placements'], [x.edits, LIMITS.edits, 'moved or removed items'], [x.buildings, LIMITS.buildings, 'buildings'], [x.zones, LIMITS.zones, 'zones']] as const;
  const big = over.find(([l, max]) => l.length > max);
  if (big) return `The program recorded ${big[0].length} ${big[2]}; the limit per run is ${big[1]}.`;
  const logs: string[] = [];
  let room = LIMITS.logChars;
  for (const l of x.logs) {
    if (room <= 0) break;
    const line = String(l).slice(0, room);
    logs.push(line);
    room -= line.length + 1;
  }
  return { ...x, logs };
}

// ---------------------------------------------------------------- running

/** Run a program with the given sandbox runner, check what it recorded and apply it. Never throws. */
export async function runScriptWith(input: ScriptInput, run: Runner, signal: AbortSignal = jobSignal()): Promise<ScriptResult> {
  const code = typeof input?.code === 'string' ? input.code : '';
  const why = typeof input?.why === 'string' && input.why.trim() ? input.why.trim().replace(/\s+/g, ' ').slice(0, 60) : 'Script';
  if (!code.trim()) return failure('No program.', 'No code given: put the program in `code`.');
  if (code.length > LIMITS.codeChars) {
    return failure('Program too long.', `The program has ${code.length} characters; the limit is ${LIMITS.codeChars}. Compute positions with loops and helpers instead of listing them.`);
  }
  if (signal.aborted) return failure('Cancelled.', 'The request was cancelled; the program did not run.');
  let shown = false;
  const show = (p: JobProgress) => { shown = true; progress(p); };
  const slow = setTimeout(() => show({ label: why, done: 0, total: 1 }), 300);
  try {
    const res = await run(code, JSON.stringify(snapshot(useStore.getState().project)), signal);
    if (signal.aborted) return failure('Cancelled.', 'Cancelled while running. Nothing applied.');
    if (!res.ok) return sandboxFailure(res, code);
    const rec = parse(res.intents);
    if (typeof rec === 'string') return failure('Script engine failed.', `${rec} Nothing applied.`);
    const removes = rec.edits.filter(e => 'remove' in e).length;
    const asked: Asked = { places: rec.places.length, buildings: rec.buildings.length, zones: rec.zones.length, removes, moves: rec.edits.length - removes };
    const recorded = rec.places.length + rec.edits.length + rec.buildings.length + rec.zones.length;
    if (recorded >= BIG) { show({ label: why, done: 0, total: recorded }); await wait(0); }
    const label = `Pilot: ${why}`;
    let base = useStore.getState().project;
    let pl = plan(base, rec);
    if (pl.ops.length) {
      if (shown) progress({ label: why, done: recorded, total: recorded });
      J().set({ gesture: 'place', target: pl.focus });
      await wait(LEAD_MS);
      if (signal.aborted) return failure('Cancelled.', 'Cancelled before applying. Nothing applied.');
      // Something else changed the layout while the hand moved: check the record again against what is there now.
      if (useStore.getState().project !== base) { base = useStore.getState().project; pl = plan(base, rec); }
    }
    const { line, text, partial } = describe(pl, res.ms, label, asked);
    const result = withLogs(text, rec.logs);
    if (!pl.ops.length) {
      if (recorded) return failure(line, result);
      J().set({ gesture: 'nod' });
      return { ok: true, line, text: result, result };
    }
    const st = useStore.getState();
    st.apply(pl.ops, label);
    if (pl.gone.length) { const gone = new Set(pl.gone); st.select(useStore.getState().selection.filter(id => !gone.has(id))); }
    // What a run built (or filled elsewhere) is shown and selected on the site, as the building tool does.
    if (pl.show) {
      const view = useStore.getState().view;
      if (pl.built.length && view !== 'site' && view !== 'world') st.set({ view: 'site' });
      if (pl.built.length || view === 'site' || view === 'world') st.set({ focus: { kind: 'building', id: pl.show, t: Date.now() } });
      st.select([`b:${pl.show}`]);
    }
    J().set({ gesture: 'nod' });
    return { ok: true, line, text: result, result, edit: true, ...(partial ? { partial } : {}) };
  } catch (e) {
    return failure('Script failed.', `The script could not be applied: ${e instanceof Error ? e.message : String(e)}. Nothing applied.`);
  } finally {
    clearTimeout(slow);
    if (shown) progress(null);
  }
}

let queue: Promise<unknown> = Promise.resolve();

/** The script tool: one program at a time, each run seeing the changes of the one before, each tied to its own request. */
export function runScript(input: ScriptInput): Promise<ScriptResult> {
  const signal = jobSignal();
  const next = queue.then(() => runScriptWith(input, inWorker, signal));
  queue = next.catch(() => undefined);
  return next;
}
