import { registerHandler, unlockHeaders, useJarvis } from '../contract';
import { handle } from './router';
import { trackPointer } from './pointer';

// Core of the pilot assistant: the utterance router (reflex first, brain second), pointing words,
// the layout summary for the brain, and the tool executor.

export { summary, buildSummary } from './summary';
export { execute, type ToolCall, type ExecResult } from './execute';
export { classify, kindOf, type Act, type Decision } from './classify';
export { handle } from './router';

let started = false;

/** Plug the router into the contract and start tracking the pointer for "here". Safe to call twice. */
export function startCore(): void {
  if (started) return;
  started = true;
  registerHandler(handle);
  trackPointer();
  // The server knows whether the brain has keys and budget; ask once at start.
  if (typeof fetch === 'function') {
    fetch('/api/jarvis/status', { headers: unlockHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then((s: { smart?: unknown } | null) => { if (s && typeof s.smart === 'boolean') useJarvis.getState().set({ smart: s.smart }); })
      .catch(() => { /* offline: reflex only */ });
  }
}
