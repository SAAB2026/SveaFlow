import type { ViewMode } from '../core/types';

// The four altitudes a plan can be seen from, highest first. One zoom gesture walks this ladder.
export type Level = 'world' | 'site' | 'building' | 'room';
export const LEVELS: readonly Level[] = ['world', 'site', 'building', 'room'];
export type Dir = 'in' | 'out';

export const NOTCHES_TO_FILL = 3; // wheel notches at the zoom limit that open the next level
export const HOLD_MS = 240;       // pressure holds this long after the last notch
export const DRAIN_MS = 600;      // then drains from full to empty in this time
export const COOLDOWN_MS = 1100;  // after a crossing, keep zooming from starting another

export const levelIndex = (l: Level) => LEVELS.indexOf(l);

/** The level a view shows. Building views count as room level once the camera is framed on a room. */
export function levelOf(view: ViewMode, inRoom = false): Level {
  if (view === 'world') return 'world';
  if (view === 'site') return 'site';
  return inRoom ? 'room' : 'building';
}

/** One step deeper (zooming in), or null at the bottom. */
export const nextLevel = (l: Level): Level | null => LEVELS[levelIndex(l) + 1] ?? null;
/** One step higher (zooming out), or null at the top. */
export const prevLevel = (l: Level): Level | null => (levelIndex(l) > 0 ? LEVELS[levelIndex(l) - 1] : null);

/** Where pushing past the zoom limit leads from a view, or null when that edge is a dead end. */
export function crossing(view: ViewMode, dir: Dir): Level | null {
  if (view === 'site') return dir === 'in' ? 'building' : 'world';
  if (view === 'plan' || view === 'orbit') return dir === 'out' ? 'site' : null;
  return null;
}

/** Share of a full fill that one wheel event adds. Mouse notches count fully; trackpad deltas count by size. */
export function notchAmount(deltaY: number, deltaMode = 0, pinch = false): number {
  const px = deltaMode === 1 ? (deltaY * 100) / 3 : deltaMode === 2 ? deltaY * 800 : deltaY;
  const notch = Math.min(1, Math.abs(px) / (pinch ? 30 : 100));
  return notch / NOTCHES_TO_FILL;
}

export interface Pressure { value: number; last: number }
export const EMPTY: Pressure = { value: 0, last: -Infinity };

/** Pressure at time `now`: it holds briefly after the last input, then drains linearly. */
export function drain(p: Pressure, now: number): Pressure {
  if (p.value <= 0) return p.value === 0 ? p : { ...p, value: 0 };
  const idle = now - p.last - HOLD_MS;
  if (idle <= 0) return p;
  // Drain only the time since the hold ended or since the value was last read, whichever is later.
  return { value: Math.max(0, p.value - idle / DRAIN_MS), last: now - HOLD_MS };
}

/** Add input at time `now` (after draining what has elapsed). The result is clamped to 0..1. */
export function push(p: Pressure, amount: number, now: number): Pressure {
  const d = drain(p, now);
  return { value: Math.min(1, Math.max(0, d.value + amount)), last: now };
}

export const isFull = (p: Pressure) => p.value >= 0.999;

/** True when the controls already sit at the limit that a zoom in `dir` would push against. */
export function atLimit(dir: Dir, value: number, min: number, max: number, tol = 0.05): boolean {
  if (dir === 'in') return Number.isFinite(min) && value <= min * (1 + tol) + 1e-6;
  return Number.isFinite(max) && value >= max * (1 - tol) - 1e-6;
}

/**
 * Fill (0..1) of the rail segment between stop i and stop i+1 while pressure pulls from one level to another.
 * Segments fill in order starting at `from`; `up` says the fill grows upward (toward the world).
 */
export function segmentFill(from: Level, to: Level, pressure: number, i: number): { fill: number; up: boolean } {
  const a = levelIndex(from), b = levelIndex(to);
  const up = b < a;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  if (i < lo || i >= hi || pressure <= 0) return { fill: 0, up };
  const span = hi - lo, filled = Math.min(1, pressure) * span;
  const offset = up ? a - 1 - i : i - a; // segments already passed before reaching this one
  return { fill: Math.max(0, Math.min(1, filled - offset)), up };
}

/** Visible width in metres is small enough relative to a zone that the camera reads as being in that room. */
export const isRoomScale = (viewSpan: number, zoneSpan: number) => zoneSpan > 0 && viewSpan <= zoneSpan * 1.5;
