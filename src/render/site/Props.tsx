import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Vec2 } from '../../core/types';
import { useStore } from '../../core/store';
import { offsetPolyline } from '../flow/path';
import { blobTex, boxAt, canvasTex, flatPoly, hash, mat, noRaycast, parkingBays, rng, tint, walk, type SiteLayout } from './util';

// Trees, parked cars, the boundary fence with its gate, and a container yard. Everything repeated is instanced.

interface Tree { v: 0 | 1 | 2; x: number; y: number; s: number; rot: number; color: string }
interface Box { x: number; y: number; z: number; yaw: number; color: string; sy?: number }

const BROADLEAF = ['#7aa556', '#6a9a4a', '#8db45e', '#5d8c45', '#98b862', '#86a94f', '#b49a48'];
const CONIFER = ['#3e6e4b', '#4a7b53', '#355f43', '#44704a'];
const COLUMN = ['#6e9b4f', '#7ba65a', '#649247'];
const CAR = ['#e7e9ec', '#f4f5f6', '#a3a9b1', '#c5cad0', '#3d434b', '#22262c', '#7a2630', '#24406b', '#5b6470', '#9c6a2e', '#4d5f3a', '#d9d4c7'];
const CONTAINER = ['#b4472f', '#2f5f8a', '#3d7a4f', '#c48a2c', '#6b7280', '#8a2f4a', '#2d6f73'];

// ---- geometry ----

function treeGeos() {
  const ico = (r: number, x: number, y: number, z: number, sy = 1) => new THREE.IcosahedronGeometry(r, 1).scale(1, sy, 1).translate(x, y, z);
  const cone = (r: number, h: number, y: number) => new THREE.ConeGeometry(r, h, 7).translate(0, y + h / 2, 0);
  const clean = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs.map(g => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }), false)!;
  return {
    trunk: new THREE.CylinderGeometry(0.11, 0.17, 1.9, 6).translate(0, 0.95, 0),
    canopy: [
      clean([ico(1.65, 0, 3.0, 0), ico(1.15, 0.75, 3.9, 0.3), ico(1.05, -0.7, 3.55, -0.45)]),
      clean([cone(1.55, 3.0, 1.4), cone(1.15, 2.4, 3.1), cone(0.7, 1.8, 4.5)]),
      clean([ico(1.2, 0, 3.7, 0, 1.7), ico(0.8, 0.2, 5.4, 0.1, 1.3)]),
    ],
  };
}

function carGeos() {
  const ext = (pts: [number, number][], width: number) => {
    const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    return new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: false }).translate(0, 0, -width / 2);
  };
  const body = ext([[-2.2, 0.3], [2.2, 0.3], [2.24, 0.6], [2.02, 0.84], [0.9, 0.92], [-2.0, 0.98], [-2.22, 0.92]], 1.78);
  const roof = boxAt(-1.22, 0.3, 1.34, 1.42, -0.74, 0.74);
  const cabin = ext([[0.92, 0.9], [0.32, 1.36], [-1.24, 1.38], [-1.96, 0.96]], 1.6);
  const wheels = [-1.38, 1.38].flatMap(x => [-0.8, 0.8].map(z => new THREE.CylinderGeometry(0.33, 0.33, 0.24, 10).rotateX(Math.PI / 2).translate(x, 0.33, z)));
  const lamps = [-0.6, 0.6].map(z => boxAt(2.18, 2.26, 0.6, 0.72, z - 0.2, z + 0.2));
  const paint = mergeGeometries([tint(body, '#ffffff'), tint(roof, '#ffffff')], false)!;
  const dark = mergeGeometries([tint(cabin, '#1d2733'), ...wheels.map(w => tint(w, '#15171b')), ...lamps.map(l => tint(l, '#f3f4f6'))], false)!;
  return { paint, dark };
}

// ---- placement ----

