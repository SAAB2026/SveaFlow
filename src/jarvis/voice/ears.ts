// The pilot's ears. Push-to-talk captures one command; continuous listening waits for "pilot" or "jarvis".
// ElevenLabs realtime transcription is used when the server hands out a token; the browser's own
// recognizer always runs alongside a push-to-talk press as the fallback, and alone for the wake word.

import { heard, stopSpeaking, useJarvis, type PilotGesture } from '../contract';
import { audioCtx, earcon } from './audio';
import { Mic } from './mic';
import { isSpeaking } from './mouth';
import { ScribeSession } from './scribe';
import { fetchJson, getStatus } from './status';
import { useVoice, type VoiceProvider } from './store';
import { stripWake } from './wake';
import { Recognizer, speechRecognitionCtor, type Segment } from './webspeech';

/** Audio kept after the key is released: the last syllable often overlaps the release. */
const TAIL_MS = 150;
/** Longest wait for the final transcript after release. */
const FINAL_TIMEOUT_MS = 2500;
/** Meter level that counts as the user talking over the pilot, held for three readings (about 150 ms). */
const BARGE_LEVEL = 0.5;
/** After a bare "pilot", the next phrase within this window is the command. */
const ARM_MS = 6000;

const mic = new Mic();
let micOk = false;

// ---- shared state helpers ----

const CALM_GESTURES = new Set<PilotGesture>(['idle', 'talk', 'nod', 'shake']);

function setListening(on: boolean) {
  useVoice.setState({ listening: on });
  const j = useJarvis.getState();
  if (on) {
    const patch: { phase?: 'listening'; gesture?: PilotGesture } = {};
    if (j.phase === 'idle' || j.phase === 'speaking') patch.phase = 'listening';
    if (CALM_GESTURES.has(j.gesture)) patch.gesture = 'listen';
    if (patch.phase || patch.gesture) j.set(patch);
  } else releasePhase();
}

/** Hand the pilot back to idle if nothing else has claimed him since we set 'listening'. */
function releasePhase() {
  const j = useJarvis.getState();
  const patch: { phase?: 'idle'; gesture?: PilotGesture; partial?: string } = {};
  if (j.phase === 'listening') patch.phase = 'idle';
  if (j.gesture === 'listen') patch.gesture = 'idle';
  if (patch.phase || patch.gesture) { if (j.partial) patch.partial = ''; j.set(patch); }
}

function bargeIn() { if (isSpeaking()) stopSpeaking(); }

const join = (a: string, b: string) => (a && b ? `${a} ${b}` : a || b);

function emitPartial(text: string) {
  if (!text) return;
  useJarvis.getState().set({ partial: text });
  heard(text, false);
}

function emitFinal(text: string, lastInterimAt: number) {
  const now = performance.now();
  const stt = Math.round(now - (lastInterimAt || now));
  const merge = () => { const j = useJarvis.getState(); j.set({ latency: { ...j.latency, stt } }); };
  useJarvis.getState().set({ partial: '' });
  merge();
  earcon('done');
  heard(text, true);
  if (useJarvis.getState().latency.stt === undefined) merge();
  // If nothing picked the command up, do not leave the pilot stuck listening.
  setTimeout(() => { if (!pttSession && performance.now() >= armedUntil) releasePhase(); }, 1500);
}

// ---- provider and tokens ----

let scribeOffUntil = 0;
let spare: { p: Promise<string | null>; at: number } | null = null;
let useLanguage = true;

const baseProvider = (): VoiceProvider => (speechRecognitionCtor() ? 'webspeech' : 'none');

function setProvider(p: VoiceProvider) { if (useVoice.getState().provider !== p) useVoice.setState({ provider: p }); }

async function fetchToken(): Promise<string | null> {
  const res = await fetchJson('/api/jarvis/stt-token');
  if (!res || res.status !== 200) return null;
  try {
    const b = (await res.json()) as { token?: unknown };
    return typeof b.token === 'string' && b.token ? b.token : null;
  } catch { return null; }
}

/** Keep one token in hand so a press connects at once. Tokens last 15 minutes; a spare older than 10 is replaced. */
function refill() {
  if (Date.now() < scribeOffUntil) return;
  if (spare && Date.now() - spare.at < 10 * 60_000) return;
  const p = fetchToken();
  spare = { p, at: Date.now() };
  void p.then(v => { if (!v) scribeFailed(120_000); });
}

