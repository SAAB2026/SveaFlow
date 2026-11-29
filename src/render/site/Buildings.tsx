import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { Html, Text } from '@react-three/drei';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AssetDef, Building, Item, Opening, Vec2 } from '../../core/types';
import { useStore } from '../../core/store';
import { rad } from '../../core/geometry';
import { getAsset } from '../../catalog/catalog';
import { ribbonGeometry } from '../flow/path';
import ItemModel from '../ItemModel';
import { boxAt, flatPoly, hash, noRaycast, rng, sideOf, smoothPath, softRect } from './util';
import ParkingShell from '../levels/ParkingShell';

// One architectural shell per building: plinth, clad walls with a colour band, real door and gate openings,
// an overhanging roof with skylights and rooftop plant. Hover or selection fades the roof to show the interior.

const T = 0.3;        // wall thickness
const PLINTH = 0.15;
const ACCENT = '#0b5fff';
const ROOF_SEE = 0.14;

type Role = 'plinth' | 'clad' | 'pilaster' | 'corner' | 'base' | 'band' | 'glass' | 'door' | 'slat' | 'frame' | 'pdoor'
  | 'green' | 'sign' | 'rubber' | 'bumper' | 'lamp' | 'iwall';
type RoofRole = 'roof' | 'fascia' | 'sky' | 'unit' | 'fan';

class Parts<R extends string> {
  private m = new Map<R, THREE.BufferGeometry[]>();
  box(role: R, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
    if (Math.abs(x1 - x0) < 1e-4 || Math.abs(y1 - y0) < 1e-4 || Math.abs(z1 - z0) < 1e-4) return;
    this.add(role, boxAt(Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1), Math.min(z0, z1), Math.max(z0, z1)));
  }
  add(role: R, g: THREE.BufferGeometry) {
    const n = g.index ? g.toNonIndexed() : g;
    if (n !== g) g.dispose();
    if (!n.getAttribute('uv')) n.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n.getAttribute('position').count * 2), 2));
    const l = this.m.get(role);
    if (l) l.push(n); else this.m.set(role, [n]);
  }
  build(): [R, THREE.BufferGeometry][] {
    const out: [R, THREE.BufferGeometry][] = [];
    for (const [r, l] of this.m) {
      const g = l.length === 1 ? l[0] : mergeGeometries(l, false);
      if (l.length > 1) l.forEach(x => x.dispose());
      if (g) { g.computeBoundingSphere(); out.push([r, g]); }
    }
    return out;
  }
}

interface Side { key: 'n' | 'e' | 's' | 'w'; A: Vec2; u: Vec2; n: Vec2; L: number }
const sidesOf = (W: number, D: number): Side[] => [
  { key: 'n', A: { x: 0, y: 0 }, u: { x: 1, y: 0 }, n: { x: 0, y: -1 }, L: W },
  { key: 'e', A: { x: W, y: 0 }, u: { x: 0, y: 1 }, n: { x: 1, y: 0 }, L: D },
  { key: 's', A: { x: 0, y: D }, u: { x: 1, y: 0 }, n: { x: 0, y: 1 }, L: W },
  { key: 'w', A: { x: 0, y: 0 }, u: { x: 0, y: 1 }, n: { x: -1, y: 0 }, L: D },
];

const rotV = (v: Vec2, deg: number): Vec2 => {
  const t = rad(deg), c = Math.cos(t), s = Math.sin(t);
  return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c };
};

interface Shell {
  walls: [Role, THREE.BufferGeometry][];
  roof: [RoofRole, THREE.BufferGeometry][];
  sign: { pos: [number, number, number]; rotY: number; size: number; width: number; y: number; onWall: boolean };
  shadow: THREE.BufferGeometry;
  ring: THREE.BufferGeometry;
}