function placeContainers(L: SiteLayout, seed: number) {
  const r = rng(seed);
  const boxes: Box[] = [], pallets: Box[] = [], pads: Vec2[][] = [];
  const keep: Vec2[] = [];
  for (const e of L.points) {
    if (e.kind !== 'container' || !e.position) continue;
    const yaw = ((e.rotation ?? 0) * Math.PI) / 180;
    boxes.push({ x: e.position.x, y: 0, z: e.position.y, yaw, color: CONTAINER[hash(e.id) % CONTAINER.length] });
    keep.push(e.position);
  }
  const auto = !L.points.some(e => e.kind === 'container') && !L.yards.length;
  for (const { b, poly } of L.buildings) {
    if (!auto || (b.kind !== 'warehouse' && b.kind !== 'utility')) continue;
    // Try each outer side, a few metres out, for a row of two containers plus a stacked one.
    const sides = [0, 1, 2, 3].map(i => ({ a: poly[i], b: poly[(i + 1) % 4] }));
    let done = false;
    for (const s of sides) {
      if (done) break;
      const ux = s.b.x - s.a.x, uy = s.b.y - s.a.y, len = Math.hypot(ux, uy);
      const u = { x: ux / len, y: uy / len };
      // Outward normal: polygon is clockwise on screen (y down), so outward is (u.y, -u.x).
      const n = { x: u.y, y: -u.x };
      for (const out of [5.5, 7.5]) {
        if (done) break;
        for (let t = 4; t <= len - 14 && !done; t += 2) {
          const c0 = { x: s.a.x + u.x * (t + 3.1) + n.x * out, y: s.a.y + u.y * (t + 3.1) + n.y * out };
          const c1 = { x: c0.x + u.x * 7.2, y: c0.y + u.y * 7.2 };
          const probe = [c0, c1].flatMap(c => [-2.6, 0, 2.6].map(k => ({ x: c.x + u.x * k, y: c.y + u.y * k })));
          if (!probe.every(p => L.free(p, 1.5))) continue;
          const yaw = Math.atan2(-u.y, u.x);
          const pick = () => CONTAINER[Math.floor(r() * CONTAINER.length)];
          boxes.push({ x: c0.x, y: 0, z: c0.y, yaw, color: pick() }, { x: c1.x, y: 0, z: c1.y, yaw, color: pick() });
          boxes.push({ x: (c0.x + c1.x) / 2 + u.x * (r() - 0.5), y: 2.59, z: (c0.y + c1.y) / 2 + u.y * (r() - 0.5), yaw, color: pick() });
          // Pallet stacks between the containers and the wall.
          for (let k = 0; k < 6; k++) {
            const along = -2.5 + k * 1.5 + (k > 2 ? 3.4 : 0);
            const p = { x: c0.x + u.x * along - n.x * 2.9, y: c0.y + u.y * along - n.y * 2.9 };
            pallets.push({ x: p.x, y: 0, z: p.y, yaw: yaw + (r() - 0.5) * 0.12, color: '#ffffff', sy: 0.75 + r() * 0.7 });
          }
          const pad = [
            { x: c0.x - u.x * 4.6 - n.x * 4.4, y: c0.y - u.y * 4.6 - n.y * 4.4 },
            { x: c1.x + u.x * 4.6 - n.x * 4.4, y: c1.y + u.y * 4.6 - n.y * 4.4 },
            { x: c1.x + u.x * 4.6 + n.x * 2.2, y: c1.y + u.y * 4.6 + n.y * 2.2 },
            { x: c0.x - u.x * 4.6 + n.x * 2.2, y: c0.y - u.y * 4.6 + n.y * 2.2 },
          ];
          pads.push(pad);
          keep.push(c0, c1);
          done = true;
        }
      }
    }
  }
  return { boxes, pallets, pads, keep };
}

