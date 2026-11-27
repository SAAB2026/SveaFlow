import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Project, Vec2 } from '../../core/types';
import { useStore } from '../../core/store';
import { resolvedBuildings, toSite } from '../../core/site';
import { BUILDERS, buildModel } from '../models/shapes';
import { roleMaterial } from '../models/materials';
import { blobTex, boxAt, canvasTex, noRaycast, rng, tint } from '../site/util';
import {
  JET, LOOP, buildField, dirOfBearing, planSortie, sortiePose, type Field, type LightKind, type Quads, type Sortie, type SortieStart,
} from './airfieldGeom';

// Airfield in the site view: paved surfaces, paint, edge lights after dark, a windsock, parked jets and,
// while flows animate, one sortie on a loop (pushback, taxi, hold, line up, take-off roll, climb into the haze).
// Every surface and paint colour is one merged mesh, so the whole field costs a handful of draw calls.

// Heights sit a few centimetres above the compound ground; polygon offset keeps distant layers apart.
const Y = { concrete: 0.05, taxi: 0.06, runway: 0.07, rubber: 0.075, paint: 0.08 };
const NIGHT_KEY = 1.8;   // main sun intensity below which the lights come on
const JET_COLOR = '#7f8b97';
const SHAPES = ['fighter-painted', 'fighter', 'jet', 'aircraft'];
const LOOK = { ghost: false, xray: false, selected: false, hovered: false };

// ---- textures ----

function grain(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number, n: number, r0: number, r1: number, a: number, light: string, dark: string) {
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    const x = r() * w, y = r() * h, rad = r0 + r() * (r1 - r0);
    ctx.fillStyle = r() > 0.5 ? light : dark;
    ctx.globalAlpha = a * (0.4 + r() * 0.6);
    for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) { ctx.beginPath(); ctx.arc(x + ox, y + oy, rad, 0, Math.PI * 2); ctx.fill(); }
  }
  ctx.globalAlpha = 1;
}

/** 32 m of runway asphalt: fine aggregate, soft repair patches and a few sealed cracks. */
const asphaltTex = () => canvasTex('air-asphalt', [256, 256], (ctx, w, h) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  grain(ctx, w, h, 31, 2600, 0.4, 1.1, 0.22, '#ffffff', '#4a4f56');
  grain(ctx, w, h, 37, 26, 20, 60, 0.022, '#ffffff', '#2c3036');
  const r = rng(41);
  ctx.strokeStyle = 'rgba(25,28,33,0.16)'; ctx.lineWidth = 1;
  for (let i = 0; i < 3; i++) {
    let x = r() * w, y = r() * h;
    ctx.beginPath(); ctx.moveTo(x, y);
    for (let k = 0; k < 6; k++) { x += (r() - 0.5) * 40; y += (r() - 0.3) * 30; ctx.lineTo(x, y); }
    ctx.stroke();
  }
});
/** 20 m of apron concrete: 5 m slabs with joints and a slight tone per slab. */
const concreteTex = () => canvasTex('air-concrete', [256, 256], (ctx, w, h) => {
  const r = rng(53), cell = w / 4;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const g = Math.round(244 + r() * 11);
    ctx.fillStyle = `rgb(${g},${g},${g})`; ctx.fillRect(i * cell, j * cell, cell, cell);
  }
  grain(ctx, w, h, 59, 1200, 0.4, 1.2, 0.1, '#ffffff', '#80858b');
  ctx.strokeStyle = 'rgba(60,64,70,0.35)'; ctx.lineWidth = 1.4;
  for (let i = 0; i <= 4; i++) {
    ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(w, i * cell); ctx.stroke();
  }
});
/** Tyre rubber: streaks along the runway (v), densest on the centre, fading at both ends. Used as an alpha map. */
const rubberTex = () => canvasTex('air-rubber', [64, 256], (ctx, w, h) => {
  ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, w, h);
  const r = rng(61);
  for (let i = 0; i < 70; i++) {
    const x = r() * w, c = 1 - Math.abs(x / w - 0.5) * 1.7;
    const y0 = r() * h * 0.3, y1 = h - r() * h * 0.3;
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    const a = Math.max(0, c) * (0.25 + r() * 0.5);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.25, `rgba(255,255,255,${a})`);
    g.addColorStop(0.75, `rgba(255,255,255,${a})`); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(x, y0, 0.8 + r() * 2.2, y1 - y0);
  }
}, false);
/** Round dot for the light points. */
const dotTex = () => canvasTex('air-dot', [32, 32], (ctx, w) => {
  const g = ctx.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,0.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, w);
});