function buildShell(b: Building): Shell {
  const { width: W, depth: D, height: H, openings, walls } = b.doc.hall;
  const P = new Parts<Role>();
  const R = new Parts<RoofRole>();
  const bandH = Math.min(1.6, Math.max(0.9, H * 0.14));
  const bandY1 = H - 0.45, bandY0 = bandY1 - bandH;
  const baseY = 0.7;
  const sides = sidesOf(W, D);

  P.box('plinth', -0.5, W + 0.5, 0, PLINTH, -0.5, D + 0.5);

  for (const sd of sides) {
    const at = (s: number, d: number) => ({ x: sd.A.x + sd.u.x * s + sd.n.x * d, z: sd.A.y + sd.u.y * s + sd.n.y * d });
    const sbox = (role: Role, s0: number, s1: number, y0: number, y1: number, d0: number, d1: number) => {
      if (y1 <= y0 || s1 <= s0) return;
      const p = at(s0, d0), q = at(s1, d1);
      P.box(role, p.x, q.x, y0, y1, p.z, q.z);
    };
    const ops = openings
      .map(o => ({ o, side: sideOf(o.a, o.b, W, D) }))
      .filter(x => x.side?.key === sd.key)
      .map(({ o, side }) => {
        const s0 = Math.max(0.25, Math.min(side!.s(o.a), side!.s(o.b))), s1 = Math.min(sd.L - 0.25, Math.max(side!.s(o.a), side!.s(o.b)));
        return { o, s0, s1, h: Math.min(o.height, H - 0.6) };
      })
      .filter(x => x.s1 - x.s0 > 0.2)
      .sort((a, b) => a.s0 - b.s0);

    const layers = (s0: number, s1: number, y: number) => {
      if (y < baseY) sbox('base', s0, s1, y, baseY, -T / 2, T / 2 + 0.015);
      sbox('clad', s0, s1, Math.max(y, baseY), bandY0, -T / 2, T / 2);
      sbox('band', s0, s1, Math.max(y, bandY0), bandY1, -T / 2, T / 2 + 0.05);
      sbox('clad', s0, s1, Math.max(y, bandY1), H, -T / 2, T / 2);
    };

    const pieces: [number, number][] = [];
    let cur = 0;
    for (const op of ops) { if (op.s0 > cur) pieces.push([cur, op.s0]); cur = Math.max(cur, op.s1); }
    if (cur < sd.L) pieces.push([cur, sd.L]);
    for (const [s0, s1] of pieces) {
      layers(s0, s1, 0);
      // Ribbon windows, broken by openings; tall halls get a clerestory strip too.
      if (s1 - s0 > 4.5 && H >= 5) {
        const pad = 1.3;
        if (bandY0 > 4.6) sbox('glass', s0 + pad, s1 - pad, 2.5, 3.7, -T / 2 - 0.01, T / 2 + 0.025);
        if (H >= 9 && bandY0 - 2 > 4.6) sbox('glass', s0 + pad, s1 - pad, bandY0 - 1.7, bandY0 - 0.55, -T / 2 - 0.01, T / 2 + 0.025);
      }
    }
    for (const op of ops) {
      const { s0, s1, h, o } = op;
      layers(s0 - 0.001, s1 + 0.001, h);
      door(o, s0, s1, h);
    }

    // Structural rhythm: pilasters every ~6 m, skipping openings.
    const n = Math.max(1, Math.round(sd.L / 6));
    for (let i = 1; i < n; i++) {
      const s = (sd.L * i) / n;
      if (ops.some(op => s > op.s0 - 0.8 && s < op.s1 + 0.8)) continue;
      sbox('pilaster', s - 0.17, s + 0.17, baseY, bandY0, T / 2, T / 2 + 0.1);
    }

    function door(o: Opening, s0: number, s1: number, h: number) {
      const mid = (s0 + s1) / 2;
      if (o.kind === 'gate') {
        sbox('door', s0, s1, 0, h, -0.06, 0.06);
        for (let y = 0.35; y < h - 0.1; y += 0.42) sbox('slat', s0 + 0.04, s1 - 0.04, y, y + 0.07, 0.06, 0.085);
        sbox('frame', s0 - 0.2, s0, 0, h + 0.2, -T / 2, T / 2 + 0.09);
        sbox('frame', s1, s1 + 0.2, 0, h + 0.2, -T / 2, T / 2 + 0.09);
        sbox('frame', s0 - 0.2, s1 + 0.2, h, h + 0.2, -T / 2, T / 2 + 0.09);
        if (b.kind === 'warehouse') {
          // Dock shelter and bumpers.
          sbox('rubber', s0 - 0.6, s0 - 0.2, 0, h + 0.65, T / 2, T / 2 + 0.75);
          sbox('rubber', s1 + 0.2, s1 + 0.6, 0, h + 0.65, T / 2, T / 2 + 0.75);
          sbox('rubber', s0 - 0.6, s1 + 0.6, h + 0.2, h + 0.65, T / 2, T / 2 + 0.75);
          sbox('bumper', s0 + 0.15, s0 + 0.55, 0.25, 0.75, T / 2, T / 2 + 0.28);
          sbox('bumper', s1 - 0.55, s1 - 0.15, 0.25, 0.75, T / 2, T / 2 + 0.28);
        }
        sbox('lamp', mid - 0.35, mid + 0.35, h + 0.32, h + 0.44, T / 2, T / 2 + 0.22);
      } else {
        sbox(o.kind === 'emergency' ? 'green' : 'pdoor', s0, s1, 0, h, -0.06, 0.06);
        sbox('frame', s0 - 0.12, s0, 0, h + 0.12, -T / 2, T / 2 + 0.06);
        sbox('frame', s1, s1 + 0.12, 0, h + 0.12, -T / 2, T / 2 + 0.06);
        sbox('frame', s0 - 0.12, s1 + 0.12, h, h + 0.12, -T / 2, T / 2 + 0.06);
        sbox('frame', s0 - 0.55, s1 + 0.55, h + 0.32, h + 0.42, T / 2, T / 2 + 1.1);
        if (o.kind === 'emergency') sbox('sign', mid - 0.3, mid + 0.3, h + 0.14, h + 0.3, T / 2, T / 2 + 0.05);
        else sbox('lamp', mid - 0.15, mid + 0.15, h + 0.22, h + 0.3, T / 2, T / 2 + 0.12);
      }
    }
  }
  // Corner columns close the shell.
  for (const [x, z] of [[0, 0], [W, 0], [W, D], [0, D]]) P.box('corner', x - T / 2 - 0.06, x + T / 2 + 0.06, 0, H, z - T / 2 - 0.06, z + T / 2 + 0.06);

  // Interior partitions (anything not on the outer rectangle).
  for (const w of walls) {
    const onOuter = (Math.abs(w.a.y - w.b.y) < 0.05 && (Math.abs(w.a.y) < 0.3 || Math.abs(w.a.y - D) < 0.3)) ||
      (Math.abs(w.a.x - w.b.x) < 0.05 && (Math.abs(w.a.x) < 0.3 || Math.abs(w.a.x - W) < 0.3));
    if (onOuter) continue;
    const len = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (len < 0.05) continue;
    const g = new THREE.BoxGeometry(len, Math.min(w.height, H - 0.3), Math.max(0.1, w.thickness));
    g.rotateY(Math.atan2(-(w.b.y - w.a.y), w.b.x - w.a.x));
    g.translate((w.a.x + w.b.x) / 2, PLINTH + Math.min(w.height, H - 0.3) / 2, (w.a.y + w.b.y) / 2);
    P.add('iwall', g);
  }

  // Roof: deck, fascia, ridge skylights, rooftop plant.
  const o = 0.45;
  R.box('roof', -o, W + o, H, H + 0.3, -o, D + o);
  R.box('fascia', -o - 0.1, W + o + 0.1, H - 0.25, H + 0.55, -o - 0.1, -o);
  R.box('fascia', -o - 0.1, W + o + 0.1, H - 0.25, H + 0.55, D + o, D + o + 0.1);
  R.box('fascia', -o - 0.1, -o, H - 0.25, H + 0.55, -o, D + o);
  R.box('fascia', W + o, W + o + 0.1, H - 0.25, H + 0.55, -o, D + o);
  const alongX = W >= D;
  const long = alongX ? W : D, short = alongX ? D : W;
  const nSky = Math.max(1, Math.floor((short - 3) / 5.5));
  const skyAt: number[] = [];
  for (let i = 0; i < nSky; i++) {
    const c = short * (i + 0.5) / nSky;
    skyAt.push(c);
    const len = long - 5;
    if (len < 2) continue;
    const g = new THREE.CylinderGeometry(1.3 / 1.732, 1.3 / 1.732, len, 3).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2).scale(1, 0.62, 1);
    g.translate(0, 0.5 * (1.3 / 1.732) * 0.62, 0);
    if (!alongX) g.rotateY(Math.PI / 2);
    g.translate(alongX ? W / 2 : c, H + 0.3, alongX ? c : D / 2);
    R.add('sky', g);
  }
  const r = rng(hash(b.id));
  const units = Math.min(6, Math.max(2, Math.round((W * D) / 260)));
  const gaps = skyAt.length > 1 ? skyAt.slice(1).map((c, i) => (c + skyAt[i]) / 2) : [short * 0.18, short * 0.82];
  for (let k = 0; k < units; k++) {
    const across = gaps[k % gaps.length];
    const along = 3 + r() * Math.max(0.1, long - 6);
    const [ux, uz] = alongX ? [along, across] : [across, along];
    const sx = 1.6 + r() * 0.8, sz = 1.2 + r() * 0.4, sy = 0.9 + r() * 0.5;
    const [bx, bz] = alongX ? [sx, sz] : [sz, sx];
    R.box('unit', ux - bx / 2, ux + bx / 2, H + 0.3, H + 0.3 + sy, uz - bz / 2, uz + bz / 2);
    R.add('fan', new THREE.CylinderGeometry(0.42, 0.42, 0.08, 14).translate(ux, H + 0.3 + sy + 0.04, uz));
  }
  if (b.kind === 'workshop') {
    for (let k = 0; k < 2; k++) R.add('unit', new THREE.CylinderGeometry(0.22, 0.22, 2.2, 10).translate(W * (0.2 + 0.12 * k), H + 1.4, D * 0.25));
  }

  // Sign on the facade that faces the default camera (south in site coordinates).
  const best = sides.reduce((a, s) => (rotV(s.n, b.rotation).y > rotV(a.n, b.rotation).y ? s : a), sides[0]);
  const chars = Math.max(4, b.name.length);
  const sizeFor = (f0: number, f1: number, wall: boolean) =>
    Math.min(wall ? Math.min(2.4, (f1 - f0) * 0.62) : bandH * 0.62, (best.L * 0.8) / (chars * 0.72));
  // Large lettering on the cladding between the windows and the band; small halls letter the band itself.
  let free0 = H >= 5 && bandY0 > 4.6 ? 3.95 : baseY + 0.2;
  const free1 = bandY0 - 0.2;
  // Lettering never runs behind a door or its canopy: it starts above any opening it spans.
  const half = Math.min(best.L * 0.43, (chars * 0.72 * sizeFor(free0, free1, true)) / 2);
  for (const o of openings) {
    const sd = sideOf(o.a, o.b, W, D);
    if (sd?.key !== best.key) continue;
    const s0 = Math.min(sd.s(o.a), sd.s(o.b)) - 0.6, s1 = Math.max(sd.s(o.a), sd.s(o.b)) + 0.6;
    if (s1 < best.L / 2 - half || s0 > best.L / 2 + half) continue;
    free0 = Math.max(free0, Math.min(o.height, H - 0.6) + (o.kind === 'gate' ? 0.9 : 0.6));
  }
  const onWall = free1 - free0 > 1.1;
  const y = onWall ? (free0 + free1) / 2 : (bandY0 + bandY1) / 2;
  const size = sizeFor(free0, free1, onWall);
  const off = T / 2 + (onWall ? 0.14 : 0.07);
  const sp = { x: best.A.x + best.u.x * best.L / 2 + best.n.x * off, z: best.A.y + best.u.y * best.L / 2 + best.n.y * off };
  const sign = { pos: [sp.x, y, sp.z] as [number, number, number], rotY: Math.atan2(best.n.x, best.n.y), size, width: best.L * 0.86, y, onWall };

  // Fake sun shadow (the site key light sits low in the west-south-west) plus a tight contact skirt.
  const sun = rotV({ x: 0.36 * H, y: -0.2 * H }, -b.rotation);
  const sh = softRect(sun.x, sun.y, W + sun.x, D + sun.y, 1.6 + 0.22 * H, 0.045);
  const skirt = softRect(0, 0, W, D, 1.4, 0.046);
  const shadow = mergeGeometries([sh, skirt], false)!;
  sh.dispose(); skirt.dispose();

  const pad = 1.5;
  const loop = smoothPath([{ x: -pad, y: -pad }, { x: W + pad, y: -pad }, { x: W + pad, y: D + pad }, { x: -pad, y: D + pad }, { x: -pad, y: -pad }], 2.6);
  const ring = ribbonGeometry([loop], 2.2, 0.075, 0);

  return { walls: P.build(), roof: R.build(), sign, shadow, ring };
}

