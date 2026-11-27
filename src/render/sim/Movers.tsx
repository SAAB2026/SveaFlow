import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useStore } from '../../core/store';
import type { Mover, Vec2 } from '../../core/types';
import type { SimResult } from '../../sim/simStore';
import { CART_X, agvGeometry, blobTexture, cartGeometry, loadGeometry, personGeometry } from '../flow/assets';
import { useSimStore, yawOfHeading } from './bridge';

// Carriers inside the hall riding the simulated day's trips: operators with hand carts, and AGVs for every
// powered mover. A walk between stations takes seconds of a day that plays in minutes, so on screen every
// trip lasts at least MIN_REAL seconds and leaves a short fading trail. The simulation itself is unchanged.

const CAP = 96;
const MIN_REAL = 1.2;     // s of real time a trip stays on screen
const TRAIL = 2.6;        // m of path behind the carrier
const TRAIL_PTS = 10;
const TRAIL_W = 0.16;
const TRAIL_Y = 0.022;

interface Trip { t0: number; dur: number; path: Vec2[]; cum: number[]; total: number; flowId: string; mover: Mover }

const I = new THREE.Quaternion();
const flatQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const LOCAL = {
  loadAgv: new THREE.Matrix4().compose(new THREE.Vector3(0, 0.2, 0), I, new THREE.Vector3(0.46, 0.3, 0.38)),
  loadCart: new THREE.Matrix4().compose(new THREE.Vector3(CART_X + 0.02, 0.195, 0), I, new THREE.Vector3(0.42, 0.28, 0.36)),
  blobAgv: new THREE.Matrix4().compose(new THREE.Vector3(0, 0.045, 0), flatQ, new THREE.Vector3(1.05, 0.8, 1)),
  blobWalker: new THREE.Matrix4().compose(new THREE.Vector3(CART_X - 0.28, 0.045, 0), flatQ, new THREE.Vector3(1.7, 0.85, 1)),
};
const M = new THREE.Matrix4(), W = new THREE.Matrix4();
const P = new THREE.Vector3(), Q = new THREE.Quaternion(), ONE = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const col = new THREE.Color();
const pose = { x: 0, y: 0, dx: 1, dy: 0 };

function cumOf(path: Vec2[]): number[] {
  const c = [0];
  for (let i = 1; i < path.length; i++) c.push(c[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  return c;
}

/** Point and unit direction at distance d along a path. */
function at(tr: Trip, d: number) {
  const { path, cum } = tr;
  let lo = 1, hi = path.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < d) lo = mid + 1; else hi = mid; }
  const a = path[lo - 1], b = path[lo];
  const l = cum[lo] - cum[lo - 1];
  const u = l > 0 ? Math.max(0, Math.min(1, (d - cum[lo - 1]) / l)) : 0;
  pose.x = a.x + (b.x - a.x) * u; pose.y = a.y + (b.y - a.y) * u;
  pose.dx = l > 0 ? (b.x - a.x) / l : 1; pose.dy = l > 0 ? (b.y - a.y) / l : 0;
  return pose;
}

/** Every walked or driven leg of the day, sorted by start. */
function tripsOf(r: SimResult | null): { trips: Trip[]; maxDur: number } {
  if (!r) return { trips: [], maxDur: 0 };
  const f = r.factory;
  const legs = new Map(f.routes.map(rt => [rt.flowId, rt.legs.map(l => ({ path: l.path, cum: cumOf(l.path) }))]));
  const mover = new Map(f.jobs.map(j => [j.flowId, j.mover]));
  const trips: Trip[] = [];
  for (const s of f.segments) {
    if (s.kind !== 'travel' || s.leg === undefined) continue;
    const leg = legs.get(s.flowId)?.[s.leg];
    if (!leg || leg.path.length < 2) continue;
    trips.push({ t0: s.t0, dur: s.t1 - s.t0, path: leg.path, cum: leg.cum, total: leg.cum[leg.cum.length - 1], flowId: s.flowId, mover: mover.get(s.flowId) ?? 'person' });
  }
  trips.sort((a, b) => a.t0 - b.t0);
  return { trips, maxDur: trips.reduce((m, t) => Math.max(m, t.dur), 0) };
}

function trailGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const nv = CAP * TRAIL_PTS * 2;
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nv * 4), 4).setUsage(THREE.DynamicDrawUsage));
  const idx: number[] = [];
  for (let c = 0; c < CAP; c++) for (let k = 0; k < TRAIL_PTS - 1; k++) {
    const a = (c * TRAIL_PTS + k) * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  g.setIndex(idx);
  g.setDrawRange(0, 0);
  return g;
}