// ---- geometry ----

/** Flat merged surface from quads and polygons at height y; UVs in site metres / uvScale, or 0..1 per quad. */
function surface(quads: Quads, polys: Vec2[][], y: number, uvScale: number | 'unit'): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const vert = (x: number, z: number, u?: number, v?: number) => {
    pos.push(x, y, z);
    if (uvScale === 'unit') uv.push(u ?? 0, v ?? 0); else uv.push(x / uvScale, -z / uvScale);
    return pos.length / 3 - 1;
  };
  // Upward-facing triangles have a negative plan cross product (plan y points down).
  const tri = (a: number, b: number, c: number) => {
    const ax = pos[a * 3], az = pos[a * 3 + 2], bx = pos[b * 3], bz = pos[b * 3 + 2], cx = pos[c * 3], cz = pos[c * 3 + 2];
    const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (cr <= 0) idx.push(a, b, c); else idx.push(a, c, b);
  };
  const UV = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let o = 0; o < quads.length; o += 8) {
    const v = [0, 1, 2, 3].map(k => vert(quads[o + k * 2], quads[o + k * 2 + 1], UV[k][0], UV[k][1]));
    tri(v[0], v[1], v[2]); tri(v[0], v[2], v[3]);
  }
  for (const poly of polys) {
    const contour = poly.map(p => new THREE.Vector2(p.x, p.y));
    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    const base = poly.map(p => vert(p.x, p.y));
    for (const [a, b, c] of tris) tri(base[a], base[b], base[c]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const n = new Float32Array(pos.length);
  for (let i = 1; i < n.length; i += 3) n[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Simple low-poly jet (front +Z, base at 0), used until a dedicated aircraft builder is registered. */
function fallbackJet(): THREE.BufferGeometry {
  const body = '#8d99a6', dark = '#3a4048', glass = '#22344a';
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, c: string) => parts.push(tint(g, c));
  const flat = (pts: [number, number][], thick: number, y: number) => {
    // pts are (x, z) in plan; extruded upwards by thick.
    const s = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    g.translate(0, y, 0);
    return g;
  };
  const L = JET.d, hs = JET.w / 2;
  add(new THREE.CylinderGeometry(0.8, 0.7, L * 0.72, 10).rotateX(Math.PI / 2).translate(0, 1.9, -0.6), body);
  add(new THREE.ConeGeometry(0.8, L * 0.2, 10).rotateX(Math.PI / 2).translate(0, 1.9, L * 0.36), body);
  add(new THREE.CylinderGeometry(0.62, 0.55, 1.1, 10).rotateX(Math.PI / 2).translate(0, 1.9, -L / 2 + 0.55), dark);
  add(new THREE.SphereGeometry(1, 10, 6).scale(0.5, 0.42, 1.5).translate(0, 2.55, L * 0.2), glass);
  add(flat([[0, 2.6], [hs, -3.6], [hs, -4.4], [-hs, -4.4], [-hs, -3.6]], 0.16, 1.55), body);
  add(flat([[0, -5.2], [2.4, -7.4], [2.4, -7.9], [-2.4, -7.9], [-2.4, -7.4]], 0.12, 1.85), body);
  const fin = new THREE.Shape([new THREE.Vector2(L / 2 - 0.4, 2.2), new THREE.Vector2(L / 2 - 3.2, 2.2), new THREE.Vector2(L / 2 - 0.8, JET.h)].map(p => new THREE.Vector2(p.x, p.y)));
  add(new THREE.ExtrudeGeometry(fin, { depth: 0.16, bevelEnabled: false }).rotateY(Math.PI / 2).translate(-0.08, 0, 0), body);
  for (const [x, z] of [[0, L * 0.3], [-1.4, -1.2], [1.4, -1.2]]) {
    add(boxAt(x - 0.08, x + 0.08, 0.35, 1.5, z - 0.08, z + 0.08), dark);
    add(new THREE.CylinderGeometry(0.35, 0.35, 0.25, 8).rotateZ(Math.PI / 2).translate(x, 0.35, z), '#17191c');
  }
  const g = mergeGeometries(parts.map(p => (p.index ? p.toNonIndexed() : p)), false)!;
  g.computeVertexNormals();
  return g;
}

/** Aircraft tug: low yellow body, dark cab, front +Z. */
function tugGeo(): THREE.BufferGeometry {
  return mergeGeometries([
    tint(boxAt(-0.9, 0.9, 0.3, 1.0, -1.6, 1.6), '#f2b705'),
    tint(boxAt(-0.6, 0.6, 1.0, 1.8, -1.4, -0.3), '#262b31'),
    ...[-1, 1].flatMap(sx => [-1.1, 1.1].map(z => tint(new THREE.CylinderGeometry(0.32, 0.32, 0.3, 8).rotateZ(Math.PI / 2).translate(sx * 0.85, 0.32, z), '#17191c'))),
  ].map(p => (p.index ? p.toNonIndexed() : p)), false)!;
}

function windsockGeos() {
  const pole = mergeGeometries([
    tint(new THREE.CylinderGeometry(0.07, 0.1, 6.5, 8).translate(0, 3.25, 0), '#e8eaed'),
    tint(boxAt(-0.6, 0.6, 0, 0.25, -0.6, 0.6), '#9aa0a6'),
    tint(new THREE.TorusGeometry(0.45, 0.04, 6, 14).rotateY(Math.PI / 2).translate(0.25, 6.4, 0), '#2b3138'),
  ].map(p => (p.index ? p.toNonIndexed() : p)), false)!;
  const bands: THREE.BufferGeometry[] = [];
  const n = 5, L = 3.6, r0 = 0.45, r1 = 0.2;
  for (let i = 0; i < n; i++) {
    const a = r0 + ((r1 - r0) * i) / n, b = r0 + ((r1 - r0) * (i + 1)) / n;
    const g = new THREE.CylinderGeometry(b, a, L / n, 10, 1, true).rotateZ(-Math.PI / 2).translate(0.25 + (L / n) * (i + 0.5), 0, 0);
    bands.push(tint(g, i % 2 ? '#f8fafc' : '#ff6a13'));
  }
  return { pole, sock: mergeGeometries(bands, false)! };
}

function penGeo(field: Field): THREE.BufferGeometry | null {
  if (!field.pens.length) return null;
  const parts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  for (const p of field.pens) {
    m.makeRotationY((p.rot * Math.PI) / 180).setPosition(p.c.x, Y.concrete, p.c.y);
    for (const b of p.walls) {
      parts.push(tint(boxAt(b.x0, b.x1, b.y0, b.y1, b.z0, b.z1), '#c4c0b8').applyMatrix4(m));
      parts.push(tint(boxAt(b.x0 - 0.05, b.x1 + 0.05, b.y1, b.y1 + 0.18, b.z0 - 0.05, b.z1 + 0.05), '#8f8a82').applyMatrix4(m));
    }
    // Buttresses behind the back wall.
    const back = p.walls[0];
    for (let x = back.x0 + 1.5; x < back.x1 - 1; x += 3.5) parts.push(tint(boxAt(x - 0.3, x + 0.3, 0, back.y1 * 0.8, back.z0 - 1.6, back.z0), '#b3aea5').applyMatrix4(m));
  }
  return mergeGeometries(parts, false);
}

// ---- hangar start ----

/** The first hangar's widest gate, as a door point and outward direction in site coordinates. */
function hangarStart(project: Project): SortieStart | undefined {
  for (const b of resolvedBuildings(project)) {
    if (b.kind !== 'hangar') continue;
    const { width: w, depth: d, openings } = b.doc.hall;
    const gate = [...openings].filter(o => o.kind === 'gate').sort((p, q) => Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) - Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y))[0];
    if (!gate) continue;
    const mid = { x: (gate.a.x + gate.b.x) / 2, y: (gate.a.y + gate.b.y) / 2 };
    const tol = 0.5;
    const out = Math.abs(mid.y) < tol ? { x: 0, y: -1 } : Math.abs(mid.y - d) < tol ? { x: 0, y: 1 } : Math.abs(mid.x) < tol ? { x: -1, y: 0 } : Math.abs(mid.x - w) < tol ? { x: 1, y: 0 } : null;
    if (!out) continue;
    const p = toSite(b, mid), q = toSite(b, { x: mid.x + out.x, y: mid.y + out.y });
    return { p, heading: { x: q.x - p.x, y: q.y - p.y }, out: { x: q.x - p.x, y: q.y - p.y } };
  }
  return undefined;
}