// ---- materials ----

const shared = new Map<string, THREE.Material>();
function sharedMat(key: string, make: () => THREE.Material) {
  let m = shared.get(key);
  if (!m) { m = make(); shared.set(key, m); }
  return m;
}

function wallMaterial(role: Role, color: string, dark: boolean): THREE.Material {
  const std = (c: string, rough = 0.7, metal = 0.05, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: metal, ...extra });
  if (role === 'band') return sharedMat(`band|${color}`, () => std(color, 0.45, 0.15));
  const key = `${role}|${dark ? 'd' : 'l'}`;
  return sharedMat(key, () => {
    switch (role) {
      case 'plinth': return std(dark ? '#5f656d' : '#c9cdd2', 0.9);
      case 'clad': return std(dark ? '#a8adb4' : '#eceef1', 0.6, 0.12);
      case 'pilaster': return std(dark ? '#8c929a' : '#d6dade', 0.6, 0.15);
      case 'corner': return std(dark ? '#5b616a' : '#9aa1aa', 0.55, 0.3);
      case 'base': return std(dark ? '#3a3f46' : '#59616b', 0.75, 0.1);
      case 'glass': return std(dark ? '#22303f' : '#4a6078', 0.1, 0.55, dark ? { emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: 0.32 } : { envMapIntensity: 1.5 });
      case 'door': return std(dark ? '#7d858f' : '#aab2bb', 0.45, 0.45);
      case 'slat': return std(dark ? '#5d646d' : '#8a939d', 0.45, 0.45);
      case 'frame': return std(dark ? '#30353c' : '#3c434b', 0.6, 0.3);
      case 'pdoor': return std('#4b5563', 0.5, 0.2);
      case 'green': return std('#15803d', 0.5, 0.1);
      case 'sign': return std('#14532d', 0.4, 0, { emissive: new THREE.Color('#22c55e'), emissiveIntensity: 1.1 });
      case 'rubber': return std('#1c1f24', 0.95, 0);
      case 'bumper': return std('#f5b301', 0.6, 0.05);
      case 'lamp': return std('#fff7e6', 0.3, 0, { emissive: new THREE.Color('#fff1cc'), emissiveIntensity: dark ? 1.6 : 0.5 });
      case 'iwall': return std(dark ? '#9ca3af' : '#e3e6ea', 0.8);
      default: return std('#cccccc');
    }
  });
}