async function takeToken(): Promise<string | null> {
  refill();
  const s = spare;
  spare = null;
  const v = s ? await s.p : null;
  if (v) refill();
  return v;
}

function scribeFailed(ms: number) {
  scribeOffUntil = Date.now() + ms;
  spare = null;
  if (useVoice.getState().provider === 'scribe') setProvider(micOk ? baseProvider() : 'none');
}

async function chooseProvider() {
  if (!micOk) { setProvider(baseProvider()); return; }
  if (useVoice.getState().provider !== 'scribe') setProvider(baseProvider());
  if (Date.now() < scribeOffUntil) return;
  const st = await getStatus();
  if (st && !st.stt) { scribeFailed(120_000); return; }
  refill();
  const v = await spare?.p;
  if (v && Date.now() >= scribeOffUntil) setProvider('scribe');
}

// ---- push-to-talk ----

class PttSession {
  private web: Recognizer | null = null;
  private scribe: ScribeSession | null = null;
  private webText = '';
  private webPrefix = '';
  private webRestarts = 0;
  private webFinal: string | null = null;
  private webEnded = true;
  private scribePartial = '';
  private committed: string | null = null;
  private scribeDone = true;
  private shown = '';
  private lastInterimAt = 0;
  private readonly downAt = performance.now();
  private begun = false;
  private releaseAsked = false;
  private released = false;
  private finished = false;
  private grace = false;
  private timer = 0;

  private readonly onDone: () => void;

  constructor(onDone: () => void) { this.onDone = onDone; }

  begin(useScribe: boolean) {
    if (this.finished || this.begun) return;
    this.begun = true;
    if (speechRecognitionCtor()) this.startWeb();
    if (useScribe && micOk) void this.openScribe();
    if (!this.web && !this.scribe) { this.cancel(); earcon('error'); return; }
    if (this.releaseAsked) void this.release();
  }

  /** The browser recognizer. It can end by itself during a long pause; while the key is held it is restarted
   *  and the words so far are kept. */
  private startWeb() {
    let runText = '';
    const web: Recognizer = new Recognizer({
      onResult: (_changed, all) => {
        if (this.finished || this.web !== web) return;
        runText = all.text;
        this.webText = join(this.webPrefix, runText);
        this.show();
      },
      onEnd: () => {
        if (this.finished || this.web !== web) return;
        this.webPrefix = join(this.webPrefix, web.finalText || runText);
        this.webText = this.webPrefix;
        this.web = null;
        if (!this.released && this.webRestarts++ < 5) { this.startWeb(); if (this.web) return; }
        this.webEnded = true;
        this.webFinal = this.webPrefix;
        this.check();
      },
    });
    this.web = web;
    this.webEnded = false;
    if (!web.start()) { this.web = null; this.webEnded = true; }
  }

  private async openScribe() {
    const s: ScribeSession = new ScribeSession({
      onPartial: t => { if (this.scribe !== s) return; this.scribePartial = t; this.show(); },
      onCommitted: t => { if (this.scribe !== s) return; this.committed = t; this.scribeDone = true; this.check(); },
      onError: code => this.scribeError(s, code),
    });
    this.scribe = s;
    this.scribeDone = false;
    // Capture starts now; audio waits in the session until the socket is ready.
    mic.onPcm = pcm => s.send(pcm);
    mic.startCapture();
    const token = await takeToken();
    if (this.scribe !== s || this.finished) { s.close(); return; }
    if (!token) { this.scribeError(s, 'token'); return; }
    s.open(token, useLanguage ? 'en' : null);
  }

  private scribeError(s: ScribeSession, code: string) {
    if (this.scribe !== s) return;
    s.close();
    if (!s.heardSomething && useLanguage && (code === 'invalid_request' || code === 'input_error')) useLanguage = false;
    else if (code !== 'insufficient_audio_activity' && code !== 'commit_throttled') scribeFailed(60_000);
    this.scribe = null;
    this.scribeDone = true;
    this.scribePartial = '';
    mic.onPcm = null;
    void mic.stopCapture();
    if (!this.web && !this.released) { this.cancel(); earcon('error'); } // nothing left to listen with
    else { this.show(); this.check(); }
  }

  private best(): string {
    const raw = this.scribe && this.scribePartial ? this.scribePartial : this.webText;
    return stripWake(raw).rest;
  }

  private show() {
    if (this.finished) return;
    const text = this.best();
    if (!text || text === this.shown) return;
    this.shown = text;
    this.lastInterimAt = performance.now();
    bargeIn();
    emitPartial(text);
  }