// ---- pieces ----

/** Dispose GPU resources when they are replaced or the layer unmounts. Pass a fixed number of items. */
function useDispose(...items: ({ dispose(): void } | null | undefined)[]) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => items.forEach(i => i?.dispose()), items);
}

const LIGHT_COLOR: Record<LightKind, string> = { edge: '#fff4dc', threshold: '#38f27a', approach: '#ffe7b0', taxi: '#4f7dff' };

function Lights({ field }: { field: Field }) {
  const ref = useRef<THREE.Points>(null);
  const dpr = useThree(s => s.viewport.dpr);
  const geo = useMemo(() => {
    const pos = new Float32Array(field.lights.length * 3), col = new Float32Array(field.lights.length * 3);
    const c = new THREE.Color();
    field.lights.forEach((l, i) => {
      pos.set([l.p.x, 0.45, l.p.y], i * 3);
      c.set(LIGHT_COLOR[l.kind]);
      col.set([c.r, c.g, c.b], i * 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeBoundingSphere();
    return g;
  }, [field]);
  const mat = useMemo(() => new THREE.PointsMaterial({
    size: 4.5 * dpr, sizeAttenuation: false, vertexColors: true, map: dotTex(), transparent: true, depthWrite: false, toneMapped: false, alphaTest: 0.02,
  }), [dpr]);
  useDispose(geo, mat);
  // On when the brightest directional light (the sun) drops to dusk levels.
  useFrame(({ scene }) => {
    const p = ref.current;
    if (!p) return;
    let key = 0;
    scene.traverse(o => { if ((o as THREE.DirectionalLight).isDirectionalLight && o.visible) key = Math.max(key, (o as THREE.DirectionalLight).intensity); });
    p.visible = key < NIGHT_KEY;
  });
  if (!field.lights.length) return null;
  return <points ref={ref} geometry={geo} material={mat} raycast={noRaycast} visible={false} />;
}

function Windsock({ field, windFrom, northDeg, animate }: { field: Field; windFrom: number; northDeg: number; animate: boolean }) {
  const sock = useRef<THREE.Group>(null);
  const invalidate = useThree(s => s.invalidate);
  const geos = useMemo(windsockGeos, []);
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide, flatShading: true }), []);
  useDispose(geos.pole, geos.sock, mat);
  const rw = field.runways[0];
  const spot = useMemo(() => {
    if (!rw) return null;
    const r = { x: -rw.dir.y, y: rw.dir.x };
    const s = Math.min(300, rw.length * 0.15), l = -(rw.width / 2 + 70);
    return { x: rw.a.x + rw.dir.x * s + r.x * l, y: rw.a.y + rw.dir.y * s + r.y * l };
  }, [rw]);
  const down = dirOfBearing(windFrom + 180, northDeg);
  const yaw = Math.atan2(-down.y, down.x);
  useFrame(({ clock }) => {
    const g = sock.current;
    if (!g || !animate) return;
    const t = clock.elapsedTime;
    invalidate();
    g.rotation.y = yaw + Math.sin(t * 0.9) * 0.12 + Math.sin(t * 2.3) * 0.04;
    g.rotation.z = -0.18 + Math.sin(t * 1.7) * 0.05;
  });
  useEffect(() => { const g = sock.current; if (g && !animate) { g.rotation.set(0, yaw, -0.18); invalidate(); } }, [animate, yaw, invalidate]);
  if (!spot) return null;
  return (
    <group position={[spot.x, 0, spot.y]}>
      <mesh geometry={geos.pole} material={mat} raycast={noRaycast} />
      <group ref={sock} position={[0, 6.4, 0]} rotation={[0, yaw, -0.18]}>
        <mesh geometry={geos.sock} material={mat} raycast={noRaycast} />
      </group>
    </group>
  );
}