function roofMaterials(dark: boolean): Record<RoofRole, THREE.MeshStandardMaterial> {
  const t = (c: string, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0.1, transparent: true, ...extra });
  return {
    roof: t(dark ? '#4d535b' : '#a7aeb7'),
    fascia: t(dark ? '#c9ced5' : '#f4f5f7', { metalness: 0.25, roughness: 0.4 }),
    sky: t('#dcebff', { emissive: new THREE.Color(dark ? '#ffd9a0' : '#bcd8ff'), emissiveIntensity: dark ? 0.5 : 0.25, roughness: 0.15, metalness: 0.2 }),
    unit: t(dark ? '#8a9099' : '#d3d8de', { metalness: 0.35, roughness: 0.45 }),
    fan: t('#2b3138', { roughness: 0.6 }),
  };
}

let shadowMat: THREE.MeshBasicMaterial | null = null;
const shadowMaterial = () => (shadowMat ??= new THREE.MeshBasicMaterial({ color: '#0b1220', vertexColors: true, transparent: true, opacity: 0.26, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));

const ringVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ringFrag = /* glsl */ `
uniform vec3 uColor; uniform float uTime; uniform float uStrength;
varying vec2 vUv;
void main(){
  float e = abs(vUv.y - 0.5) * 2.0;
  float glow = pow(1.0 - e, 1.8);
  float core = smoothstep(0.16, 0.0, e);
  float dash = 0.5 + 0.5 * sin(vUv.x * 1.1 - uTime * 3.0);
  float a = (glow * 0.42 + core * 0.55 + core * dash * 0.25) * uStrength;
  gl_FragColor = vec4(mix(uColor, vec3(1.0), core * 0.35), a);
}`;

// ---- interior ----

const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const interiorMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6, metalness: 0.1 });

