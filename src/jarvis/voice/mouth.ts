// The pilot's voice. Server speech (an MP3 stream) plays as it arrives through MediaSource; when the server
// has no voice, the browser's own speech synthesis reads the line with the best English male voice it has.
// Server speech plays through an analyser, so the pilot's mouth and the level bars follow the real audio.

import { registerVoiceLevel, unlockHeaders, useJarvis, type PilotGesture } from '../contract';
import { audioCtx } from './audio';
import { SpeechQueue, type SpeechItem } from './speech';
import { getStatus } from './status';
import { SYNTH_RATE, pickVoice } from './voices';

class Fallback extends Error {}

let serverOffUntil = 0;
const serverOn = () => Date.now() >= serverOffUntil;
const offFor = (ms: number) => { serverOffUntil = Date.now() + ms; };

// ---- phase and gesture while talking ----

/** Gestures that carry an action; talking does not override them. */
const ACTION_GESTURES = new Set<PilotGesture>(['point', 'place']);
let weSetSpeaking = false;

function setSpeaking(on: boolean) {
  const j = useJarvis.getState();
  if (on) {
    if (j.phase === 'listening') return; // the user holds the floor
    const patch: { phase?: 'speaking'; gesture?: PilotGesture } = {};
    if (j.phase !== 'speaking') patch.phase = 'speaking';
    if (j.gesture !== 'talk' && !ACTION_GESTURES.has(j.gesture)) patch.gesture = 'talk';
    if (patch.phase || patch.gesture) j.set(patch);
    weSetSpeaking = true;
    return;
  }
  if (!weSetSpeaking) return;
  weSetSpeaking = false;
  const patch: { phase?: 'idle'; gesture?: PilotGesture } = {};
  if (j.phase === 'speaking') patch.phase = 'idle';
  if (j.gesture === 'talk') patch.gesture = 'idle';
  if (patch.phase || patch.gesture) j.set(patch);
}

function recordTtsFirst(ms: number) {
  const j = useJarvis.getState();
  j.set({ latency: { ...j.latency, tts_first: Math.round(ms) } });
}

// ---- loudness of what is playing ----

let live: { an: AnalyserNode; buf: Float32Array<ArrayBuffer> } | null = null;
/** The current reply plays through the analyser (gaps between its sentences then read as silence). */
let measured = false;

/** Route an audio element through an analyser. Only while the audio context runs (else the element would go silent). */
function tap(audio: HTMLAudioElement): () => void {
  const c = audioCtx();
  if (!c || c.state !== 'running') return () => {};
  try {
    const src = c.createMediaElementSource(audio);
    const an = c.createAnalyser();
    an.fftSize = 512;
    an.smoothingTimeConstant = 0;
    src.connect(an);
    an.connect(c.destination);
    const me = { an, buf: new Float32Array(an.fftSize) };
    live = me;
    measured = true;
    return () => {
      if (live === me) live = null;
      try { src.disconnect(); an.disconnect(); } catch { /* already gone */ }
    };
  } catch { return () => {}; }
}

/** Speech loudness 0..1 from the analyser: -50 dB and below is silent, -14 dB and above is full. */
export function playingLevel(): number | null {
  if (!live) return measured ? 0 : null;
  live.an.getFloatTimeDomainData(live.buf);
  let sum = 0;
  for (let i = 0; i < live.buf.length; i++) sum += live.buf[i] * live.buf[i];
  const rms = Math.sqrt(sum / live.buf.length);
  const db = 20 * Math.log10(rms + 1e-9);
  return Math.max(0, Math.min(1, (db + 50) / 36));
}

// ---- server speech ----

interface Prefetch { ctrl: AbortController; res: Promise<Response> }

function fetchTts(text: string, signal: AbortSignal) {
  return fetch('/api/jarvis/tts', {
    method: 'POST', headers: { 'content-type': 'application/json', ...unlockHeaders() }, body: JSON.stringify({ text }), signal,
  });
}