function plantTrees(L: SiteLayout, avoid: Vec2[], seed: number): Tree[] {
  // Every candidate spot draws from its own stream, so moving one building only changes the trees near it
  // instead of reshuffling the whole landscape while it is dragged.
  const stream = (...k: number[]) => rng(k.reduce((h, v) => Math.imul(h ^ (v >>> 0), 16777619) >>> 0, seed >>> 0));
  const out: Tree[] = [];
  const spacingOk = (p: Vec2, d: number) => out.every(t => Math.hypot(t.x - p.x, t.y - p.y) > d) && avoid.every(a => Math.hypot(a.x - p.x, a.y - p.y) > 6);
  const add = (r: () => number, p: Vec2, v: Tree['v'], s = 0.85 + r() * 0.45) => {
    const pal = v === 0 ? BROADLEAF : v === 1 ? CONIFER : COLUMN;
    out.push({ v, x: p.x, y: p.y, s, rot: r() * Math.PI * 2, color: pal[Math.floor(r() * pal.length)] });
  };
  for (const e of L.points) if (e.kind === 'tree' && e.position) add(stream(1, hash(e.id)), e.position, (hash(e.id) % 3) as Tree['v']);
  // Avenue trees along the compound roads.
  for (const road of L.roads) {
    for (const side of [-1, 1]) {
      const off = offsetPolyline(road.pts, side * (road.width / 2 + 3.6));
      walk(off, 11, 5).forEach((s, k) => {
        const r = stream(2, hash(road.id), side + 1, k);
        const p = { x: s.x + (r() - 0.5) * 0.8, y: s.y + (r() - 0.5) * 0.8 };
        if (L.free(p, 1.7) && spacingOk(p, 7)) add(r, p, r() < 0.8 ? 2 : 0, 0.9 + r() * 0.25);
      });
    }
  }
  // Loose groups on open lawn.
  for (let i = 0; i < 700 && out.length < 120; i++) {
    const r = stream(3, i);
    const p = { x: r() * L.W, y: r() * L.D };
    if (!L.free(p, 2.4) || !spacingOk(p, 5.2)) continue;
    add(r, p, r() < 0.22 ? 1 : 0);
    // A companion or two nearby makes clumps instead of an even sprinkle.
    for (let k = 0; k < 2; k++) {
      const q = { x: p.x + (r() - 0.5) * 9, y: p.y + (r() - 0.5) * 9 };
      if (L.free(q, 2.0) && spacingOk(q, 4.2)) add(r, q, r() < 0.3 ? 1 : 0, 0.7 + r() * 0.4);
    }
  }
  // Outside the fence: a tree line along the public road and woods fading into the haze.
  if (L.outerRoad) {
    const o = L.outerRoad;
    for (const side of [-1, 1]) {
      const off = offsetPolyline(o.pts, side * (o.width / 2 + 4.5));
      walk(off, 12, 3).forEach((s, k) => {
        const r = stream(4, side + 1, k);
        const p = { x: s.x + (r() - 0.5) * 2, y: s.y + (r() - 0.5) * 2 };
        if (Math.hypot(p.x - L.W / 2, p.y - L.D / 2) > 330) return;
        if (L.free(p, 1.6, false)) add(r, p, r() < 0.25 ? 1 : 0, 0.9 + r() * 0.4);
      });
    }
  }
  const cx = L.W / 2, cy = L.D / 2;
  for (let i = 0; i < 900; i++) {
    const r = stream(5, i);
    const a = r() * Math.PI * 2, d = 95 + Math.pow(r(), 0.7) * 230;
    const p = { x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d * 0.85 };
    if (!L.free(p, 2.5, false)) continue;
    // Woods come in clusters: keep points whose low-frequency noise is positive.
    const nse = Math.sin(p.x * 0.031 + 1.3) + Math.sin(p.y * 0.027 - 0.7) + Math.sin((p.x + p.y) * 0.019);
    if (nse < 0.4) continue;
    add(r, p, r() < 0.45 ? 1 : 0, 1 + r() * 0.6);
  }
  return out;
}

function fenceRuns(L: SiteLayout): { a: Vec2; b: Vec2 }[] {
  const { W, D, gate } = L;
  const corners = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: D }, { x: 0, y: D }];
  const runs: { a: Vec2; b: Vec2 }[] = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    if (gate?.onEdge) {
      const g0 = { x: gate.p.x - gate.along.x * (gate.width / 2 + 0.3), y: gate.p.y - gate.along.y * (gate.width / 2 + 0.3) };
      const g1 = { x: gate.p.x + gate.along.x * (gate.width / 2 + 0.3), y: gate.p.y + gate.along.y * (gate.width / 2 + 0.3) };
      const onEdge = (p: Vec2) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) < 1e-6 * Math.hypot(b.x - a.x, b.y - a.y) + 1e-3;
      if (onEdge(gate.p)) {
        const L2 = Math.hypot(b.x - a.x, b.y - a.y);
        const t = (p: Vec2) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L2;
        const [n0, n1] = t(g0) < t(g1) ? [g0, g1] : [g1, g0];
        runs.push({ a, b: n0 }, { a: n1, b });
        continue;
      }
    }
    runs.push({ a, b });
  }
  for (const f of L.fences) for (let i = 1; i < f.length; i++) runs.push({ a: f[i - 1], b: f[i] });
  // Sliding gate leaf parked beside the opening, just outside the fence line.
  if (gate?.onEdge) {
    const s0 = gate.width / 2 + 0.5, o = 0.3;
    runs.push({
      a: { x: gate.p.x + gate.along.x * s0 + gate.out.x * o, y: gate.p.y + gate.along.y * s0 + gate.out.y * o },
      b: { x: gate.p.x + gate.along.x * (s0 + gate.width) + gate.out.x * o, y: gate.p.y + gate.along.y * (s0 + gate.width) + gate.out.y * o },
    });
  }
  return runs;
}