export default function Movers() {
  const flows = useStore(s => s.project.flows);
  const result = useSimStore(s => s.result);
  const colorOf = useMemo(() => new Map(flows.map(f => [f.id, f.color])), [flows]);
  const day = useMemo(() => tripsOf(result), [result]);
  const agv = useRef<THREE.InstancedMesh>(null);
  const person = useRef<THREE.InstancedMesh>(null);
  const cart = useRef<THREE.InstancedMesh>(null);
  const load = useRef<THREE.InstancedMesh>(null);
  const blob = useRef<THREE.InstancedMesh>(null);
  const last = useRef<{ t: number; d: unknown; c: unknown; s: number }>({ t: NaN, d: null, c: null, s: 0 });
  const mats = useMemo(() => ({
    body: new THREE.MeshLambertMaterial({ vertexColors: true }),
    load: new THREE.MeshLambertMaterial({ emissive: '#ffffff', emissiveIntensity: 0.08 }),
    blob: new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false }),
    trail: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
  }), []);
  const blobGeo = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const trailGeo = useMemo(() => trailGeometry(), []);

  useFrame(() => {
    const a = agv.current, p = person.current, k = cart.current, l = load.current, b = blob.current;
    if (!a || !p || !k || !l || !b) return;
    const { t, speed } = useSimStore.getState();
    const lt = last.current;
    if (lt.t === t && lt.d === day && lt.c === colorOf && lt.s === speed) return;
    lt.t = t; lt.d = day; lt.c = colorOf; lt.s = speed;

    const stretch = MIN_REAL * speed; // sim minutes a trip needs to stay up for MIN_REAL seconds
    const { trips } = day;
    const pos = trailGeo.getAttribute('position') as THREE.BufferAttribute;
    const cl = trailGeo.getAttribute('color') as THREE.BufferAttribute;
    let hi = trips.length - 1, lo = 0;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (trips[mid].t0 <= t) lo = mid; else hi = mid - 1; }
    const back = t - Math.max(day.maxDur, stretch);
    let na = 0, nw = 0, n = 0;
    for (let i = trips.length && trips[lo].t0 <= t ? lo : -1; i >= 0 && trips[i].t0 >= back && n < CAP; i--) {
      const tr = trips[i];
      const span = Math.max(tr.dur, stretch);
      if (t > tr.t0 + span) continue;
      const f = span > 0 ? (t - tr.t0) / span : 1;
      const d = f * tr.total;
      const h = at(tr, d);
      Q.setFromAxisAngle(UP, yawOfHeading(Math.atan2(h.dy, h.dx)));
      M.compose(P.set(h.x, 0, h.y), Q, ONE);
      if (tr.mover === 'person') {
        k.setMatrixAt(nw, M);
        p.setMatrixAt(nw++, M);
        l.setMatrixAt(n, W.multiplyMatrices(M, LOCAL.loadCart));
        b.setMatrixAt(n, W.multiplyMatrices(M, LOCAL.blobWalker));
      } else {
        a.setMatrixAt(na++, M);
        l.setMatrixAt(n, W.multiplyMatrices(M, LOCAL.loadAgv));
        b.setMatrixAt(n, W.multiplyMatrices(M, LOCAL.blobAgv));
      }
      col.set(colorOf.get(tr.flowId) ?? '#64748b');
      l.setColorAt(n, col);

      // Trail: TRAIL_PTS points from the tail to the carrier, fading in towards the carrier.
      const d0 = Math.max(0, d - TRAIL);
      for (let j = 0; j < TRAIL_PTS; j++) {
        const u = j / (TRAIL_PTS - 1);
        const q = at(tr, d0 + (d - d0) * u);
        const nx = -q.dy * TRAIL_W * (0.4 + 0.6 * u), ny = q.dx * TRAIL_W * (0.4 + 0.6 * u);
        const v = (n * TRAIL_PTS + j) * 2;
        pos.setXYZ(v, q.x + nx, TRAIL_Y, q.y + ny);
        pos.setXYZ(v + 1, q.x - nx, TRAIL_Y, q.y - ny);
        const alpha = d > d0 ? 0.7 * u * u : 0;
        cl.setXYZW(v, col.r, col.g, col.b, alpha);
        cl.setXYZW(v + 1, col.r, col.g, col.b, alpha);
      }
      n++;
    }
    a.count = na; p.count = nw; k.count = nw; l.count = n; b.count = n;
    for (const mesh of [a, p, k, l, b]) mesh.instanceMatrix.needsUpdate = true;
    if (l.instanceColor) l.instanceColor.needsUpdate = true;
    trailGeo.setDrawRange(0, n * (TRAIL_PTS - 1) * 6);
    pos.needsUpdate = true;
    cl.needsUpdate = true;
  });

  const none = () => null;
  return (
    <group name="sim-movers">
      <mesh geometry={trailGeo} material={mats.trail} frustumCulled={false} renderOrder={3} raycast={none} />
      <instancedMesh ref={agv} args={[agvGeometry(), mats.body, CAP]} frustumCulled={false} raycast={none} />
      <instancedMesh ref={person} args={[personGeometry(), mats.body, CAP]} frustumCulled={false} raycast={none} />
      <instancedMesh ref={cart} args={[cartGeometry(), mats.body, CAP]} frustumCulled={false} raycast={none} />
      <instancedMesh ref={load} args={[loadGeometry(), mats.load, CAP]} frustumCulled={false} raycast={none} />
      <instancedMesh ref={blob} args={[blobGeo, mats.blob, CAP]} frustumCulled={false} renderOrder={4} raycast={none} />
    </group>
  );
}