function InteriorBoxes({ items, library }: { items: Item[]; library: AssetDef[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    items.forEach((it, i) => {
      M.compose(new THREE.Vector3(it.position.x, PLINTH + it.elevation, it.position.y), q.setFromAxisAngle(UP, rad(it.rotation)), new THREE.Vector3(it.size.w, it.size.h, it.size.d));
      m.setMatrixAt(i, M);
      m.setColorAt(i, c.set(it.color ?? getAsset(it.assetId, library)?.color ?? '#94a3b8'));
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }, [items, library]);
  if (!items.length) return null;
  return <instancedMesh key={items.length} ref={ref} args={[unitBox, interiorMat, items.length]} />;
}

function Interior({ b, active }: { b: Building; active: boolean }) {
  const library = useStore(s => s.project.library);
  const { width: W, depth: D } = b.doc.hall;
  const zoneGeos = useMemo(() => b.doc.zones.map(z => ({ g: flatPoly(z.polygon, PLINTH + 0.012), color: z.color, id: z.id })), [b.doc.zones]);
  useEffect(() => () => zoneGeos.forEach(z => z.g.dispose()), [zoneGeos]);
  const real = active && b.doc.items.length <= 80;
  return (
    <group>
      <mesh position={[W / 2, PLINTH + 0.004, D / 2]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[W, D]} />
        <meshStandardMaterial color="#d9dce0" roughness={0.85} />
      </mesh>
      {zoneGeos.map(z => (
        <mesh key={z.id} geometry={z.g} raycast={noRaycast}>
          <meshBasicMaterial color={z.color} transparent opacity={0.4} depthWrite={false} />
        </mesh>
      ))}
      {real ? (
        b.doc.items.map(it => (
          <group key={it.id} position={[it.position.x, PLINTH + it.elevation, it.position.y]} rotation={[0, rad(it.rotation), 0]}>
            <ItemModel item={it} selected={false} hovered={false} />
          </group>
        ))
      ) : (
        <InteriorBoxes items={b.doc.items} library={library} />
      )}
    </group>
  );
}

// ---- building ----

const KIND: Partial<Record<Building['kind'], string>> = { workshop: 'Workshop', assembly: 'Assembly', warehouse: 'Warehouse', office: 'Office', paint: 'Paint shop', utility: 'Utility', hangar: 'Hangar', composite: 'Composites', parking: 'Parking' };

function SiteBuilding({ b, hovered, selected, active, dark }: { b: Building; hovered: boolean; selected: boolean; active: boolean; dark: boolean }) {
  const invalidate = useThree(s => s.invalidate);
  const shell = useMemo(() => buildShell(b), [b.doc.hall, b.kind, b.id, b.name, b.rotation]);
  useEffect(() => () => {
    shell.walls.forEach(([, g]) => g.dispose());
    shell.roof.forEach(([, g]) => g.dispose());
    shell.shadow.dispose();
    shell.ring.dispose();
  }, [shell]);
  const roofMats = useMemo(() => roofMaterials(dark), [dark]);
  useEffect(() => () => Object.values(roofMats).forEach(m => m.dispose()), [roofMats]);
  const ringMat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: ringVert, fragmentShader: ringFrag, transparent: true, depthWrite: false,
    uniforms: { uColor: { value: new THREE.Color(ACCENT) }, uTime: { value: 0 }, uStrength: { value: 0 } },
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  }), []);
  useEffect(() => () => ringMat.dispose(), [ringMat]);

  const open = hovered || selected;
  const [inside, setInside] = useState(open);
  if (open && !inside) setInside(true);
  const fade = useRef(1);
  const plant = useRef<THREE.Group>(null);

  useFrame(({ clock }, dt) => {
    const target = open ? ROOF_SEE : 1;
    const f = fade.current;
    const strength = selected ? 1 : hovered ? 0.8 : 0;
    ringMat.uniforms.uStrength.value += (strength - ringMat.uniforms.uStrength.value) * Math.min(1, dt * 10);
    ringMat.uniforms.uTime.value = clock.elapsedTime;
    const ringLive = ringMat.uniforms.uStrength.value > 0.01;
    if (Math.abs(target - f) < 1e-3 && !ringLive) return;
    const next = Math.abs(target - f) < 4e-3 ? target : f + (target - f) * Math.min(1, dt * 7);
    fade.current = next;
    for (const m of Object.values(roofMats)) {
      m.opacity = next;
      m.depthWrite = next > 0.98;
    }
    roofMats.sky.opacity = next * (next > 0.98 ? 0.92 : 1);
    if (plant.current) plant.current.visible = next > 0.55;
    if (next === 1 && !open && inside) setInside(false);
    invalidate();
  });

  const { width: W, depth: D, height: H } = b.doc.hall;
  const roofMain = shell.roof.filter(([r]) => r === 'roof' || r === 'fascia' || r === 'sky');
  const roofPlant = shell.roof.filter(([r]) => r === 'unit' || r === 'fan');
  const count = b.doc.items.length;

  return (
    <group
      position={[b.origin.x, 0, b.origin.y]}
      rotation={[0, rad(b.rotation), 0]}
      userData={{ buildingId: b.id }}
    >
      <mesh geometry={shell.shadow} material={shadowMaterial()} raycast={noRaycast} renderOrder={-1} />
      {(hovered || selected) && <mesh geometry={shell.ring} material={ringMat} raycast={noRaycast} renderOrder={2} />}
      {/* A parking building is an open car park: decks, ramps and cars instead of a closed shell. */}
      {b.kind === 'parking' ? <ParkingShell b={b} dark={dark} /> : (
        <>
          {shell.walls.map(([role, g]) => <mesh key={role} geometry={g} material={wallMaterial(role, b.color, dark)} />)}
          {roofMain.map(([role, g]) => <mesh key={role} geometry={g} material={roofMats[role]} renderOrder={1} />)}
          <group ref={plant}>
            {roofPlant.map(([role, g]) => <mesh key={role} geometry={g} material={roofMats[role]} />)}
          </group>
        </>
      )}
      {b.kind !== 'parking' && <Text
        position={shell.sign.pos}
        rotation={[0, shell.sign.rotY, 0]}
        fontSize={shell.sign.size}
        maxWidth={shell.sign.width}
        whiteSpace="nowrap"
        letterSpacing={0.06}
        color={shell.sign.onWall ? signColor(b.color, dark) : '#ffffff'}
        anchorX="center"
        anchorY="middle"
        raycast={noRaycast}
      >
        {b.name.toUpperCase()}
      </Text>}
      {inside && b.kind !== 'parking' && <Interior b={b} active={active} />}
      {hovered && (
        <Html position={[W / 2, H + 3.2, D / 2]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div
            style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px 6px 9px', whiteSpace: 'nowrap',
              background: dark ? '#0f1218' : '#ffffff', color: dark ? '#e5e7eb' : '#0f172a',
              border: `1px solid ${dark ? 'rgba(255,255,255,.1)' : 'rgba(15,23,42,.08)'}`, borderRadius: 999,
              boxShadow: '0 6px 24px rgba(15,23,42,.14)', font: '500 12px Inter, system-ui, sans-serif',
              transform: 'translateY(-50%)',
            }}
          >
            <span style={{ width: 9, height: 9, borderRadius: 999, background: b.color, flex: 'none' }} />
            <span>{b.name}</span>
            <span style={{ color: dark ? '#94a3b8' : '#64748b', fontWeight: 400 }}>{count ? `${count} items` : KIND[b.kind] ?? ''}</span>
          </div>
        </Html>
      )}
    </group>
  );
}

/** Facade lettering in the building's colour, deepened a little so it reads on light cladding. */
function signColor(color: string, dark: boolean) {
  const c = new THREE.Color(color);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.min(1, hsl.s * 1.05), dark ? Math.max(0.18, hsl.l * 0.55) : Math.min(0.42, hsl.l * 0.85));
  return '#' + c.getHexString();
}

const MemoBuilding = memo(SiteBuilding);

export default function Buildings({ buildings, activeId, dark }: { buildings: Building[]; activeId: string; dark: boolean }) {
  const hover = useStore(s => s.hover);
  const selection = useStore(s => s.selection);
  const hoveredId = hover?.startsWith('b:') ? hover.slice(2) : null;
  return (
    <group>
      {buildings.map(b => (
        <MemoBuilding
          key={b.id}
          b={b}
          hovered={hoveredId === b.id}
          selected={selection.includes(`b:${b.id}`)}
          active={b.id === activeId}
          dark={dark}
        />
      ))}
    </group>
  );
}
