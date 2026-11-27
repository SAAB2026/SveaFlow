import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Shared textures, low-poly carrier geometry and the progress ring shader. Built once, reused.

export const RIBBON_W = 0.5;      // m, full ribbon incl. glow
export const TILE = 0.7;          // m of path per texture tile

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, ctx: c.getContext('2d')! };
}

function wrapTex(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.repeat.set(1 / TILE, 1);
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft glow band across v, bright core with rails. */
function paintBand(ctx: CanvasRenderingContext2D, w: number, h: number, core: number) {
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const d = Math.abs(y + 0.5 - h / 2) / (h / 2);
    let g = 255, a: number;
    if (d < core) { g = 205; a = 0.78; }
    else if (d < core + 0.06) { g = 255; a = 0.95; }
    else a = 0.34 * Math.pow(1 - (d - core) / (1 - core), 2);
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = g;
      img.data[k + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
}

let flowTex: THREE.CanvasTexture | null = null;
/** Ribbon tile with a chevron pointing along +u (travel direction). */
export function flowTexture(): THREE.CanvasTexture {
  if (flowTex) return flowTex;
  const W = 128, H = 64;
  const { c, ctx } = canvas(W, H);
  paintBand(ctx, W, H, 0.3);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  const cx = 70, hh = 15, arm = 13, depth = 16;
  ctx.moveTo(cx, H / 2);
  ctx.lineTo(cx - depth, H / 2 - hh);
  ctx.lineTo(cx - depth - arm, H / 2 - hh);
  ctx.lineTo(cx - arm, H / 2);
  ctx.lineTo(cx - depth - arm, H / 2 + hh);
  ctx.lineTo(cx - depth, H / 2 + hh);
  ctx.closePath();
  ctx.fill();
  flowTex = wrapTex(c);
  return flowTex;
}

let blockTex: THREE.CanvasTexture | null = null;
/** Dashed tile for a leg that has no free path. */
export function blockedTexture(): THREE.CanvasTexture {
  if (blockTex) return blockTex;
  const W = 128, H = 64;
  const { c, ctx } = canvas(W, H);
  paintBand(ctx, W, H, 0.0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, H / 2 - 10, 74, 20);
  blockTex = wrapTex(c);
  return blockTex;
}

let blobTex: THREE.CanvasTexture | null = null;
/** Soft contact shadow under carriers. */
export function blobTexture(): THREE.CanvasTexture {
  if (blobTex) return blobTex;
  const { c, ctx } = canvas(64, 64);
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, 'rgba(15,23,42,0.42)');
  g.addColorStop(1, 'rgba(15,23,42,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  blobTex = new THREE.CanvasTexture(c);
  return blobTex;
}

// ---------- geometry ----------

function tint(geo: THREE.BufferGeometry, hex: string): THREE.BufferGeometry {
  const col = new THREE.Color(hex);
  const n = geo.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function part(g: THREE.BufferGeometry, hex: string, x: number, y: number, z: number, rx = 0, rz = 0): THREE.BufferGeometry {
  if (rx) g.rotateX(rx);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return tint(g.index ? g.toNonIndexed() : g, hex);
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = mergeGeometries(parts, false)!;
  parts.forEach(p => p.dispose());
  return out;
}

const cache = new Map<string, THREE.BufferGeometry>();
const once = (k: string, f: () => THREE.BufferGeometry) => { let g = cache.get(k); if (!g) { g = f(); cache.set(k, g); } return g; };

/** AGV chassis, forward = +x, origin on the floor at its centre. */
export const agvGeometry = () => once('agv', () => merge([
  part(new RoundedBoxGeometry(0.74, 0.16, 0.52, 2, 0.06), '#273449', 0, 0.11, 0),
  part(new THREE.BoxGeometry(0.66, 0.012, 0.44), '#cbd5e1', 0, 0.195, 0),
  part(new THREE.BoxGeometry(0.035, 0.06, 0.5), '#f59e0b', 0.37, 0.1, 0),
  part(new THREE.BoxGeometry(0.035, 0.06, 0.5), '#f59e0b', -0.37, 0.1, 0),
  part(new THREE.CylinderGeometry(0.045, 0.05, 0.05, 10), '#0f172a', 0.27, 0.225, 0),
  part(new THREE.BoxGeometry(0.02, 0.025, 0.3), '#38bdf8', 0.375, 0.155, 0),
]));

/** Operator walking behind a hand cart; cart centre at origin, forward = +x. */
export const personGeometry = () => once('person', () => merge([
  part(new THREE.CapsuleGeometry(0.075, 0.62, 3, 8), '#334155', -0.66, 0.39, 0.085),
  part(new THREE.CapsuleGeometry(0.075, 0.62, 3, 8), '#334155', -0.66, 0.39, -0.085),
  part(new THREE.CapsuleGeometry(0.165, 0.34, 4, 10), '#f97316', -0.66, 1.04, 0),
  part(new THREE.BoxGeometry(0.3, 0.06, 0.06), '#f97316', -0.47, 0.98, 0.15),
  part(new THREE.BoxGeometry(0.3, 0.06, 0.06), '#f97316', -0.47, 0.98, -0.15),
  part(new THREE.SphereGeometry(0.115, 12, 8), '#e5b48a', -0.66, 1.43, 0),
  part(new THREE.SphereGeometry(0.125, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), '#f8fafc', -0.66, 1.46, 0),
]));

export const cartGeometry = () => once('cart', () => merge([
  part(new THREE.BoxGeometry(0.64, 0.045, 0.46), '#94a3b8', 0, 0.17, 0),
  part(new THREE.BoxGeometry(0.03, 0.82, 0.03), '#475569', -0.31, 0.58, 0.19),
  part(new THREE.BoxGeometry(0.03, 0.82, 0.03), '#475569', -0.31, 0.58, -0.19),
  part(new THREE.BoxGeometry(0.035, 0.035, 0.42), '#475569', -0.31, 0.99, 0),
  ...[[0.23, 0.18], [0.23, -0.18], [-0.23, 0.18], [-0.23, -0.18]].map(([x, z]) =>
    part(new THREE.CylinderGeometry(0.07, 0.07, 0.04, 10), '#111827', x, 0.07, z, Math.PI / 2)),
]));

/** Load box, unit size with its base on the origin; scaled per carrier type. */
export const loadGeometry = () => once('load', () => {
  const g = new RoundedBoxGeometry(1, 1, 1, 1, 0.06);
  g.translate(0, 0.5, 0);
  return g;
});

/** Traffic cone with a reflective band on a square foot. */
export const coneGeometry = () => once('cone', () => merge([
  part(new THREE.BoxGeometry(0.46, 0.04, 0.46), '#9f1239', 0, 0.02, 0),
  part(new THREE.ConeGeometry(0.19, 0.62, 16, 1, true), '#e11d48', 0, 0.35, 0),
  part(new THREE.CylinderGeometry(0.104, 0.134, 0.1, 16, 1, true), '#ffffff', 0, 0.3, 0),
]));

/** Coin facing +z. */
export const coinGeometry = () => once('coin', () => {
  const g = new THREE.CylinderGeometry(0.15, 0.15, 0.05, 28);
  g.rotateX(Math.PI / 2);
  return g;
});
export const rimGeometry = () => once('rim', () => new THREE.TorusGeometry(0.15, 0.022, 6, 28));

/** Thin pole from the floor to the coin, with a floor puck. Height 1 (scaled per stack level). */
export const poleGeometry = () => once('pole', () => merge([
  part(new THREE.CylinderGeometry(0.012, 0.012, 1, 6), '#ffffff', 0, 0.5, 0),
  part(new THREE.CylinderGeometry(0.11, 0.13, 0.03, 20), '#ffffff', 0, 0.015, 0),
]));

// ---------- progress ring ----------

export function ringMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */`
      attribute float aProgress;
      varying vec2 vUv; varying float vP; varying vec3 vC;
      void main() {
        vUv = uv; vP = aProgress;
        #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
        #else
          vC = vec3(0.04, 0.37, 1.0);
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vUv; varying float vP; varying vec3 vC;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float aa = fwidth(r) * 1.5;
        float band = smoothstep(0.7 - aa, 0.7, r) * (1.0 - smoothstep(0.98 - aa, 0.98, r));
        if (band < 0.01) discard;
        float f = fract(atan(p.x, p.y) / 6.2831853 + 1.0);
        float on = step(f, vP);
        vec3 col = mix(mix(vec3(1.0), vC, 0.18), vC, on);
        gl_FragColor = vec4(col, band * mix(0.9, 1.0, on));
        #include <colorspace_fragment>
      }`,
  });
}