const meshTex = () => canvasTex('site-chainlink', [32, 32], (ctx, w, h) => {
  ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.2;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(w, h); ctx.moveTo(w, 0); ctx.lineTo(0, h); ctx.stroke();
}, false);

const corrugTex = () => canvasTex('site-corrugated', [96, 8], (ctx, w, h) => {
  for (let x = 0; x < w; x += 4) { ctx.fillStyle = x % 8 ? '#d9dcdf' : '#ffffff'; ctx.fillRect(x, 0, 4, h); }
});

const stripeTex = () => canvasTex('site-barrier', [32, 4], (ctx, w, h) => {
  ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#e11d48'; ctx.fillRect(0, 0, w / 4, h); ctx.fillRect(w / 2, 0, w / 4, h);
});

function Inst({ geometry, material, items, color }: { geometry: THREE.BufferGeometry; material: THREE.Material; items: THREE.Matrix4[]; color?: string[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const c = new THREE.Color();
    items.forEach((x, i) => { m.setMatrixAt(i, x); if (color) m.setColorAt(i, c.set(color[i])); });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }, [items, color]);
  if (!items.length) return null;
  return <instancedMesh key={items.length} ref={ref} args={[geometry, material, items.length]} raycast={noRaycast} />;
}

export default function Props({ layout, dark }: { layout: SiteLayout; dark: boolean }) {
  const L = layout;
  const seed = hash(`${L.W}x${L.D}`);
  const animate = useStore(s => s.animateFlow);
  const invalidate = useThree(s => s.invalidate);

  const geos = useMemo(() => ({
    tree: treeGeos(),
    car: carGeos(),
    blob: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    post: new THREE.BoxGeometry(0.07, 2.0, 0.07).translate(0, 1.0, 0),
    rail: new THREE.BoxGeometry(1, 0.05, 0.05),
    container: new THREE.BoxGeometry(6.06, 2.59, 2.44).translate(0, 1.295, 0),
    pallet: mergeGeometries([tint(boxAt(-0.6, 0.6, 0, 0.14, -0.5, 0.5), '#9a7046'), tint(boxAt(-0.56, 0.56, 0.14, 1.1, -0.46, 0.46), '#d2b483')], false)!,
  }), []);

  const mats = useMemo(() => ({
    trunk: new THREE.MeshStandardMaterial({ color: '#6b5240', roughness: 0.9 }),
    canopy: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, flatShading: true }),
    carPaint: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.35, metalness: 0.35 }),
    carDark: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.4 }),
    blob: new THREE.MeshBasicMaterial({ color: '#0b1220', map: blobTex(), transparent: true, opacity: dark ? 0.35 : 0.24, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    post: new THREE.MeshStandardMaterial({ color: '#4b5560', roughness: 0.6, metalness: 0.4 }),
    mesh: new THREE.MeshBasicMaterial({ color: dark ? '#7c8794' : '#5a6672', alphaMap: meshTex(), transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }),
    container: new THREE.MeshStandardMaterial({ color: '#ffffff', map: corrugTex(), roughness: 0.6, metalness: 0.2 }),
    pallet: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }),
    pad: new THREE.MeshStandardMaterial({ color: dark ? '#5d6268' : '#c3c7cc', roughness: 0.95 }),
  }), [dark]);
  useEffect(() => () => { Object.values(mats).forEach(m => m.dispose()); }, [mats]);

  const yard = useMemo(() => placeContainers(L, seed + 1), [L, seed]);
  const trees = useMemo(() => plantTrees(L, yard.keep, seed + 2), [L, yard, seed]);

  const treeData = useMemo(() => {
    const M = () => new THREE.Matrix4();
    const trunk = trees.map(t => mat(M(), t.x, 0, t.y, t.rot, t.s, t.s, t.s));
    const canopy = [0, 1, 2].map(v => trees.filter(t => t.v === v));
    return {
      trunk,
      canopy: canopy.map(list => ({ m: list.map(t => mat(M(), t.x, 0, t.y, t.rot, t.s, t.s * (0.92 + (t.rot % 0.2)), t.s)), c: list.map(t => t.color) })),
    };
  }, [trees]);

  const cars = useMemo(() => {
    const r = rng(seed + 3);
    const m: THREE.Matrix4[] = [], c: string[] = [];
    for (const poly of L.parking) {
      for (const b of parkingBays(poly).bays) {
        if (r() > 0.74) continue;
        const flip = r() < 0.3 ? Math.PI : 0;
        m.push(mat(new THREE.Matrix4(), b.x + (r() - 0.5) * 0.25, 0.018, b.y + (r() - 0.5) * 0.25, b.yaw + flip + (r() - 0.5) * 0.05));
        c.push(CAR[Math.floor(r() * CAR.length)]);
      }
    }
    return { m, c };
  }, [L, seed]);

  const blobs = useMemo(() => {
    const out: THREE.Matrix4[] = [];
    for (const t of trees) out.push(mat(new THREE.Matrix4(), t.x + 1.0 * t.s, 0.05, t.y - 0.55 * t.s, 0.5, 5.4 * t.s, 1, 4.2 * t.s));
    for (const b of yard.boxes) if (b.y === 0) out.push(mat(new THREE.Matrix4(), b.x + 0.9, 0.05, b.z - 0.5, b.yaw, 8.4, 1, 4.6));
    cars.m.forEach(x => {
      const p = new THREE.Vector3().setFromMatrixPosition(x);
      const q = new THREE.Quaternion().setFromRotationMatrix(x);
      out.push(new THREE.Matrix4().compose(p.setY(0.05), q, new THREE.Vector3(5.6, 1, 2.8)));
    });
    return out;
  }, [trees, yard, cars]);

  const fence = useMemo(() => {
    const runs = fenceRuns(L);
    const posts: THREE.Matrix4[] = [], rails: THREE.Matrix4[] = [];
    const pos: number[] = [], uv: number[] = [];
    for (const { a, b } of runs) {
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 0.2) continue;
      const yaw = Math.atan2(-(b.y - a.y), b.x - a.x);
      const n = Math.max(1, Math.round(len / 3));
      for (let i = 0; i <= n; i++) posts.push(mat(new THREE.Matrix4(), a.x + ((b.x - a.x) * i) / n, 0, a.y + ((b.y - a.y) * i) / n, yaw));
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      for (const h of [1.96, 0.12]) rails.push(mat(new THREE.Matrix4(), mx, h, my, yaw, len, 1, 1));
      const u = len / 0.16, v = 1.85 / 0.16;
      pos.push(a.x, 0.1, a.y, b.x, 0.1, b.y, b.x, 1.95, b.y, a.x, 0.1, a.y, b.x, 1.95, b.y, a.x, 1.95, a.y);
      uv.push(0, 0, u, 0, u, v, 0, 0, u, v, 0, v);
    }
    const panel = new THREE.BufferGeometry();
    panel.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    panel.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return { posts, rails, panel };
  }, [L]);
  useEffect(() => () => fence.panel.dispose(), [fence]);

  const pads = useMemo(() => yard.pads.map(p => flatPoly(p, 0.012)), [yard]);
  useEffect(() => () => pads.forEach(p => p.dispose()), [pads]);

  // Gate: pillars, guard booth and a barrier arm that lifts while traffic runs.
  const arm = useRef<THREE.Group>(null);
  const armAngle = useRef(0);
  useFrame((_, dt) => {
    const g = arm.current;
    if (!g) return;
    const target = animate ? 1.35 : 0;
    const a = armAngle.current;
    if (Math.abs(target - a) < 1e-3) return;
    armAngle.current = a + (target - a) * Math.min(1, dt * 3);
    if (Math.abs(target - armAngle.current) < 2e-3) armAngle.current = target;
    g.rotation.z = -armAngle.current;
    invalidate();
  });

  const gate = L.gate;
  const gateParts = useMemo(() => {
    if (!gate) return null;
    const yaw = Math.atan2(-gate.along.y, gate.along.x);
    const hw = gate.width / 2;
    const booth = gate.onEdge ? { x: gate.p.x + gate.out.x * 5.5 + gate.along.x * (hw + 3.4), y: gate.p.y + gate.out.y * 5.5 + gate.along.y * (hw + 3.4) } : { x: gate.p.x + gate.along.x * (hw + 3), y: gate.p.y + gate.along.y * (hw + 3) };
    const pillarA = { x: gate.p.x - gate.along.x * (hw + 0.3), y: gate.p.y - gate.along.y * (hw + 0.3) };
    const pillarB = { x: gate.p.x + gate.along.x * (hw + 0.3), y: gate.p.y + gate.along.y * (hw + 0.3) };
    const post = { x: gate.p.x + gate.along.x * (hw - 0.4) + gate.out.x * 1.2, y: gate.p.y + gate.along.y * (hw - 0.4) + gate.out.y * 1.2 };
    const boothGeo = mergeGeometries([
      tint(boxAt(-1.8, 1.8, 0, 2.9, -1.5, 1.5), '#f3f4f6'),
      tint(boxAt(-1.83, 1.83, 1.05, 2.25, -1.53, 1.53), '#26323f'),
      tint(boxAt(-2.2, 2.2, 2.9, 3.15, -1.9, 1.9), '#2b3138'),
      tint(boxAt(-2.25, 2.25, 3.15, 3.22, -1.95, 1.95), '#0b5fff'),
      tint(boxAt(0.5, 1.4, 0, 2.1, 1.5, 1.54), '#56606b'),
    ], false)!;
    const pillarGeo = tint(boxAt(-0.28, 0.28, 0, 2.5, -0.28, 0.28), '#3b434c');
    const postGeo = mergeGeometries([tint(boxAt(-0.22, 0.22, 0, 1.15, -0.22, 0.22), '#f5b301'), tint(boxAt(-0.24, 0.24, 1.15, 1.22, -0.24, 0.24), '#2b3138')], false)!;
    const armGeo = new THREE.BoxGeometry(gate.width - 0.6, 0.11, 0.11).translate(-(gate.width - 0.6) / 2, 0, 0);
    return { yaw, booth, pillarA, pillarB, post, boothGeo, pillarGeo, postGeo, armGeo };
  }, [gate]);
  const gateMats = useMemo(() => ({
    v: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }),
    arm: (() => { const t = stripeTex().clone(); t.repeat.set(5, 1); t.needsUpdate = true; return new THREE.MeshStandardMaterial({ map: t, roughness: 0.5 }); })(),
  }), []);

  return (
    <group>
      <Inst geometry={geos.tree.trunk} material={mats.trunk} items={treeData.trunk} />
      {treeData.canopy.map((c, i) => <Inst key={i} geometry={geos.tree.canopy[i]} material={mats.canopy} items={c.m} color={c.c} />)}
      <Inst geometry={geos.car.paint} material={mats.carPaint} items={cars.m} color={cars.c} />
      <Inst geometry={geos.car.dark} material={mats.carDark} items={cars.m} />
      <Inst geometry={geos.blob} material={mats.blob} items={blobs} />
      <Inst geometry={geos.post} material={mats.post} items={fence.posts} />
      <Inst geometry={geos.rail} material={mats.post} items={fence.rails} />
      <mesh geometry={fence.panel} material={mats.mesh} raycast={noRaycast} />
      {pads.map((g, i) => <mesh key={i} geometry={g} material={mats.pad} raycast={noRaycast} />)}
      <Inst geometry={geos.container} material={mats.container} items={yard.boxes.map(b => mat(new THREE.Matrix4(), b.x, b.y, b.z, b.yaw))} color={yard.boxes.map(b => b.color)} />
      <Inst geometry={geos.pallet} material={mats.pallet} items={yard.pallets.map(b => mat(new THREE.Matrix4(), b.x, 0.012, b.z, b.yaw, 1, b.sy ?? 1, 1))} />
      {gate && gateParts && (
        <group>
          <mesh geometry={gateParts.boothGeo} material={gateMats.v} position={[gateParts.booth.x, 0, gateParts.booth.y]} rotation={[0, gateParts.yaw, 0]} />
          <mesh geometry={gateParts.pillarGeo} material={gateMats.v} position={[gateParts.pillarA.x, 0, gateParts.pillarA.y]} raycast={noRaycast} />
          <mesh geometry={gateParts.pillarGeo} material={gateMats.v} position={[gateParts.pillarB.x, 0, gateParts.pillarB.y]} raycast={noRaycast} />
          <group position={[gateParts.post.x, 0, gateParts.post.y]} rotation={[0, gateParts.yaw, 0]}>
            <mesh geometry={gateParts.postGeo} material={gateMats.v} raycast={noRaycast} />
            <group ref={arm} position={[0, 1.0, 0]}>
              <mesh geometry={gateParts.armGeo} material={gateMats.arm} raycast={noRaycast} />
            </group>
          </group>
        </group>
      )}
    </group>
  );
}
