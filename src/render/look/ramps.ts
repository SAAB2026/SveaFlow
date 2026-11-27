import { Color, DataTexture, LinearFilter, RGBAFormat, SRGBColorSpace, UnsignedByteType } from 'three';
import type { LensId } from './lensStore';

// 256×1 colour ramps. A field value v (0..1) picks ramp[v]; stops are sRGB hex.

export type Stop = [number, string];

export const RAMP_STOPS: Partial<Record<LensId, Stop[]>> = {
  // Three solid bands so neighbouring states never blend into a fourth colour.
  status: [[0, '#16a34a'], [0.333, '#16a34a'], [0.334, '#f59e0b'], [0.666, '#f59e0b'], [0.667, '#e11d48'], [1, '#e11d48']],
  flow: [[0, '#93c5fd'], [0.4, '#3b82f6'], [0.72, '#8b5cf6'], [1, '#ec4899']],
  safety: [[0, '#16a34a'], [0.45, '#84cc16'], [0.62, '#facc15'], [0.8, '#f97316'], [0.97, '#e11d48'], [1, '#e11d48']],
};

/** Field value for each status band (centre of its third of the ramp). */
export const STATUS_VALUE = { ok: 1 / 6, tight: 0.5, blocked: 5 / 6 } as const;

/** Samples the stops at t (0..1) and returns sRGB bytes. */
export function sampleStops(stops: Stop[], t: number): [number, number, number] {
  let i = 0;
  while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
  const [t0, c0] = stops[i], [t1, c1] = stops[Math.min(i + 1, stops.length - 1)];
  const k = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0;
  const a = new Color(c0).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
  const b = new Color(c1).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
  const mix = (x: number, y: number) => Math.round((x + (y - x) * k) * 255);
  return [mix(a.r, b.r), mix(a.g, b.g), mix(a.b, b.b)];
}

const cache = new Map<string, DataTexture>();

export function rampTexture(lens: LensId): DataTexture | null {
  const stops = RAMP_STOPS[lens];
  if (!stops) return null;
  let t = cache.get(lens);
  if (t) return t;
  const data = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = sampleStops(stops, i / 255);
    data.set([r, g, b, 255], i * 4);
  }
  t = new DataTexture(data, 256, 1, RGBAFormat, UnsignedByteType);
  t.colorSpace = SRGBColorSpace;
  t.magFilter = t.minFilter = LinearFilter;
  t.needsUpdate = true;
  cache.set(lens, t);
  return t;
}

/** CSS gradient of a ramp, for legend chips and swatches. */
export function rampCss(lens: LensId): string | null {
  const stops = RAMP_STOPS[lens];
  if (!stops) return null;
  return `linear-gradient(90deg, ${stops.map(([t, c]) => `${c} ${Math.round(t * 100)}%`).join(', ')})`;
}