function prepare(item: SpeechItem) {
  if (!serverOn()) return;
  const ctrl = new AbortController();
  const res = fetchTts(item.text, ctrl.signal);
  res.catch(() => {});
  item.data = { ctrl, res } satisfies Prefetch;
  item.cancel = () => ctrl.abort();
}

function waitUpdate(sb: SourceBuffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = () => { off(); resolve(); };
    const bad = () => { off(); reject(new Error('append')); };
    const off = () => { sb.removeEventListener('updateend', ok); sb.removeEventListener('error', bad); };
    sb.addEventListener('updateend', ok);
    sb.addEventListener('error', bad);
  });
}

async function appendChunk(sb: SourceBuffer, data: Uint8Array) {
  if (sb.updating) await waitUpdate(sb);
  const done = waitUpdate(sb);
  sb.appendBuffer(data as Uint8Array<ArrayBuffer>);
  await done;
}

const canStream = () => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg');

/** Plays an MP3 response, starting on the first chunk. Rejects with Fallback only if no audio ever played. */
function playStream(res: Response, signal: AbortSignal, onStart: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const audio = new Audio();
    const untap = tap(audio);
    const ms = new MediaSource();
    const url = URL.createObjectURL(ms);
    const reader = res.body!.getReader();
    let started = false;
    let settled = false;
    let watchdog = 0;
    const settle = (err?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      signal.removeEventListener('abort', onAbort);
      audio.pause();
      untap();
      audio.removeAttribute('src');
      try { audio.load(); } catch { /* detached */ }
      URL.revokeObjectURL(url);
      reader.cancel().catch(() => {});
      if (err !== undefined && !started) reject(new Fallback()); else resolve();
    };
    const onAbort = () => settle();
    signal.addEventListener('abort', onAbort);
    audio.addEventListener('playing', () => { if (!started) { started = true; onStart(); } });
    audio.addEventListener('ended', () => settle());
    audio.addEventListener('error', () => settle(new Error('decode')));
    ms.addEventListener('sourceopen', () => { void pump(); }, { once: true });
    audio.src = url;

    async function pump() {
      try {
        const sb = ms.addSourceBuffer('audio/mpeg');
        try { sb.mode = 'sequence'; } catch { /* already sequence */ }
        let any = false;
        for (;;) {
          const { value, done } = await reader.read();
          if (settled) return;
          if (done) break;
          if (!value?.length) continue;
          await appendChunk(sb, value);
          if (settled) return;
          if (!any) { any = true; audio.play().catch(e => settle(e ?? new Error('play'))); }
        }
        if (!any) { settle(new Error('empty')); return; }
        if (sb.updating) await waitUpdate(sb);
        if (ms.readyState === 'open') ms.endOfStream();
        // Safety net in case the ended event never comes.
        const left = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - audio.currentTime) : 15;
        watchdog = window.setTimeout(() => settle(), left * 1000 + 2000);
      } catch (e) { settle(e ?? new Error('stream')); }
    }
  });
}

/** Browsers without MediaSource MP3: wait for the whole clip, then play it. */
async function playWhole(res: Response, signal: AbortSignal, onStart: () => void): Promise<void> {
  const blob = await res.blob();
  if (signal.aborted) return;
  if (!blob.size) throw new Fallback();
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  const untap = tap(audio);
  await new Promise<void>((resolve, reject) => {
    let started = false;
    const end = (err?: unknown) => {
      signal.removeEventListener('abort', onAbort);
      audio.pause();
      untap();
      URL.revokeObjectURL(url);
      if (err !== undefined && !started) reject(new Fallback()); else resolve();
    };
    const onAbort = () => end();
    signal.addEventListener('abort', onAbort);
    audio.addEventListener('playing', () => { if (!started) { started = true; onStart(); } });
    audio.addEventListener('ended', () => end());
    audio.addEventListener('error', () => end(new Error('decode')));
    audio.play().catch(e => end(e ?? new Error('play')));
  });
}