type Part = [THREE.BufferGeometry, THREE.Material];

/** Jet geometry per material: a registered aircraft builder when there is one, else the simple fallback. */
function useJetParts(): { parts: Part[]; owned: boolean } {
  return useMemo(() => {
    const shape = SHAPES.find(s => BUILDERS[s]);
    if (shape) {
      const built = buildModel(shape, '', JET.w, JET.d, JET.h);
      return { parts: built.map(([role, g]) => [g, roleMaterial(role, JET_COLOR, LOOK)] as Part), owned: false };
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3, flatShading: true });
    return { parts: [[fallbackJet(), mat]], owned: true };
  }, []);
}

function InstancedParts({ parts, mats: list }: { parts: Part[]; mats: THREE.Matrix4[] }) {
  return <>{parts.map(([g, m], i) => <Inst key={i} geometry={g} material={m} mats={list} />)}</>;
}

function Inst({ geometry, material, mats }: { geometry: THREE.BufferGeometry; material: THREE.Material; mats: THREE.Matrix4[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    mats.forEach((x, i) => m.setMatrixAt(i, x));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [mats]);
  if (!mats.length) return null;
  return <instancedMesh key={mats.length} ref={ref} args={[geometry, material, mats.length]} raycast={noRaycast} />;
}

function SortieJet({ sortie, parts, blob, animate, fromStand }: { sortie: Sortie; parts: Part[]; blob: THREE.Material; animate: boolean; fromStand: boolean }) {
  const jet = useRef<THREE.Group>(null);
  const tug = useRef<THREE.Group>(null);
  const shadow = useRef<THREE.Mesh>(null);
  const time = useRef(0);
  const invalidate = useThree(s => s.invalidate);
  // Own copies of the materials so the climb can fade out without touching the shared ones.
  const fade = useMemo(() => parts.map(([g, m]) => {
    const c = m.clone();
    const base = c.opacity;
    c.transparent = true;
    return { g, m: c, base };
  }), [parts]);
  const shade = useMemo(() => { const m = blob.clone() as THREE.MeshBasicMaterial; return { m, base: m.opacity }; }, [blob]);
  const blobMat = shade.m, blobBase = shade.base;
  const tugG = useMemo(tugGeo, []);
  const tugM = useMemo(() => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, flatShading: true }), []);
  const blobG = useMemo(() => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), []);
  useEffect(() => () => fade.forEach(f => f.m.dispose()), [fade]);
  useDispose(blobMat, tugG, tugM, blobG);

  const place = (t: number, showTug: boolean) => {
    const p = sortiePose(sortie, t);
    const g = jet.current, tg = tug.current, sh = shadow.current;
    if (!g || !tg || !sh) return;
    g.position.set(p.x, Y.runway + p.alt, p.y);
    g.rotation.set(-p.pitch, Math.atan2(p.hx, p.hy), 0, 'YXZ');
    g.visible = p.opacity > 0.01;
    for (const f of fade) f.m.opacity = f.base * p.opacity;
    sh.position.set(p.x, Y.paint + 0.01, p.y);
    sh.rotation.y = Math.atan2(p.hx, p.hy);
    blobMat.opacity = blobBase * Math.max(0, 1 - p.alt / 25);
    sh.visible = blobMat.opacity > 0.01;
    tg.visible = showTug && !!p.tug;
    if (p.tug) { tg.position.set(p.tug.x, Y.concrete, p.tug.y); tg.rotation.y = Math.atan2(p.tug.hx, p.tug.hy); }
  };

  useLayoutEffect(() => {
    time.current = 0;
    place(0, false);
    const g = jet.current;
    if (g && !animate && !fromStand) g.visible = false;
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortie, animate, fromStand]);

  useFrame((_, dt) => {
    if (!animate) return;
    time.current = (time.current + Math.min(dt, 0.1)) % LOOP;
    place(time.current, true);
    invalidate();
  });

  return (
    <group>
      <group ref={jet}>
        {fade.map((f, i) => <mesh key={i} geometry={f.g} material={f.m} raycast={noRaycast} />)}
      </group>
      <mesh ref={shadow} geometry={blobG} material={blobMat} scale={[JET.w * 1.05, 1, JET.d * 0.95]} raycast={noRaycast} />
      <group ref={tug} visible={false}>
        <mesh geometry={tugG} material={tugM} raycast={noRaycast} />
      </group>
    </group>
  );
}

