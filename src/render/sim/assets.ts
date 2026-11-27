import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { boxAt, tint } from '../site/util';

// Geometry, textures and shaders for the day simulation. Built once, shared by every mount.

export const PRESSURE_COLOR = { idle: '#94a3b8', flowing: '#16a34a', backing: '#f59e0b', overflow: '#e11d48' } as const;
export type Pressure = keyof typeof PRESSURE_COLOR;
export const PRESSURE_RANK: Record<Pressure, number> = { idle: 0, flowing: 1, backing: 2, overflow: 3 };

const cache = new Map<string, unknown>();
function once<T>(k: string, f: () => T): T {
  let v = cache.get(k) as T | undefined;
  if (v === undefined) { v = f(); cache.set(k, v); }
  return v;
}

export const CRATE = { w: 0.3, h: 0.21, gap: 0.04 };

/** Small tote with a darker rim; white body so the instance colour paints it in the flow colour. */
export const crateGeometry = () => once('crate', () => {
  const body = new RoundedBoxGeometry(CRATE.w, CRATE.h, CRATE.w, 1, 0.025).translate(0, CRATE.h / 2, 0);
  const rim = new THREE.BoxGeometry(CRATE.w + 0.012, 0.03, CRATE.w + 0.012).translate(0, CRATE.h - 0.015, 0);
  const g = mergeGeometries([tint(body, '#ffffff'), tint(rim, '#c7cdd6')], false)!;
  return g;
});

/** Soft disc with a brighter rim, for halos under stations. */
export const haloTexture = () => once('halo', () => {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.10)');
  g.addColorStop(0.62, 'rgba(255,255,255,0.32)');
  g.addColorStop(0.8, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.86, 'rgba(255,255,255,0.4)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
});

/** Expanding ripple rings, phase per instance (aPhase), driven by uTime. */
export function rippleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */`
      attribute float aPhase;
      varying vec2 vUv; varying float vPh; varying vec3 vC;
      void main() {
        vUv = uv; vPh = aPhase;
        #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
        #else
          vC = vec3(0.88, 0.11, 0.28);
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec2 vUv; varying float vPh; varying vec3 vC;
      void main() {
        float r = length(vUv * 2.0 - 1.0);
        if (r > 1.0) discard;
        float a = 0.0;
        for (int k = 0; k < 3; k++) {
          float p = fract(uTime * 0.45 + vPh + float(k) / 3.0);
          float d = abs(r - p);
          a += smoothstep(0.07, 0.0, d) * (1.0 - p) * 0.9;
        }
        a += smoothstep(0.22, 0.0, r) * 0.55;
        if (a < 0.01) discard;
        gl_FragColor = vec4(mix(vC, vec3(1.0), 0.12), min(a, 1.0));
        #include <colorspace_fragment>
      }`,
  });
}

// ---------------------------------------------------------------- site movers (forward = +X, base at y = 0)
// White parts take the route colour from the instance colour; dark parts stay dark.

export type SiteKind = 'truck' | 'forklift' | 'small' | 'person';

