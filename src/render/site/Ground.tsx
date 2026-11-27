import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { Vec2 } from '../../core/types';
import { pointInPoly } from '../../core/geometry';
import { offsetPolyline, ribbonGeometry } from '../flow/path';
import { canvasTex, flatPoly, lineDist, mat, noRaycast, parkingBays, rng, walk, type Lane, type SiteLayout } from './util';

// Ground layers, bottom to top (metres): meadow -0.04, lawn 0, apron 0.008, yard 0.012, walkway 0.016,
// parking 0.018, road 0.02, markings 0.034, kerbs stand on top.

const Y = { meadow: -0.04, lawn: 0, apron: 0.008, yard: 0.012, walk: 0.016, park: 0.018, road: 0.02, mark: 0.034 };

function drawNoise(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number, n: number, rMin: number, rMax: number, a: number, light: string, dark: string) {
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    const x = r() * w, y = r() * h, rad = rMin + r() * (rMax - rMin);
    ctx.fillStyle = r() > 0.5 ? light : dark;
    ctx.globalAlpha = a * (0.4 + r() * 0.6);
    for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
      ctx.beginPath(); ctx.arc(x + ox, y + oy, rad, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/** 16 m of mown lawn: soft stripes every 4 m plus clover-like blotches. */
const lawnTex = () => canvasTex('site-lawn', [256, 256], (ctx, w, h) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 4; i++) { ctx.fillStyle = i % 2 ? 'rgba(0,0,0,0.045)' : 'rgba(255,255,255,0.05)'; ctx.fillRect(i * w / 4, 0, w / 4, h); }
  drawNoise(ctx, w, h, 7, 900, 1, 3.5, 0.08, '#ffffff', '#3f5f2a');
  drawNoise(ctx, w, h, 11, 40, 12, 30, 0.05, '#fffbe0', '#2f4a22');
});
const meadowTex = () => canvasTex('site-meadow', [256, 256], (ctx, w, h) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  drawNoise(ctx, w, h, 3, 50, 24, 60, 0.05, '#fff6d8', '#41562f');
  drawNoise(ctx, w, h, 5, 900, 1, 2.5, 0.035, '#ffffff', '#506b3a');
});
const asphaltTex = () => canvasTex('site-asphalt', [128, 128], (ctx, w, h) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  drawNoise(ctx, w, h, 9, 1600, 0.4, 1.1, 0.25, '#ffffff', '#5a5f66');
  drawNoise(ctx, w, h, 13, 14, 8, 20, 0.05, '#ffffff', '#30343a');
});
/** Paving along a walkway: u = 1 m along, v = full width; border bands at both edges. */
const pavingTex = () => canvasTex('site-paving', [64, 64], (ctx, w, h) => {
  ctx.fillStyle = '#f2ede4'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#d8cfbf'; ctx.fillRect(0, 0, w, 7); ctx.fillRect(0, h - 7, w, 7);
  ctx.strokeStyle = 'rgba(120,105,85,0.22)'; ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += 16) { ctx.beginPath(); ctx.moveTo(x + 0.5, 7); ctx.lineTo(x + 0.5, h - 7); ctx.stroke(); }
  for (let y = 7; y <= h - 7; y += 12.5) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke(); }
});
const concreteTex = () => canvasTex('site-concrete', [128, 128], (ctx, w, h) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  drawNoise(ctx, w, h, 21, 700, 0.5, 1.5, 0.12, '#ffffff', '#8b8f94');
  ctx.strokeStyle = 'rgba(70,75,82,0.28)'; ctx.lineWidth = 1.5;
  ctx.strokeRect(0.75, 0.75, w - 1.5, h - 1.5);
});

function useTex(make: () => THREE.CanvasTexture, rx: number, ry: number) {
  return useMemo(() => {
    const t = make().clone();
    t.repeat.set(rx, ry);
    t.needsUpdate = true;
    return t;
  }, [make, rx, ry]);
}

interface Marks { white: THREE.Matrix4[]; kerb: THREE.Matrix4[]; yellow: THREE.Matrix4[] }

function insideAny(p: Vec2, polys: Vec2[][], pad = 0) {
  return polys.some(poly => pointInPoly(p, poly) || (pad > 0 && lineDist(p, poly, true) < pad));
}

