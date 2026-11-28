import { heard, useJarvis, JARVIS_UNLOCK_KEY, unlockHeaders } from './contract';

// Bootstrap for the pilot: starts the core (utterance handling) and voice (ears and mouth), then asks the
// server whether the smart route is available. Modules are found with a glob, so a module that is missing or
// fails to load leaves the rest of the planner running.

export interface VoiceModule {
  /** Registers the mouth and the hold-to-talk key; no microphone. */
  initVoice?: () => unknown;
  /** Also opens the microphone and wake-word listening (needs a user gesture). */
  startVoice?: () => unknown;
  pushToTalk?: (down: boolean) => unknown;
  setWake?: (on: boolean) => unknown;
  useVoice?: () => unknown;
}
interface CoreModule { startCore?: () => unknown }

const coreLoader = Object.values(import.meta.glob<CoreModule>('./core/index.ts'))[0];
const voiceLoader = Object.values(import.meta.glob<VoiceModule>('./voice/index.ts'))[0];

let voicePromise: Promise<VoiceModule | null> | null = null;
let voiceMod: VoiceModule | null = null;
const voiceListeners = new Set<(m: VoiceModule | null) => void>();

/** The voice module once loaded (null when it is missing or failed). */
export function loadVoice(): Promise<VoiceModule | null> {
  if (!voicePromise) {
    voicePromise = (voiceLoader ? voiceLoader() : Promise.resolve(null))
      .catch(e => { console.warn('[Jarvis] voice unavailable', e); return null; })
      .then(m => { voiceMod = m; voiceListeners.forEach(f => f(m)); return m; });
  }
  return voicePromise;
}
export function currentVoice(): VoiceModule | null { return voiceMod; }
export function onVoice(f: (m: VoiceModule | null) => void): () => void {
  voiceListeners.add(f);
  return () => { voiceListeners.delete(f); };
}

let started = false;
let voiceStarted = false;

/** Starts the pilot once. Safe to call from every mount. */
export function startJarvis(): void {
  if (started) return;
  started = true;
  readUnlock();
  if (import.meta.env.DEV) exposeForTests();
  void startCoreSafe();
  void loadVoice().then(m => { try { m?.initVoice?.(); } catch (e) { console.warn('[Jarvis] voice init failed', e); } });
  armVoiceOnGesture();
  void readStatus();
}

/** Starts voice now (also called by the mic button, which is itself a user gesture). */
export async function startVoiceNow(): Promise<VoiceModule | null> {
  const m = await loadVoice();
  if (m && !voiceStarted) {
    voiceStarted = true;
    try { await m.startVoice?.(); } catch (e) { console.warn('[Jarvis] voice failed to start', e); }
  }
  return m;
}

async function startCoreSafe() {
  try {
    const m = coreLoader ? await coreLoader() : null;
    await m?.startCore?.();
    if (import.meta.env.DEV) (window as unknown as { __jarvisReady?: boolean }).__jarvisReady = !!m?.startCore;
  } catch (e) {
    console.warn('[Jarvis] core unavailable', e);
  }
}

/** Browsers only open audio after a user gesture: start voice on the first one. */
function armVoiceOnGesture() {
  const events = ['pointerdown', 'keydown', 'touchstart'] as const;
  const once = () => {
    events.forEach(ev => window.removeEventListener(ev, once, true));
    void startVoiceNow();
  };
  events.forEach(ev => window.addEventListener(ev, once, { capture: true, passive: true }));
}

async function readStatus() {
  try {
    const res = await fetch('/api/jarvis/status', { headers: { accept: 'application/json', ...unlockHeaders() } });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) throw new Error(`status ${res.status}`);
    const body = await res.json() as { smart?: unknown };
    useJarvis.getState().set({ smart: body.smart === true });
  } catch {
    useJarvis.getState().set({ smart: false });
  }
}

/** ?unlock=CODE stores the code and drops it from the address bar so it is not shared by accident. */
function readUnlock() {
  try {
    const url = new URL(location.href);
    const code = url.searchParams.get('unlock');
    if (code === null) return;
    if (code) localStorage.setItem(JARVIS_UNLOCK_KEY, code);
    else localStorage.removeItem(JARVIS_UNLOCK_KEY);
    url.searchParams.delete('unlock');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  } catch { /* storage or history unavailable */ }
}

function exposeForTests() {
  const w = window as unknown as Record<string, unknown>;
  w.__jarvisHeard = (text: string, final = true) => heard(text, final);
  w.__jarvis = useJarvis;
}