export const siteMoverGeometry = (k: SiteKind) => once(`site-${k}`, () => {
  const m = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs, false)!;
  const wheel = (x: number, z: number, r: number, w = 0.3) => tint(new THREE.CylinderGeometry(r, r, w, 8).rotateX(Math.PI / 2).translate(x, r, z), '#16181c');
  if (k === 'truck') return m([
    tint(boxAt(-5.2, 2.4, 0.95, 4.0, -1.25, 1.25), '#ffffff'),
    tint(boxAt(-5.2, 4.9, 0.45, 0.95, -1.0, 1.0), '#2a2f36'),
    tint(boxAt(2.6, 4.9, 0.7, 3.2, -1.2, 1.2), '#e5e7eb'),
    tint(boxAt(4.88, 4.95, 1.9, 2.9, -1.1, 1.1), '#1f2a37'),
    ...[-4.2, -2.9, 3.7].flatMap(x => [wheel(x, -1.05, 0.5), wheel(x, 1.05, 0.5)]),
  ]);
  if (k === 'forklift') return m([
    tint(boxAt(-1.2, 0.7, 0.25, 1.25, -0.55, 0.55), '#ffffff'),
    tint(boxAt(-1.0, 0.6, 2.1, 2.18, -0.55, 0.55), '#2b3138'),
    tint(boxAt(0.75, 0.88, 0.1, 2.4, -0.45, 0.45), '#3a4048'),
    tint(boxAt(0.88, 1.9, 0.08, 0.16, -0.4, 0.4), '#9aa3ad'),
    tint(boxAt(0.95, 1.85, 0.16, 0.9, -0.42, 0.42), '#d2b483'),
    wheel(0.45, -0.5, 0.25, 0.22), wheel(0.45, 0.5, 0.25, 0.22), wheel(-0.95, -0.5, 0.22, 0.2), wheel(-0.95, 0.5, 0.22, 0.2),
  ]);
  if (k === 'small') return m([
    tint(boxAt(-0.85, 0.85, 0.08, 0.38, -0.52, 0.52), '#ffffff'),
    tint(boxAt(-0.6, 0.6, 0.38, 0.95, -0.4, 0.4), '#c8a26e'),
    tint(boxAt(0.83, 0.87, 0.14, 0.24, -0.3, 0.3), '#7dd3fc'),
  ]);
  return m([
    tint(new THREE.CylinderGeometry(0.17, 0.13, 0.9, 8).translate(0, 0.45, 0), '#2d3748'),
    tint(new THREE.CapsuleGeometry(0.2, 0.4, 2, 8).translate(0, 1.18, 0), '#ffffff'),
    tint(new THREE.SphereGeometry(0.12, 8, 6).translate(0, 1.62, 0), '#e2b08e'),
  ]);
});

export function siteKindOf(mover: string): SiteKind {
  if (mover === 'truck' || mover === 'aircraft') return 'truck';
  if (mover === 'forklift') return 'forklift';
  if (mover === 'person') return 'person';
  return 'small';
}

// ---------------------------------------------------------------- wear texture

export type WearLevel = 0 | 1 | 2; // Quiet, Busy, Crowded

function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * RGBA texture at raster resolution from quantised levels (row-major, y down). Quiet cells stay clear;
 * Busy and Crowded cells get a worn tint. A 3 x 3 blur and linear filtering soften the grid steps.
 */
export function wearTexture(levels: Uint8Array, w: number, h: number, tone: { busy: string; crowded: string; busyA: number; crowdedA: number }): THREE.DataTexture {
  const a0 = new Float32Array(w * h);
  for (let i = 0; i < a0.length; i++) a0[i] = levels[i] === 2 ? tone.crowdedA : levels[i] === 1 ? tone.busyA : 0;
  const data = new Uint8Array(w * h * 4);
  const cb = new THREE.Color(tone.busy), cc = new THREE.Color(tone.crowded), c = new THREE.Color();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        sum += a0[yy * w + xx] * (dx || dy ? 1 : 2); n += dx || dy ? 1 : 2;
      }
      const a = Math.max(a0[y * w + x] * 0.8, sum / n);
      const k = (y * w + x) * 4;
      c.copy(cb).lerp(cc, Math.min(1, Math.max(0, (a - tone.busyA) / Math.max(1e-6, tone.crowdedA - tone.busyA))));
      data[k] = Math.round(c.r * 255);
      data[k + 1] = Math.round(c.g * 255);
      data[k + 2] = Math.round(c.b * 255);
      data[k + 3] = Math.round(Math.min(1, a) * 255);
    }
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Tiling scuff noise used as an alpha map over the wear: speckle plus short streaks. */
export const scuffTexture = () => once('scuff', () => {
  const S = 64;
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const n = hash2(x, y), streak = hash2(x >> 3, y);
    const v = 0.55 + 0.35 * n + (streak > 0.82 ? 0.25 : 0);
    const k = (y * S + x) * 4;
    data[k] = data[k + 1] = data[k + 2] = Math.round(Math.min(1, v) * 255);
    data[k + 3] = 255;
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
});