  /** Key released: keep a short tail, then close the audio and wait for the final words. */
  async release() {
    this.releaseAsked = true;
    if (!this.begun || this.released || this.finished) return;
    this.released = true;
    await new Promise(r => setTimeout(r, TAIL_MS));
    if (this.finished) return;
    if (this.scribe) {
      await mic.stopCapture();
      mic.onPcm = null;
      this.scribe?.commit();
    }
    this.web?.stop();
    this.timer = window.setTimeout(() => this.finish(), FINAL_TIMEOUT_MS);
    this.check();
  }

  private check() {
    if (!this.released || this.finished) return;
    if (this.committed?.trim()) { this.finish(); return; }
    if (this.scribeDone && this.webEnded) { this.finish(); return; }
    // The browser already has the words: give the realtime service only a short grace to improve on them.
    if (this.webEnded && this.webFinal?.trim() && !this.grace) {
      this.grace = true;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.finish(), 800);
    }
  }

  private teardown() {
    this.finished = true;
    clearTimeout(this.timer);
    this.web?.abort();
    this.web = null;
    if (this.scribe) { this.scribe.close(); this.scribe = null; mic.onPcm = null; void mic.stopCapture(); }
  }

  private finish() {
    if (this.finished) return;
    const raw = this.committed?.trim() || this.webFinal?.trim() || this.scribePartial.trim() || this.webText.trim();
    this.teardown();
    const text = stripWake(raw).rest;
    if (text && useJarvis.getState().enabled) emitFinal(text, this.lastInterimAt);
    else {
      releasePhase();
      if (performance.now() - this.downAt > 600) earcon('error');
    }
    this.onDone();
  }

  /** Drop the press without acting on it. */
  cancel() {
    if (this.finished) return;
    this.teardown();
    releasePhase();
    this.onDone();
  }
}

let pttSession: PttSession | null = null;
let pttHeld = false;

export function pushToTalk(down: boolean) {
  if (down) void pttDown();
  else pttUp();
}

async function pttDown() {
  if (pttHeld || !useJarvis.getState().enabled) return;
  pttHeld = true;
  useVoice.setState({ held: true });
  audioCtx(); // resume audio inside the key or click gesture
  // Pressing to talk takes the floor at once, like the mic button; waiting for the first words leaves the
  // pilot talking over the user (realtime partials only start after about two seconds of audio).
  bargeIn();
  pttSession?.cancel();
  stopWake();
  const session: PttSession = new PttSession(() => {
    if (pttSession !== session) return;
    pttSession = null;
    useVoice.setState({ listening: false });
    startWake();
  });
  pttSession = session;
  setListening(true);
  earcon('listen');
  await startVoice();
  if (pttSession !== session) return;
  if (!started) { session.cancel(); return; } // microphone blocked
  // Look for the faster engine again once a failure has cooled down, for the next press.
  if (useVoice.getState().provider !== 'scribe' && Date.now() >= scribeOffUntil) void chooseProvider();
  session.begin(useVoice.getState().provider === 'scribe');
  if (!pttHeld) void session.release();
}

function pttUp() {
  if (!pttHeld) return;
  pttHeld = false;
  useVoice.setState({ held: false });
  void pttSession?.release();
}

// ---- level meter and barge-in ----

let loud = 0;
mic.onLevel = lv => {
  const prev = useVoice.getState().level;
  if (Math.abs(lv - prev) > 0.02 || (lv === 0 && prev !== 0)) useVoice.setState({ level: lv });
  if (pttHeld && lv > BARGE_LEVEL && isSpeaking()) {
    if (++loud >= 3) { loud = 0; stopSpeaking(); }
  } else loud = 0;
};

// ---- wake word ----

let wakeRec: Recognizer | null = null;
let wakeTimer = 0;
let wakeRetry = 0;
let wakeErr = '';
let armedUntil = 0;
let armTimer = 0;
const segs = new Map<number, { lastInterimAt: number; live: boolean }>();

function arm() {
  armedUntil = performance.now() + ARM_MS;
  clearTimeout(armTimer);
  armTimer = window.setTimeout(() => { armedUntil = 0; if (!pttSession) setListening(false); }, ARM_MS);
}

function disarm() { armedUntil = 0; clearTimeout(armTimer); }

