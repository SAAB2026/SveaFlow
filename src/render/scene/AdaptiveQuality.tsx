import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { create } from 'zustand';
import { sceneRef } from '../sceneRef';

// Keeps motion smooth on modest laptops by lowering the render resolution while the scene animates slowly,
// and returns to full sharpness as soon as there is headroom. A fast machine never leaves the top step.
//
// The canvas renders on demand, so only back-to-back frames say anything about speed: a gap longer than
// IDLE_GAP_MS means the scene was simply at rest, and that frame is not counted.

/** Resolution steps, as a share of the full pixel ratio. */
export const STEPS = [1, 0.8, 0.66, 0.55] as const;
export const MAX_DPR = 1.5;
const IDLE_GAP_MS = 120;
const WINDOW = 30;         // back-to-back frames per verdict
const SLOW_MS = 21;        // below ~48 fps
const DOWN_AFTER = 2;      // slow verdicts in a row before stepping down, so a one-off hitch (a shader compiling) never counts
const FAST_MS = 13.5;      // clear headroom on a high-refresh screen: step up
const UP_AFTER = 3;        // fast verdicts in a row before stepping up
const PROBE_REST_MS = 3000; // a 60 Hz screen never reads faster than ~16.7 ms, so after a rest one step up is tried again
const MAX_FLIPS = 4;       // stop bouncing between two steps: settle on the lower one

/** The current step. The Canvas reads it as its pixel-ratio range, so a step of 0 is exactly the full-quality range. */
/** `locked` holds the current step (for exports and measurements). */
export const useQuality = create<{ step: number; locked: boolean }>(() => ({ step: 0, locked: false }));
export const dprRange = (step: number): [number, number] => {
  const f = STEPS[Math.min(STEPS.length - 1, Math.max(0, step))];
  return [f, MAX_DPR * f];
};

/** Pure step logic, exported for tests: the next step after one verdict window. */
export function nextStep(step: number, avgMs: number, run: { slow: number; fast: number }): number {
  if (avgMs > SLOW_MS) {
    run.fast = 0;
    if (++run.slow >= DOWN_AFTER && step < STEPS.length - 1) { run.slow = 0; return step + 1; }
    return step;
  }
  run.slow = 0;
  if (avgMs < FAST_MS) {
    if (++run.fast >= UP_AFTER && step > 0) { run.fast = 0; return step - 1; }
    return step;
  }
  run.fast = 0;
  return step;
}

const cur = () => useQuality.getState().step;

// Ambient motion (people at work) needs no more than ~30 fps. Once the machine has shown it is slow, it asks
// for its next frame through ambientFrame() instead of at once, which halves the steady load at rest.
// Those paced frames are left out of the speed verdict, or the pacing itself would read as slowness.
const AMBIENT_MS = 33;
let ambientTimer: ReturnType<typeof setTimeout> | null = null;
let pacedFrame = false;
export function ambientFrame(invalidate: () => void) {
  if (cur() === 0) { invalidate(); return; }
  if (ambientTimer) return;
  ambientTimer = setTimeout(() => { ambientTimer = null; pacedFrame = true; invalidate(); }, AMBIENT_MS);
}

export default function AdaptiveQuality() {
  const st = useRef({ last: 0, sum: 0, n: 0, run: { slow: 0, fast: 0 }, flips: 0, floor: 0, lastDir: 0 });

  useFrame(() => {
    const s = st.current;
    const now = performance.now();
    const dt = now - s.last;
    s.last = now;
    if (pacedFrame) { pacedFrame = false; return; }
    if (dt > IDLE_GAP_MS) {
      // Back from a rest: drop the partial window, and on a capped screen try one step sharper.
      s.sum = 0; s.n = 0;
      if (dt > PROBE_REST_MS && cur() > s.floor) apply(cur() - 1);
      return;
    }
    if (dt <= 0 || document.visibilityState !== 'visible') return;
    s.sum += dt; s.n++;
    if (s.n < WINDOW) return;
    const avg = s.sum / s.n;
    s.sum = 0; s.n = 0;
    apply(nextStep(cur(), avg, s.run));
  });

  function apply(want: number) {
    const s = st.current;
    if (useQuality.getState().locked) return;
    let step = Math.max(want, s.floor);
    if (step === cur()) return;
    const dir = step > cur() ? 1 : -1;
    if (s.lastDir && dir !== s.lastDir && ++s.flips >= MAX_FLIPS) { s.floor = Math.max(cur(), step); step = s.floor; }
    s.lastDir = dir;
    if (step === cur()) return;
    useQuality.setState({ step });
    sceneRef.invalidate();
  }

  return null;
}
