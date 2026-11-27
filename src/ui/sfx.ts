import { useStore } from '../core/store';

// Soft synthesized interface sounds. No audio files: each cue is one or two short oscillator blips.
const VOLUME = 0.08;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let armed = false;

type Ctor = typeof AudioContext;
const AudioCtor = (): Ctor | undefined =>
  typeof window === 'undefined' ? undefined : window.AudioContext ?? (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext;

/** Browsers only allow audio after a user gesture, so the context is created on the first one. */
function unlock() {
  if (ctx) { if (ctx.state === 'suspended') void ctx.resume(); return; }
  const C = AudioCtor();
  if (!C) return;
  try {
    ctx = new C();
    master = ctx.createGain();
    master.gain.value = VOLUME;
    master.connect(ctx.destination);
  } catch { ctx = null; master = null; }
}

function arm() {
  if (armed || typeof window === 'undefined') return;
  armed = true;
  const once = () => {
    unlock();
    window.removeEventListener('pointerdown', once, true);
    window.removeEventListener('keydown', once, true);
  };
  window.addEventListener('pointerdown', once, true);
  window.addEventListener('keydown', once, true);
}
arm();

interface Blip { f: number; to?: number; at?: number; dur: number; type?: OscillatorType; gain?: number }

function play(blips: Blip[]) {
  if (useStore.getState().muted) return;
  if (!ctx) unlock();
  if (!ctx || !master || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + 0.005;
  for (const b of blips) {
    const start = t0 + (b.at ?? 0), end = start + b.dur;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = b.type ?? 'sine';
    osc.frequency.setValueAtTime(b.f, start);
    if (b.to) osc.frequency.exponentialRampToValueAtTime(b.to, end);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(b.gain ?? 1, start + Math.min(0.012, b.dur / 3));
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(g).connect(master);
    osc.start(start);
    osc.stop(end + 0.02);
  }
}

let lastSnap = 0;

export const pick = () => play([{ f: 520, to: 780, dur: 0.07, type: 'triangle', gain: 0.8 }]);
export const drop = () => play([
  { f: 340, to: 190, dur: 0.12, type: 'sine', gain: 1 },
  { f: 680, dur: 0.06, at: 0.01, type: 'triangle', gain: 0.25 },
]);
export const snap = () => {
  const now = performance.now();
  if (now - lastSnap < 90) return;
  lastSnap = now;
  play([{ f: 1500, dur: 0.025, type: 'sine', gain: 0.45 }]);
};
export const invalid = () => play([
  { f: 220, dur: 0.08, type: 'triangle', gain: 0.8 },
  { f: 175, dur: 0.11, at: 0.09, type: 'triangle', gain: 0.8 },
]);
export const undo = () => play([{ f: 660, to: 440, dur: 0.09, type: 'sine', gain: 0.7 }]);
export const redo = () => play([{ f: 440, to: 660, dur: 0.09, type: 'sine', gain: 0.7 }]);
