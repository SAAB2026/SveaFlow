import { describe, expect, it } from 'vitest';
import { GLINT_OFF, GLINT_S, faceMode, ledTarget, makeFace, speechLevel, stepFace, type Face } from './face';
import type { JarvisPhase } from '../contract';

const DT = 1 / 60;

function run(f: Face, phase: JarvisPhase, from: number, seconds: number, each?: (f: Face, t: number, active: boolean) => void, still = false) {
  let t = from;
  for (let i = 0; i < seconds * 60; i++) {
    t += DT;
    const active = stepFace(f, { phase, t, still }, DT);
    each?.(f, t, active);
  }
  return t;
}

describe('speech level', () => {
  it('stays within 0..1 and rises and falls about four to five times a second', () => {
    let peaks = 0, prev = 0, rising = false, lo = 1, hi = 0;
    for (let t = 0; t < 10; t += 0.005) {
      const v = speechLevel(t);
      lo = Math.min(lo, v); hi = Math.max(hi, v);
      if (v > prev) rising = true;
      else if (rising && v < prev) { peaks++; rising = false; }
      prev = v;
    }
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(hi).toBeLessThanOrEqual(1);
    expect(hi).toBeGreaterThan(0.7);
    expect(peaks / 10).toBeGreaterThan(3.5);
    expect(peaks / 10).toBeLessThan(5.5);
  });

  it('leaves short pauses between words', () => {
    let quiet = 0;
    for (let t = 0; t < 20; t += 0.01) if (speechLevel(t) < 0.08) quiet++;
    // Gaps at syllable edges and between words, but mostly sound.
    expect(quiet / 2000).toBeGreaterThan(0.1);
    expect(quiet / 2000).toBeLessThan(0.5);
  });
});

describe('face', () => {
  it('follows speech smoothly, without jumps from frame to frame', () => {
    const f = makeFace();
    let maxStep = 0, last = 0, hi = 0;
    run(f, 'speaking', 0, 6, x => { maxStep = Math.max(maxStep, Math.abs(x.level - last)); last = x.level; hi = Math.max(hi, x.level); });
    expect(hi).toBeGreaterThan(0.5);
    expect(maxStep).toBeLessThan(0.12);
    expect(f.energy).toBeGreaterThan(0.15);
    expect(f.energy).toBeLessThan(0.8);
  });

  it('falls quiet and stops asking for frames once he stops talking', () => {
    const f = makeFace();
    let t = run(f, 'speaking', 0, 3);
    let active = true;
    t = run(f, 'idle', t, 3, (_, __, a) => { active = a; });
    expect(f.level).toBeLessThan(1e-3);
    // No glint is due right now: idle and settled means no frames needed.
    f.nextGlint = t + 10;
    stepFace(f, { phase: 'idle', t: t + DT, still: false }, DT);
    active = stepFace(f, { phase: 'idle', t: t + 2 * DT, still: false }, DT);
    expect(active).toBe(false);
  });

  it('sweeps a glint across the visor every few seconds', () => {
    const f = makeFace();
    let sweeps = 0, on = false;
    run(f, 'idle', 0, 30, x => {
      const now = x.glint !== GLINT_OFF;
      if (now && !on) sweeps++;
      on = now;
    });
    expect(sweeps).toBeGreaterThanOrEqual(4);
    expect(sweeps).toBeLessThanOrEqual(8);
  });

  it('glints when he starts to talk, and never with reduced motion', () => {
    const f = makeFace();
    f.nextGlint = 100;
    run(f, 'idle', 0, 1);
    stepFace(f, { phase: 'speaking', t: 1.1, still: false }, DT);
    stepFace(f, { phase: 'speaking', t: 1.1 + GLINT_S / 2, still: false }, DT);
    expect(f.glint).not.toBe(GLINT_OFF);
    const g = makeFace();
    let any = false;
    run(g, 'speaking', 0, 20, x => { if (x.glint !== GLINT_OFF) any = true; }, true);
    expect(any).toBe(false);
  });

  it('blinks the status light only while thinking', () => {
    const f = makeFace();
    let lo = 1, hi = 0;
    run(f, 'thinking', 0, 3, x => { lo = Math.min(lo, x.led); hi = Math.max(hi, x.led); });
    expect(hi - lo).toBeGreaterThan(0.6);
    expect(f.mode).toBe('think');
    const g = makeFace();
    let min = 1, max = 0;
    run(g, 'listening', 0, 1);
    run(g, 'listening', 1, 2, x => { min = Math.min(min, x.led); max = Math.max(max, x.led); });
    expect(max - min).toBeLessThan(0.02);
    expect(ledTarget('idle', 0, 0)).toBeLessThan(ledTarget('listen', 0, 0));
  });

  it('maps phases to what the face shows', () => {
    expect(faceMode('listening')).toBe('listen');
    expect(faceMode('thinking')).toBe('think');
    expect(faceMode('acting')).toBe('think');
    expect(faceMode('speaking')).toBe('talk');
    expect(faceMode('idle')).toBe('idle');
  });

  it('sways the hose more while talking than at rest', () => {
    const a = makeFace(), b = makeFace();
    let restMax = 0, talkMax = 0;
    run(a, 'idle', 0, 8, x => { restMax = Math.max(restMax, Math.abs(x.swayV)); });
    run(b, 'speaking', 0, 8, x => { talkMax = Math.max(talkMax, Math.abs(x.swayV)); });
    expect(talkMax).toBeGreaterThan(restMax);
  });
});

describe('measured voice', () => {
  it('follows the real loudness when it is given', () => {
    const f = makeFace(0);
    let t = 0;
    for (let i = 0; i < 30; i++) { t += DT; stepFace(f, { phase: 'speaking', t, still: false, voice: 0.9 }, DT); }
    expect(f.level).toBeGreaterThan(0.8);
    for (let i = 0; i < 30; i++) { t += DT; stepFace(f, { phase: 'speaking', t, still: false, voice: 0 }, DT); }
    expect(f.level).toBeLessThan(0.05);
  });

  it('falls back to the simulated rhythm without it', () => {
    const f = makeFace(0);
    let hi = 0, t = 0;
    for (let i = 0; i < 120; i++) { t += DT; stepFace(f, { phase: 'speaking', t, still: false, voice: null }, DT); hi = Math.max(hi, f.level); }
    expect(hi).toBeGreaterThan(0.4);
  });
});
