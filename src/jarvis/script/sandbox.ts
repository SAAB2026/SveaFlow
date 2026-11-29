import { shouldInterruptAfterDeadline, type QuickJSContext, type QuickJSHandle, type QuickJSWASMModule } from 'quickjs-emscripten-core';
import PRELUDE from './prelude.js?raw';
import { keepoutsFor, type BuildingSpec } from './keepouts';
import { LIMITS, type SandboxResult } from './protocol';

// Runs one program in a fresh QuickJS runtime (WebAssembly): no DOM, no network, no app objects, only the
// planning API from prelude.js over a JSON copy of the site, plus one pure geometry answer (what a new building
// keeps clear). Time, memory and stack are capped.

/** Wrap the program in a strict function on its first line, so `return` works and line numbers stay the same. */
const wrap = (code: string) => `(function () { 'use strict'; ${code}\n})();`;

interface Thrown { name?: string; message?: string; stack?: string; lineNumber?: number }

function lineOf(e: Thrown): number | undefined {
  const m = /script\.js:(\d+)/.exec(e.stack ?? '');
  return m ? +m[1] : e.lineNumber;
}

/** The innermost named function of the program on the stack. */
function fnOf(e: Thrown): string | undefined {
  const m = /at ([\w$.]+) \(script\.js:/.exec(e.stack ?? '');
  return m?.[1];
}

function thrownText(v: unknown): string {
  let s: string;
  try { s = JSON.stringify(v) ?? String(v); } catch { s = String(v); }
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}

function take(vm: QuickJSContext, h: QuickJSHandle): unknown {
  try { return vm.dump(h); } finally { h.dispose(); }
}

/** The logs a failed program wrote before it stopped. */
function logsSoFar(vm: QuickJSContext): string[] {
  const r = vm.evalCode('__result()');
  if (r.error) { r.error.dispose(); return []; }
  const json = take(vm, r.value);
  try { return typeof json === 'string' ? (JSON.parse(json) as { logs: string[] }).logs : []; } catch { return []; }
}

export function runIn(engine: QuickJSWASMModule, code: string, snapshot: string): SandboxResult {
  const start = Date.now();
  const rt = engine.newRuntime();
  rt.setMemoryLimit(LIMITS.memoryBytes);
  rt.setMaxStackSize(LIMITS.stackBytes);
  rt.setInterruptHandler(shouldInterruptAfterDeadline(start + LIMITS.ms));
  const vm = rt.newContext();
  try {
    const snap = vm.newString(snapshot);
    vm.setProp(vm.global, '__snapshot', snap);
    snap.dispose();
    const keep = vm.newFunction('__keepouts', arg => {
      let spec: BuildingSpec | null = null;
      try { spec = JSON.parse(vm.getString(arg)) as BuildingSpec; } catch { spec = null; }
      return vm.newString(JSON.stringify(spec ? keepoutsFor(spec).map(k => ({ name: k.name, ...k.box })) : []));
    });
    vm.setProp(vm.global, '__keepouts', keep);
    keep.dispose();
    const pre = vm.evalCode(PRELUDE, 'api.js');
    if (pre.error) {
      const e = take(vm, pre.error) as Thrown;
      return { ok: false, kind: 'engine', message: `Planning API failed to start: ${e?.message ?? String(e)}`, logs: [], ms: Date.now() - start };
    }
    pre.value.dispose();
    const t0 = Date.now();
    rt.setInterruptHandler(shouldInterruptAfterDeadline(t0 + LIMITS.ms));
    const run = vm.evalCode(wrap(code), 'script.js');
    const ms = Date.now() - t0;
    if (run.error) {
      const raw = take(vm, run.error);
      const e: Thrown = raw && typeof raw === 'object' ? raw as Thrown : { message: String(raw) };
      // `throw {}` or `throw {code: 1}`: say what was thrown rather than a bare "Error".
      if (typeof e.message !== 'string') e.message = `threw ${thrownText(raw)}, not an Error`;
      const kind = e.message === 'interrupted' ? 'timeout' : e.message === 'out of memory' ? 'memory' : 'error';
      rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 200));
      const logs = kind === 'memory' ? [] : logsSoFar(vm);
      const message = e.name && e.name !== 'Error' ? `${e.name}: ${e.message}` : e.message ?? 'Error';
      // A stopped program reports where its function starts, not where it was: name the function instead.
      return kind === 'timeout' ? { ok: false, kind, message, fn: fnOf(e), logs, ms } : { ok: false, kind, message, line: lineOf(e), logs, ms };
    }
    run.value.dispose();
    rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 1000));
    const res = vm.evalCode('__result()');
    if (res.error) {
      const e = take(vm, res.error) as Thrown;
      return { ok: false, kind: 'memory', message: e?.message ?? 'Result too large', logs: [], ms };
    }
    const intents = take(vm, res.value);
    return typeof intents === 'string'
      ? { ok: true, intents, ms }
      : { ok: false, kind: 'engine', message: 'No result from the program', logs: [], ms };
  } finally {
    vm.dispose();
    rt.dispose();
  }
}