function onWakeSegment(seg: Segment) {
  const st = segs.get(seg.index) ?? { lastInterimAt: 0, live: false };
  segs.set(seg.index, st);
  const m = stripWake(seg.text);
  const armed = performance.now() < armedUntil;
  if (!m.woke && !armed) {
    // An interim looked like the wake word but the final did not: let go quietly.
    if (seg.final && st.live) { st.live = false; setListening(false); }
    return;
  }
  if (!st.live) {
    st.live = true;
    bargeIn();
    if (!armed) earcon('listen');
    setListening(true);
  }
  if (!seg.final) {
    if (m.rest) { st.lastInterimAt = performance.now(); emitPartial(m.rest); }
    return;
  }
  st.live = false;
  if (!m.rest) { arm(); return; } // a bare "pilot": the command follows
  disarm();
  useVoice.setState({ listening: false });
  if (useJarvis.getState().enabled) emitFinal(m.rest, st.lastInterimAt);
}

function startWake() {
  clearTimeout(wakeTimer);
  if (!useVoice.getState().wake || pttSession || wakeRec || !started || !useJarvis.getState().enabled) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  segs.clear();
  wakeErr = '';
  const rec: Recognizer = new Recognizer({
    onResult: changed => { if (wakeRec !== rec) return; wakeRetry = 0; for (const s of changed) onWakeSegment(s); },
    onError: err => { wakeErr = err; },
    onEnd: () => { if (wakeRec !== rec) return; wakeRec = null; scheduleWake(); },
  });
  wakeRec = rec;
  if (!rec.start()) { wakeRec = null; wakeErr = 'start'; scheduleWake(); }
}

/** The browser ends continuous recognition now and then; start again, backing off on real errors. */
function scheduleWake() {
  if (wakeErr === 'not-allowed' || wakeErr === 'service-not-allowed') {
    applyWake(false);
    useJarvis.getState().set({ error: 'Microphone access is blocked.' });
    return;
  }
  const quiet = !wakeErr || wakeErr === 'no-speech' || wakeErr === 'aborted';
  const delay = quiet ? 120 : Math.min(10_000, 500 * 2 ** wakeRetry++);
  wakeTimer = window.setTimeout(startWake, delay);
}

function stopWake() {
  clearTimeout(wakeTimer);
  const r = wakeRec;
  wakeRec = null;
  r?.abort();
  if (armedUntil) { disarm(); if (!pttSession) setListening(false); }
}

function applyWake(on: boolean) {
  const can = on && !!speechRecognitionCtor();
  useVoice.setState({ wake: can });
  if (can) startWake(); else stopWake();
}

const WAKE_PREF = 'sveaflow.jarvis.wake';
function readWakePref(): boolean {
  try { return localStorage.getItem(WAKE_PREF) !== '0'; } catch { return true; }
}

/** Continuous listening for "pilot" / "jarvis". Remembered per browser. */
export function setWake(on: boolean) {
  try { localStorage.setItem(WAKE_PREF, on ? '1' : '0'); } catch { /* storage unavailable */ }
  if (on && !started) { useVoice.setState({ wake: !!speechRecognitionCtor() }); void startVoice(); return; }
  applyWake(on);
}

// ---- lifecycle ----

let started = false;
let starting: Promise<boolean> | null = null;
let hooked = false;

function hookOnce() {
  if (hooked) return;
  hooked = true;
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopWake(); else startWake(); });
  useJarvis.subscribe((s, prev) => {
    if (prev.enabled === s.enabled) return;
    if (s.enabled) startWake();
    else { stopWake(); pttSession?.cancel(); }
  });
}

/** Open the microphone and pick the transcription engine. Call from a user gesture. Resolves true when the mic is open. */
export function startVoice(): Promise<boolean> {
  if (starting) return starting;
  starting = (async () => {
    hookOnce();
    audioCtx();
    try { await mic.start(); micOk = true; }
    catch (e) {
      micOk = false;
      const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      if (denied) {
        useVoice.setState({ provider: 'none', wake: false });
        useJarvis.getState().set({ error: 'Microphone access is blocked.' });
        earcon('error');
        starting = null; // allow another try after the user changes the permission
        return false;
      }
    }
    started = true;
    void chooseProvider();
    applyWake(useVoice.getState().wake || readWakePref());
    return micOk;
  })();
  return starting;
}

/** Close the microphone and stop listening. Speaking is unaffected. */
export function stopVoice() {
  stopWake();
  pttSession?.cancel();
  pttHeld = false;
  mic.stop();
  useVoice.setState({ held: false });
  micOk = false;
  started = false;
  starting = null;
  useVoice.setState({ listening: false, level: 0 });
}