// ---- layer ----

function Airfield({ field, sortie, dark, windFrom, northDeg }: { field: Field; sortie: Sortie | null; dark: boolean; windFrom: number; northDeg: number }) {
  const animate = useStore(s => s.animateFlow);

  const geos = useMemo(() => ({
    runway: surface(field.runwaySurf, [], Y.runway, 32),
    taxi: surface(field.taxiSurf, [], Y.taxi, 32),
    concrete: surface([], field.concrete, Y.concrete, 20),
    rubber: surface(field.rubber, [], Y.rubber, 'unit'),
    white: surface(field.white, [], Y.paint, 1),
    yellow: surface(field.yellow, [], Y.paint, 1),
    pen: penGeo(field),
    blob: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  }), [field]);
  useDispose(...Object.values(geos));

  const mats = useMemo(() => {
    const off = (k: number) => ({ polygonOffset: true, polygonOffsetFactor: -k, polygonOffsetUnits: -k });
    return {
      runway: new THREE.MeshStandardMaterial({ color: dark ? '#23272d' : '#4d535b', map: asphaltTex(), roughness: 0.95, ...off(2) }),
      taxi: new THREE.MeshStandardMaterial({ color: dark ? '#272b31' : '#555b63', map: asphaltTex(), roughness: 0.95, ...off(1.5) }),
      concrete: new THREE.MeshStandardMaterial({ color: dark ? '#5a5f65' : '#c2c5c8', map: concreteTex(), roughness: 0.95, ...off(1) }),
      rubber: new THREE.MeshBasicMaterial({ color: '#101215', alphaMap: rubberTex(), transparent: true, opacity: dark ? 0.35 : 0.5, depthWrite: false, ...off(3) }),
      white: new THREE.MeshBasicMaterial({ color: dark ? '#aeb5bd' : '#f4f6f8', ...off(4) }),
      yellow: new THREE.MeshBasicMaterial({ color: dark ? '#c08f06' : '#f2b705', ...off(4) }),
      pen: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }),
      blob: new THREE.MeshBasicMaterial({ color: '#0b1220', map: blobTex(), transparent: true, opacity: dark ? 0.35 : 0.26, depthWrite: false, ...off(5) }),
    };
  }, [dark]);
  useDispose(...Object.values(mats));

  const jet = useJetParts();
  useEffect(() => () => { if (jet.owned) jet.parts.forEach(([g, m]) => { g.dispose(); m.dispose(); }); }, [jet]);

  // A few parked jets, nose in at their stop bars; the sortie stand stays free for the jet that leaves from it.
  const parked = useMemo(() => {
    const r = rng(7);
    const out: THREE.Matrix4[] = [], shadows: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    field.aprons.forEach((ap, ai) => ap.stands.forEach((st, si) => {
      const skip = r() > 0.72;
      if (sortie && ai === sortie.apron && si === sortie.stand) return;
      if (skip || out.length >= 10) return;
      const yaw = Math.atan2(st.heading.x, st.heading.y) + (r() - 0.5) * 0.03;
      q.setFromAxisAngle(up, yaw);
      out.push(new THREE.Matrix4().compose(new THREE.Vector3(st.c.x, Y.concrete, st.c.y), q, new THREE.Vector3(1, 1, 1)));
      shadows.push(new THREE.Matrix4().compose(new THREE.Vector3(st.c.x, Y.paint + 0.01, st.c.y), q, new THREE.Vector3(JET.w * 1.05, 1, JET.d * 0.95)));
    }));
    return { out, shadows };
  }, [field, sortie]);

  return (
    <group>
      <mesh geometry={geos.concrete} material={mats.concrete} raycast={noRaycast} />
      <mesh geometry={geos.taxi} material={mats.taxi} raycast={noRaycast} />
      <mesh geometry={geos.runway} material={mats.runway} raycast={noRaycast} />
      {field.rubber.length > 0 && <mesh geometry={geos.rubber} material={mats.rubber} raycast={noRaycast} />}
      {field.white.length > 0 && <mesh geometry={geos.white} material={mats.white} raycast={noRaycast} />}
      {field.yellow.length > 0 && <mesh geometry={geos.yellow} material={mats.yellow} raycast={noRaycast} />}
      {geos.pen && <mesh geometry={geos.pen} material={mats.pen} raycast={noRaycast} />}
      <Lights field={field} />
      {field.runways.length > 0 && <Windsock field={field} windFrom={windFrom} northDeg={northDeg} animate={animate} />}
      <InstancedParts parts={jet.parts} mats={parked.out} />
      <Inst geometry={geos.blob} material={mats.blob} mats={parked.shadows} />
      {sortie && <SortieJet sortie={sortie} parts={jet.parts} blob={mats.blob} animate={animate} fromStand={sortie.apron >= 0} />}
    </group>
  );
}

/** Prevailing wind direction (degrees, from) out of the cached climate, else a westerly. */
function prevailingWind(rose?: number[][]): number {
  if (!rose?.length) return 250;
  let best = 0, bestV = -1;
  rose.forEach((cls, i) => { const v = cls.reduce((a, b) => a + b, 0); if (v > bestV) { bestV = v; best = i; } });
  return (best * 360) / rose.length;
}

export default function AirfieldLayer() {
  const project = useStore(s => s.project);
  const dark = useStore(s => s.theme === 'dark');
  const { site, buildings, hall, activeBuildingId } = project;
  const northDeg = site.location?.northDeg ?? 0;
  const field = useMemo(() => buildField(site.elements, northDeg), [site.elements, northDeg]);
  const sortie = useMemo(() => {
    if (!field) return null;
    const hasStand = field.aprons.some(a => a.stands.length);
    return planSortie(field, hasStand ? undefined : hangarStart(project));
    // Only the field and building placement matter for the route.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field, buildings, hall, activeBuildingId]);
  if (!field) return null;
  return <Airfield field={field} sortie={sortie} dark={dark} windFrom={prevailingWind(site.location?.climate?.windRose)} northDeg={northDeg} />;
}
