import type { JarvisPhase } from '../contract';
import { clamp, damp } from './pose';

// Face behaviour shared by the streamer cam and the walk companion: how loud he talks, the glint sweeping
// across the visor, the status light on the helmet and the sway of the oxygen hose. Plain numbers, so it can be
// tested without a renderer. Speech loudness comes from the audio as it plays; when it cannot be measured (the
// browser's own voice) it is simulated from the speaking phase with a syllable-like rhythm.

export type FaceMode = 'idle' | 'listen' | 'think' | 'talk';

export interface Face {
  /** Fast loudness 0..1 that follows each syllable (valve pulse, small head bobs). */
  level: number; levelV: number;
  /** Slow phrase energy 0..1 (bigger nods). */
  energy: number; energyV: number;
  /** Glint streak position across the visor, or GLINT_OFF. */
  glint: number;
  glintAt: number;
  nextGlint: number;
  /** Status light brightness 0..1 and what it shows. */
  led: number; ledV: number;
  mode: FaceMode;
  /** Hose sway, about -1..1. */
  sway: number; swayV: number;
  phase: JarvisPhase;
}

export interface FaceInput {
  phase: JarvisPhase;
  t: number;
  still: boolean;
  /** Start glints on his own (default true). A figure that renders only on demand turns this off while it stands idle. */
  glints?: boolean;
  /** Measured loudness of the speech playing now, 0..1, or null/undefined to simulate it. */
  voice?: number | null;
}

export const GLINT_OFF = -9;
/** Seconds a glint takes to cross the visor. */
export const GLINT_S = 0.85;

export function makeFace(t = 0): Face {
  return {
    level: 0, levelV: 0, energy: 0, energyV: 0, glint: GLINT_OFF, glintAt: -99, nextGlint: t + 1.2,
    led: 0.25, ledV: 0, mode: 'idle', sway: 0, swayV: 0, phase: 'idle',
  };
}

const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/**
 * Simulated loudness of speech at time t (seconds), 0..1: about four and a half syllables a second with uneven
 * lengths and strengths, a short pause between words every few syllables, and a slow swell over the phrase.
 */
export function speechLevel(t: number): number {
  const w = t * 4.4 + 0.35 * Math.sin(t * 1.7) + 0.2 * Math.sin(t * 3.1 + 1);
  const i = Math.floor(w), f = w - i;
  const strength = 0.45 + 0.55 * hash(i);
  const pause = hash(i + 517.3) < 0.2 ? 0.06 : 1;
  const phrase = 0.78 + 0.22 * Math.sin(t * 0.9 + 0.5);
  return clamp(strength * pause * phrase * Math.pow(Math.sin(Math.PI * f), 0.6), 0, 1);
}

export function faceMode(phase: JarvisPhase): FaceMode {
  return phase === 'listening' ? 'listen' : phase === 'thinking' || phase === 'acting' ? 'think' : phase === 'speaking' ? 'talk' : 'idle';
}

/** Status light target: steady when idle, listening or talking, blinking while he thinks. */
export function ledTarget(mode: FaceMode, t: number, level: number): number {
  if (mode === 'think') return (t * 2.4) % 1 < 0.5 ? 1 : 0.12;
  if (mode === 'listen') return 0.85;
  if (mode === 'talk') return 0.55 + 0.45 * level;
  return 0.25;
}

const sp = { x: 0, v: 0 };

/** Advance the face by dt seconds. Returns true while it needs frames. */
export function stepFace(f: Face, inp: FaceInput, dt: number): boolean {
  const h = clamp(dt, 0, 0.1), t = inp.t;
  const speaking = inp.phase === 'speaking';
  const mode = faceMode(inp.phase);

  // A fresh glint whenever he starts listening or talking, and every few seconds on his own.
  if (inp.phase !== f.phase) {
    if ((mode === 'listen' || mode === 'talk') && t - f.glintAt > GLINT_S) f.nextGlint = t;
    f.phase = inp.phase;
  }
  f.mode = mode;
  if (inp.still) f.glint = GLINT_OFF;
  else {
    if (t >= f.nextGlint && inp.glints !== false) { f.glintAt = t; f.nextGlint = t + 4 + 3 * hash(Math.floor(t * 10)); }
    const k = (t - f.glintAt) / GLINT_S;
    f.glint = k >= 0 && k <= 1 ? -0.35 + 1.9 * (k * k * (3 - 2 * k)) : GLINT_OFF;
  }

  const want = speaking ? (inp.still ? 0.35 : inp.voice != null ? clamp(inp.voice, 0, 1) : speechLevel(t)) : 0;
  damp(f.level, f.levelV, want, 24, h, sp); f.level = clamp(sp.x, 0, 1); f.levelV = sp.v;
  damp(f.energy, f.energyV, f.level, 3.5, h, sp); f.energy = sp.x; f.energyV = sp.v;
  damp(f.led, f.ledV, ledTarget(mode, t, f.level), 30, h, sp); f.led = sp.x; f.ledV = sp.v;
  const swayTo = (inp.still ? 0 : 0.45 * Math.sin(Math.PI * 2 * 0.31 * t)) + 1.6 * (f.level - f.energy);
  damp(f.sway, f.swayV, swayTo, 7, h, sp); f.sway = sp.x; f.swayV = sp.v;

  // The slow idle drift of the hose rides on the idle tick; only talking, blinking and glints need full frames.
  const settling = Math.abs(f.levelV) + Math.abs(f.energyV) + Math.abs(f.ledV) > 2e-3 || f.level > 1e-3 || f.energy > 1e-3;
  return speaking || mode === 'think' || f.glint !== GLINT_OFF || settling;
}