function buildMarks(L: SiteLayout): Marks {
  const white: THREE.Matrix4[] = [], kerb: THREE.Matrix4[] = [], yellow: THREE.Matrix4[] = [];
  const all: Lane[] = [...L.roads, ...(L.spur ? [L.spur] : []), ...(L.outerRoad ? [L.outerRoad] : [])];
  const bpolys = L.buildings.map(b => b.poly);
  const open = [...L.parking, ...L.aprons, ...L.yards];
  for (const r of all) {
    const others = all.filter(o => o !== r);
    const inOther = (p: Vec2, pad: number) => others.some(o => lineDist(p, o.pts, o.closed) < o.width / 2 + pad);
    const total = r.pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - r.pts[i - 1].x, p.y - r.pts[i - 1].y) : 0), 0);
    if (r.width >= 5.5) {
      for (const s of walk(r.pts, 6, 3)) {
        if (!r.closed && (s.s < 4 || s.s > total - 4)) continue;
        if (inOther(s, 0.6) || insideAny(s, bpolys)) continue;
        white.push(mat(new THREE.Matrix4(), s.x, Y.mark, s.y, Math.atan2(-s.dy, s.dx), 3, 1, 0.14));
      }
    }
    for (const side of [-1, 1]) {
      const edge = offsetPolyline(r.pts, side * (r.width / 2 - 0.35));
      for (const s of walk(edge, 1.5)) {
        if (inOther(s, 0.15) || insideAny(s, bpolys)) continue;
        white.push(mat(new THREE.Matrix4(), s.x, Y.mark, s.y, Math.atan2(-s.dy, s.dx), 1.52, 1, 0.12));
      }
      const k = offsetPolyline(r.pts, side * (r.width / 2 + 0.13));
      for (const s of walk(k, 1)) {
        if (inOther(s, 0.4) || insideAny(s, bpolys, 0.3) || insideAny(s, open, 0.5)) continue;
        if (r.id !== 'outer' && L.gate && Math.hypot(s.x - L.gate.p.x, s.y - L.gate.p.y) < L.gate.width / 2 + 1) continue;
        kerb.push(mat(new THREE.Matrix4(), s.x, 0.06, s.y, Math.atan2(-s.dy, s.dx), 1.02, 1, 1));
      }
    }
  }
  // Zebra crossings where a walkway crosses a road: bars along the road, repeating across it.
  for (const w of L.walks) {
    for (const s of walk(w.pts, 1, 0.5)) {
      if (!all.some(r => lineDist(s, r.pts, r.closed) < r.width / 2 - 0.3)) continue;
      white.push(mat(new THREE.Matrix4(), s.x, Y.mark, s.y, Math.atan2(-s.dy, s.dx) + Math.PI / 2, w.width + 0.8, 1, 0.5));
    }
  }
  // Parking bays.
  for (const poly of L.parking) {
    for (const l of parkingBays(poly).lines) white.push(mat(new THREE.Matrix4(), l.x, Y.mark, l.y, l.yaw, l.len, 1, 0.1));
  }
  // Yellow guide lines on gate aprons, and a stop bar at the gate.
  for (const a of L.aprons) {
    const [p0, p1, p2, p3] = a;
    const ux = p1.x - p0.x, uy = p1.y - p0.y, ul = Math.hypot(ux, uy) || 1;
    const vx = p3.x - p0.x, vy = p3.y - p0.y, vl = Math.hypot(vx, vy) || 1;
    for (const f of [0.18, 0.82]) {
      const c = { x: p0.x + ux * f + vx * 0.5, y: p0.y + uy * f + vy * 0.5 };
      yellow.push(mat(new THREE.Matrix4(), c.x, Y.mark, c.y, Math.atan2(-vy / vl, vx / vl), vl - 1.5, 1, 0.14));
    }
    void p2;
  }
  if (L.gate?.onEdge) {
    const g = L.gate;
    const c = { x: g.p.x + g.out.x * 2.5, y: g.p.y + g.out.y * 2.5 };
    white.push(mat(new THREE.Matrix4(), c.x, Y.mark, c.y, Math.atan2(-g.along.y, g.along.x), 3.2, 1, 0.4));
  }
  return { white, kerb, yellow };
}

function Instanced({ mats, geometry, material, y = 0 }: { mats: THREE.Matrix4[]; geometry: THREE.BufferGeometry; material: THREE.Material; y?: number }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    mats.forEach((x, i) => m.setMatrixAt(i, x));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [mats]);
  if (!mats.length) return null;
  return <instancedMesh key={mats.length} ref={ref} args={[geometry, material, mats.length]} position={[0, y, 0]} raycast={noRaycast} />;
}