async function playServer(item: SpeechItem, signal: AbortSignal, onStart: () => void) {
  const pre = item.data as Prefetch | undefined;
  let res: Response;
  try {
    if (pre) {
      if (signal.aborted) return;
      signal.addEventListener('abort', () => pre.ctrl.abort(), { once: true });
      res = await pre.res;
    } else res = await fetchTts(item.text, signal);
  } catch (e) {
    if (signal.aborted) return;
    offFor(15_000);
    throw new Fallback(e instanceof Error ? e.message : 'fetch');
  }
  if (res.status === 204) { offFor(120_000); throw new Fallback('off'); }
  if (!res.ok || !res.body) { offFor(30_000); throw new Fallback(`status ${res.status}`); }
  const type = res.headers.get('content-type') ?? '';
  if (type && !/audio|octet-stream/i.test(type)) { offFor(60_000); throw new Fallback(type); }
  await (canStream() ? playStream(res, signal, onStart) : playWhole(res, signal, onStart));
}

// ---- browser speech synthesis ----

let voice: SpeechSynthesisVoice | null | undefined;
let voicesHooked = false;

function bestVoice(): SpeechSynthesisVoice | null {
  if (typeof speechSynthesis === 'undefined') return null;
  if (!voicesHooked) {
    voicesHooked = true;
    speechSynthesis.addEventListener?.('voiceschanged', () => { voice = undefined; });
  }
  if (voice === undefined) {
    const list = speechSynthesis.getVoices();
    if (!list.length) return null;
    voice = pickVoice(list);
  }
  return voice;
}

function playSynth(text: string, signal: AbortSignal, onStart: () => void): Promise<void> {
  if (typeof speechSynthesis === 'undefined' || signal.aborted) return Promise.resolve();
  measured = false; // the browser voice cannot be measured: the figure simulates it
  return new Promise<void>(resolve => {
    const u = new SpeechSynthesisUtterance(text);
    const v = bestVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB';
    u.rate = SYNTH_RATE;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(watchdog);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => { speechSynthesis.cancel(); finish(); };
    // Some browsers drop the end event; never hold the queue longer than the line could take.
    const watchdog = setTimeout(finish, 5000 + text.length * 120);
    u.onstart = () => onStart();
    u.onend = finish;
    u.onerror = finish;
    signal.addEventListener('abort', onAbort);
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
  });
}

// ---- queue ----

async function play(item: SpeechItem, signal: AbortSignal) {
  const t0 = performance.now();
  let first = true;
  const onStart = () => {
    setSpeaking(true);
    if (first && item.first) recordTtsFirst(performance.now() - t0);
    first = false;
  };
  if (serverOn()) {
    try { await playServer(item, signal, onStart); return; }
    catch { if (signal.aborted) return; if (serverOn()) offFor(15_000); }
  }
  if (!signal.aborted) await playSynth(item.text, signal, onStart);
}

const queue = new SpeechQueue({ play, prepare, onBusy: busy => { if (!busy) { measured = false; setSpeaking(false); } } });

export function speak(text: string, opts?: { interrupt?: boolean }): Promise<void> {
  return queue.push(text, !!opts?.interrupt);
}

/** Cut the audio at once and drop anything queued. */
export function stop() {
  queue.clear();
  if (typeof speechSynthesis !== 'undefined' && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
}

export const isSpeaking = () => queue.active;

let ready = false;

/** One-time setup: check whether the server has a voice and warm up the voice list. */
export function initMouth() {
  if (ready) return;
  ready = true;
  registerVoiceLevel(playingLevel);
  bestVoice();
  void getStatus().then(st => { if (st && !st.tts) offFor(120_000); });
  // Turning spoken replies off silences the current line too.
  useJarvis.subscribe((s, prev) => { if (prev.voiceOut && !s.voiceOut) stop(); });
}