export default function Ground({ layout, dark }: { layout: SiteLayout; dark: boolean }) {
  const { W, D } = layout;
  const lawnMap = useTex(lawnTex, W / 16, D / 16);
  const meadowMap = useTex(meadowTex, 24, 24);
  const asphaltRoad = useTex(asphaltTex, 1 / 6, 1);
  const asphaltLot = useTex(asphaltTex, 1 / 6, 1 / 6);
  const paving = useTex(pavingTex, 1, 1);
  const concrete = useTex(concreteTex, 1 / 4, 1 / 4);

  const mats = useMemo(() => ({
    meadow: new THREE.MeshStandardMaterial({ color: dark ? '#2b3a2a' : '#c2cfa9', map: meadowMap, roughness: 1, vertexColors: true, transparent: true }),
    lawn: new THREE.MeshStandardMaterial({ color: dark ? '#34502f' : '#9fc27f', map: lawnMap, roughness: 1 }),
    road: new THREE.MeshStandardMaterial({ color: dark ? '#2a2e35' : '#5d636c', map: asphaltRoad, roughness: 0.92 }),
    lot: new THREE.MeshStandardMaterial({ color: dark ? '#30353d' : '#6b717a', map: asphaltLot, roughness: 0.92 }),
    walk: new THREE.MeshStandardMaterial({ color: '#ffffff', map: paving, roughness: 0.9 }),
    apron: new THREE.MeshStandardMaterial({ color: dark ? '#6b7076' : '#c9ccd0', map: concrete, roughness: 0.95 }),
    yard: new THREE.MeshStandardMaterial({ color: dark ? '#5d6268' : '#bfc3c8', map: concrete, roughness: 0.95 }),
    bed: new THREE.MeshStandardMaterial({ color: dark ? '#2f4a2a' : '#86b066', map: lawnMap, roughness: 1 }),
    white: new THREE.MeshBasicMaterial({ color: dark ? '#b8bec6' : '#f8fafc', polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    yellow: new THREE.MeshBasicMaterial({ color: '#f5b301', polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    kerb: new THREE.MeshStandardMaterial({ color: dark ? '#7b8088' : '#dcdfe3', roughness: 0.8 }),
  }), [dark, meadowMap, lawnMap, asphaltRoad, asphaltLot, paving, concrete]);

  const geos = useMemo(() => {
    const roads = [...layout.roads, ...(layout.spur ? [layout.spur] : []), ...(layout.outerRoad ? [layout.outerRoad] : [])];
    const byWidth = new Map<number, Vec2[][]>();
    roads.forEach(r => byWidth.set(r.width, [...(byWidth.get(r.width) ?? []), r.pts]));
    const road = [...byWidth].map(([w, ps]) => ribbonGeometry(ps, w, Y.road, 0));
    const walkByW = new Map<number, Vec2[][]>();
    layout.walks.forEach(r => walkByW.set(r.width, [...(walkByW.get(r.width) ?? []), r.pts]));
    const walks = [...walkByW].map(([w, ps]) => ribbonGeometry(ps, w, Y.walk, 0));
    const lot = layout.parking.map(p => flatPoly(p, Y.park));
    const apron = layout.aprons.map(p => flatPoly(p, Y.apron));
    const yard = layout.yards.map(p => flatPoly(p, Y.yard));
    const bed = layout.lawns.map(p => flatPoly(p, 0.004));
    const mark = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const kerb = new THREE.BoxGeometry(1, 0.12, 0.24);
    // Surrounding land fades out with distance so it melts into the scene's horizon haze.
    const meadow = new THREE.RingGeometry(0, 560, 64, 10).rotateX(-Math.PI / 2);
    const mp = meadow.getAttribute('position');
    const rgba = new Float32Array(mp.count * 4);
    for (let i = 0; i < mp.count; i++) {
      const d = Math.hypot(mp.getX(i), mp.getZ(i));
      const t = Math.min(1, Math.max(0, (d - 230) / 300));
      rgba.set([1, 1, 1, 1 - t * t * (3 - 2 * t)], i * 4);
    }
    meadow.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
    const lawn = new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2);
    return { road, walks, lot, apron, yard, bed, mark, kerb, meadow, lawn };
  }, [layout, W, D]);
  useEffect(() => () => { Object.values(geos).flat().forEach(g => g.dispose()); }, [geos]);
  useEffect(() => () => { Object.values(mats).forEach(m => m.dispose()); }, [mats]);

  const marks = useMemo(() => buildMarks(layout), [layout]);

  return (
    <group>
      <mesh geometry={geos.meadow} material={mats.meadow} position={[W / 2, Y.meadow, D / 2]} renderOrder={-2} userData={{ siteGround: true }} />
      <mesh geometry={geos.lawn} material={mats.lawn} position={[W / 2, Y.lawn, D / 2]} userData={{ siteGround: true }} />
      {geos.bed.map((g, i) => <mesh key={`b${i}`} geometry={g} material={mats.bed} raycast={noRaycast} />)}
      {geos.apron.map((g, i) => <mesh key={`a${i}`} geometry={g} material={mats.apron} raycast={noRaycast} />)}
      {geos.yard.map((g, i) => <mesh key={`y${i}`} geometry={g} material={mats.yard} raycast={noRaycast} />)}
      {geos.walks.map((g, i) => <mesh key={`w${i}`} geometry={g} material={mats.walk} raycast={noRaycast} />)}
      {geos.lot.map((g, i) => <mesh key={`p${i}`} geometry={g} material={mats.lot} raycast={noRaycast} />)}
      {geos.road.map((g, i) => <mesh key={`r${i}`} geometry={g} material={mats.road} raycast={noRaycast} />)}
      <Instanced mats={marks.white} geometry={geos.mark} material={mats.white} />
      <Instanced mats={marks.yellow} geometry={geos.mark} material={mats.yellow} />
      <Instanced mats={marks.kerb} geometry={geos.kerb} material={mats.kerb} />
    </group>
  );
}
