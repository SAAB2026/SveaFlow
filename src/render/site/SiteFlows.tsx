import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Mover } from '../../core/types';
import { useStore } from '../../core/store';
import { dedupe, offsetPolyline, ribbonGeometry, roundCorners, sampleInto, track, type Pose, type Track } from '../flow/path';
import { routeSiteMemo, siteCrossingsMemo, type SiteRoute } from '../../analysis/siteRoute';
import { STATUS_COLOR } from '../../analysis/status';
import { StatusMark } from '../Overlays';
import { boxAt, hash, noRaycast, rng, tint, yawOf } from './util';

// Site-level flows: glowing ground ribbons with travelling chevrons, and instanced vehicles and people
// shuttling along them (out on the right-hand lane, back on the other) while the flow animation runs.


const BLOCKED = '#e11d48';
const TIME_SCALE = 4;
/** Real-world speeds in m/s, dwell at each end in seconds, lane offset, how many trips per day one carrier covers. */
const SPEC: Record<Mover, { v: number; dwell: number; lane: number; per: number; max: number; ribbon: number }> = {
  truck: { v: 4.2, dwell: 6, lane: 1.7, per: 6, max: 3, ribbon: 2.4 },
  forklift: { v: 2.8, dwell: 3, lane: 1.2, per: 7, max: 4, ribbon: 2.0 },
  agv: { v: 1.2, dwell: 2, lane: 0.9, per: 6, max: 4, ribbon: 1.7 },
  tugger: { v: 2.2, dwell: 3, lane: 1.2, per: 6, max: 3, ribbon: 2.0 },
  person: { v: 1.35, dwell: 0, lane: 0.6, per: 5, max: 14, ribbon: 1.3 },
  aircraft: { v: 2.5, dwell: 8, lane: 0, per: 4, max: 2, ribbon: 4.0 },
};

// ---- mover models (forward = +X, base at y = 0). paint = route colour, base = fixed vertex colours ----

function moverGeos() {
  const m = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs, false)!;
  const wheel = (x: number, z: number, r: number, w = 0.3) => tint(new THREE.CylinderGeometry(r, r, w, 10).rotateX(Math.PI / 2).translate(x, r, z), '#16181c');
  const truck = {
    paint: m([tint(boxAt(2.6, 4.9, 0.7, 3.1, -1.25, 1.25), '#ffffff'), tint(boxAt(2.6, 4.9, 3.1, 3.35, -1.1, 1.1), '#ffffff')]),
    base: m([
      tint(boxAt(-5.2, 2.4, 0.95, 4.1, -1.28, 1.28), '#f3f4f6'),
      tint(boxAt(-5.25, 2.45, 0.85, 0.95, -1.3, 1.3), '#4b5563'),
      tint(boxAt(-5.2, 4.9, 0.45, 0.85, -1.0, 1.0), '#2a2f36'),
      tint(boxAt(4.9, 4.95, 1.9, 2.9, -1.1, 1.1), '#1f2a37'),
      tint(boxAt(4.86, 4.96, 0.8, 1.05, -1.15, -0.75), '#fff7d6'),
      tint(boxAt(4.86, 4.96, 0.8, 1.05, 0.75, 1.15), '#fff7d6'),
      ...[-4.2, -2.9, 3.7].flatMap(x => [wheel(x, -1.05, 0.5), wheel(x, 1.05, 0.5)]),
    ]),
  };
  const forklift = {
    paint: m([tint(boxAt(-1.1, 0.7, 0.25, 1.15, -0.55, 0.55), '#ffffff'), tint(boxAt(-1.3, -0.8, 0.25, 1.35, -0.55, 0.55), '#ffffff')]),
    base: m([
      ...[[-0.95, -0.5], [-0.95, 0.5], [0.55, -0.5], [0.55, 0.5]].map(([x, z]) => tint(boxAt(x - 0.04, x + 0.04, 1.15, 2.15, z - 0.04, z + 0.04), '#2b3138')),
      tint(boxAt(-1.0, 0.6, 2.15, 2.22, -0.55, 0.55), '#2b3138'),
      tint(boxAt(0.75, 0.88, 0.1, 2.5, -0.45, 0.45), '#3a4048'),
      tint(boxAt(0.88, 2.0, 0.08, 0.14, -0.4, -0.28), '#9aa3ad'),
      tint(boxAt(0.88, 2.0, 0.08, 0.14, 0.28, 0.4), '#9aa3ad'),
      tint(boxAt(0.9, 2.0, 0.14, 0.28, -0.5, 0.5), '#a47a4b'),
      tint(boxAt(0.95, 1.95, 0.28, 1.1, -0.46, 0.46), '#d2b483'),
      tint(boxAt(-0.6, -0.1, 1.15, 1.5, -0.3, 0.3), '#1f2328'),
      wheel(0.45, -0.5, 0.25, 0.22), wheel(0.45, 0.5, 0.25, 0.22), wheel(-0.95, -0.5, 0.22, 0.2), wheel(-0.95, 0.5, 0.22, 0.2),
    ]),
  };
  const agv = {
    paint: m([tint(boxAt(-0.8, 0.8, 0.06, 0.34, -0.5, 0.5), '#ffffff')]),
    base: m([
      tint(boxAt(-0.82, 0.82, 0.18, 0.24, -0.52, 0.52), '#1f2937'),
      tint(boxAt(0.8, 0.84, 0.12, 0.2, -0.3, 0.3), '#7dd3fc'),
      tint(boxAt(-0.6, 0.6, 0.34, 1.05, -0.4, 0.4), '#c8a26e'),
      tint(boxAt(-0.62, 0.62, 0.34, 0.42, -0.42, 0.42), '#9a7046'),
    ]),
  };
  const tugger = {
    paint: m([tint(boxAt(-0.9, 0.9, 0.2, 0.95, -0.5, 0.5), '#ffffff'), tint(boxAt(-0.6, 0.1, 0.95, 1.6, -0.45, 0.45), '#ffffff')]),
    base: m([
      tint(boxAt(-0.62, 0.12, 1.6, 1.66, -0.47, 0.47), '#1f2328'),
      wheel(0.55, -0.45, 0.22, 0.18), wheel(0.55, 0.45, 0.22, 0.18), wheel(-0.55, -0.45, 0.22, 0.18), wheel(-0.55, 0.45, 0.22, 0.18),
    ]),
  };
  const cart = m([
    tint(boxAt(-0.9, 0.9, 0.3, 0.38, -0.5, 0.5), '#4b5563'),
    tint(boxAt(-0.8, -0.05, 0.38, 0.85, -0.42, 0.42), '#2f6fe4'),
    tint(boxAt(0.05, 0.8, 0.38, 0.85, -0.42, 0.42), '#22a565'),
    tint(boxAt(0.9, 1.25, 0.3, 0.34, -0.03, 0.03), '#4b5563'),
    wheel(0.6, -0.48, 0.15, 0.1), wheel(0.6, 0.48, 0.15, 0.1), wheel(-0.6, -0.48, 0.15, 0.1), wheel(-0.6, 0.48, 0.15, 0.1),
  ]);
  const person = {
    paint: m([tint(new THREE.CapsuleGeometry(0.21, 0.42, 3, 8).scale(0.85, 1, 1).translate(0, 1.18, 0), '#ffffff')]),
    base: m([
      tint(new THREE.CylinderGeometry(0.17, 0.13, 0.9, 8).scale(0.85, 1, 1).translate(0, 0.45, 0), '#2d3748'),
      tint(new THREE.SphereGeometry(0.12, 10, 8).translate(0, 1.62, 0), '#e2b08e'),
      tint(new THREE.SphereGeometry(0.135, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.66, 0), '#f8fafc'),
    ]),
  };
  // Light twin under tow: fuselage, low wing, tailplane and fin (painted), engine nacelles.
  const aircraft = {
    paint: m([
      tint(boxAt(-6.2, -4.6, 1.6, 4.4, -0.08, 0.08), '#ffffff'),
      tint(boxAt(-2.6, 3.2, 1.2, 1.32, -0.86, 0.86), '#ffffff'),
    ]),
    base: m([
      tint(new THREE.CylinderGeometry(0.85, 0.55, 11.5, 12).rotateZ(Math.PI / 2).translate(-0.4, 1.6, 0), '#f3f4f6'),
      tint(new THREE.SphereGeometry(0.85, 12, 8).scale(1.4, 1, 1).translate(5.3, 1.6, 0), '#f3f4f6'),
      tint(boxAt(4.6, 5.6, 1.85, 2.25, -0.6, 0.6), '#1f2a37'),
      tint(boxAt(-0.6, 1.6, 0.95, 1.12, -6.6, 6.6), '#d7dbe0'),
      tint(boxAt(-6.4, -5.0, 1.75, 1.85, -2.4, 2.4), '#d7dbe0'),
      ...[-2.4, 2.4].map(z => tint(new THREE.CylinderGeometry(0.42, 0.42, 2.0, 10).rotateZ(Math.PI / 2).translate(0.9, 1.0, z), '#9aa3ad')),
      wheel(4.4, 0, 0.3, 0.2), wheel(0.2, -1.6, 0.38, 0.25), wheel(0.2, 1.6, 0.38, 0.25),
    ]),
  };
  return { truck, forklift, agv, tugger, person, aircraft, cart };
}

// ---- ribbons ----

const ribbonVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ribbonFrag = /* glsl */ `
uniform vec3 uColor; uniform float uTime; uniform float uSpeed; uniform float uBlocked; uniform float uWidth;
varying vec2 vUv;
void main(){
  float e = abs(vUv.y - 0.5) * 2.0;
  float glow = pow(1.0 - e, 2.0);
  float body = smoothstep(1.0, 0.7, e);
  float spacing = max(2.4, uWidth * 2.4);
  float p = fract((vUv.x - uTime * uSpeed) / spacing - e * uWidth * 0.32 / spacing);
  float chev = smoothstep(0.0, 0.05, p) * smoothstep(0.24, 0.18, p) * step(e, 0.78);
  float stripe = step(0.5, fract((vUv.x + vUv.y * uWidth) / 1.1));
  vec3 col = mix(uColor, vec3(1.0), chev * 0.75 * (1.0 - uBlocked));
  float a = mix(glow * 0.55 + body * 0.3 + chev * 0.85, body * (0.3 + 0.45 * stripe), uBlocked);
  gl_FragColor = vec4(col, a);
}`;

interface Run { route: SiteRoute; track: Track; total: number; legA: number; legB: number; spec: (typeof SPEC)[Mover]; n: number; seed: number }

const pose: Pose = { x: 0, y: 0, dx: 1, dy: 0 };
const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const HIDE = new THREE.Matrix4().makeScale(0, 0, 0);

/** Arc length on the out-and-back loop at time t (seconds of scaled time), with dwell at both ends. */
function loopS(r: Run, t: number): number {
  const v = r.spec.v * TIME_SCALE, dw = r.spec.dwell;
  const tA = r.legA / v, tB = r.legB / v;
  const T = tA + tB + 2 * dw;
  let u = ((t % T) + T) % T;
  if (u < tA) return u * v;
  u -= tA;
  if (u < dw) return r.legA;
  u -= dw;
  if (u < tB) return r.legA + u * v;
  return r.total;
}

/**
 * Frame crossing `i` (where a vehicle route meets a walking route) with the routes shown.
 * Returns false when the site has no such crossing.
 */
export function focusCrossing(i = 0): boolean {
  const s = useStore.getState();
  const c = siteCrossingsMemo(routeSiteMemo(s.project))[i];
  if (!c) return false;
  const { x, y } = c.at;
  s.set({ showFlow: true, focus: { kind: 'pose', t: Date.now(), pose: { target: [x, 0, y], position: [x + 34, 62, y + 54] } } });
  return true;
}

const CROSS_RING = new THREE.RingGeometry(2.3, 3.1, 40).rotateX(-Math.PI / 2);

/** Where a vehicle route crosses a walking route: a ring on the ground in its status colour and a status mark above it. */
function Crossings({ routes }: { routes: SiteRoute[] }) {
  const crossings = siteCrossingsMemo(routes);
  const dark = useStore(s => s.theme === 'dark');
  return (
    <group>
      {crossings.map((c, i) => (
        <group key={i} position={[c.at.x, 0, c.at.y]}>
          <mesh geometry={CROSS_RING} position-y={0.14} renderOrder={5} raycast={noRaycast}>
            <meshBasicMaterial color={STATUS_COLOR[c.severity]} transparent opacity={0.95} depthWrite={false} toneMapped={false}
              polygonOffset polygonOffsetFactor={-6} polygonOffsetUnits={-6} />
          </mesh>
          <StatusMark position={[0, 3.2, 0]} status={c.severity} dark={dark} />
        </group>
      ))}
    </group>
  );
}

export default function SiteFlows({ routes }: { routes: SiteRoute[] }) {
  const showFlow = useStore(s => s.showFlow);
  const animate = useStore(s => s.animateFlow);
  const invalidate = useThree(s => s.invalidate);
  const flows = useStore(s => s.project.site.flows);
  const visible = showFlow || animate;

  // Routes that share a road get spread across it a little.
  const ribbons = useMemo(() => routes.map((r, i) => {
    const spec = SPEC[r.mover] ?? SPEC.agv;
    const base = dedupe(r.path);
    const spread = (i - (routes.length - 1) / 2) * 0.35;
    const pts = roundCorners(offsetPolyline(base, spread), r.mover === 'person' ? 0.8 : 3, 8);
    const geo = ribbonGeometry([pts], spec.ribbon, 0.07 + i * 0.002, 0);
    const material = new THREE.ShaderMaterial({
      vertexShader: ribbonVert, fragmentShader: ribbonFrag, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      uniforms: {
        uColor: { value: new THREE.Color(r.blocked ? BLOCKED : r.color) }, uTime: { value: 0 },
        uSpeed: { value: Math.min(6, spec.v * 1.6) }, uBlocked: { value: r.blocked ? 1 : 0 }, uWidth: { value: spec.ribbon },
      },
    });
    return { geo, material, pts, route: r, start: pts[0], end: pts[pts.length - 1] };
  }), [routes]);
  useEffect(() => () => ribbons.forEach(r => { r.geo.dispose(); r.material.dispose(); }), [ribbons]);

  const runs = useMemo<Run[]>(() => ribbons.filter(r => !r.route.blocked && r.pts.length > 1).map(r => {
    const spec = SPEC[r.route.mover] ?? SPEC.agv;
    const out = offsetPolyline(r.pts, spec.lane);
    const back = offsetPolyline([...r.pts].reverse(), spec.lane);
    const loop = roundCorners([...out, ...back, out[0]], 1.2, 5);
    const t = track(loop);
    const legA = track(out).total, legB = track(back).total;
    const trips = flows.find(f => f.id === r.route.flowId)?.tripsPerDay ?? spec.per;
    const n = Math.max(1, Math.min(spec.max, Math.ceil(trips / spec.per)));
    return { route: r.route, track: t, total: t.total, legA, legB: Math.max(0, t.total - legA), spec, n, seed: hash(r.route.flowId) };
  }), [ribbons, flows]);

  const geos = useMemo(() => moverGeos(), []);
  const mats = useMemo(() => ({
    paint: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.45, metalness: 0.15 }),
    base: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1 }),
    pin: new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, depthWrite: false }),
  }), []);

  const kinds: Mover[] = ['truck', 'forklift', 'agv', 'tugger', 'person', 'aircraft'];
  const counts = useMemo(() => {
    const c: Record<string, number> = { truck: 0, forklift: 0, agv: 0, tugger: 0, person: 0, aircraft: 0, cart: 0 };
    for (const r of runs) { c[r.route.mover] += r.n; if (r.route.mover === 'tugger') c.cart += r.n * 3; }
    return c;
  }, [runs]);

  const paintRefs = useRef<Record<string, THREE.InstancedMesh | null>>({});
  const baseRefs = useRef<Record<string, THREE.InstancedMesh | null>>({});
  const cartRef = useRef<THREE.InstancedMesh | null>(null);
  const pinRef = useRef<THREE.InstancedMesh | null>(null);
  const clock = useRef(0);

  // Colour the painted parts once per route set.
  useLayoutEffect(() => {
    const idx: Record<string, number> = {};
    const c = new THREE.Color();
    for (const r of runs) {
      const mesh = paintRefs.current[r.route.mover];
      if (!mesh) continue;
      for (let k = 0; k < r.n; k++) {
        const i = idx[r.route.mover] = (idx[r.route.mover] ?? -1) + 1;
        const jitter = rng(r.seed + k)() * 0.12 - 0.06;
        c.set(r.route.mover === 'person' ? (k % 3 === 0 ? '#f59e0b' : r.route.color) : r.route.color).offsetHSL(0, 0, jitter);
        mesh.setColorAt(i, c);
      }
    }
    for (const k of kinds) { const m = paintRefs.current[k]; if (m?.instanceColor) m.instanceColor.needsUpdate = true; }
    // End pins.
    const pin = pinRef.current;
    if (pin) {
      ribbons.forEach((r, i) => {
        for (const [j, p] of [r.start, r.end].entries()) {
          M.compose(P.set(p.x, 0.08, p.y), Q.identity(), S.setScalar(r.route.mover === 'person' ? 0.8 : 1.3));
          pin.setMatrixAt(i * 2 + j, M);
          pin.setColorAt(i * 2 + j, c.set(r.route.blocked ? BLOCKED : r.route.color));
        }
      });
      pin.instanceMatrix.needsUpdate = true;
      if (pin.instanceColor) pin.instanceColor.needsUpdate = true;
    }
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs, ribbons, counts, visible, animate]);

  useEffect(() => { if (animate) invalidate(); }, [animate, invalidate]);

  useFrame((_, dt) => {
    if (!visible) return;
    if (animate) clock.current += Math.min(dt, 0.1);
    const t = clock.current;
    for (const r of ribbons) r.material.uniforms.uTime.value = t;
    if (!animate) return;
    const idx: Record<string, number> = {};
    let ic = 0;
    for (const r of runs) {
      const kind = r.route.mover;
      const paint = paintRefs.current[kind], base = baseRefs.current[kind];
      if (!paint || !base) continue;
      const v = r.spec.v * TIME_SCALE;
      const cycle = r.legA / v + r.legB / v + 2 * r.spec.dwell;
      for (let k = 0; k < r.n; k++) {
        const i = idx[kind] = (idx[kind] ?? -1) + 1;
        const rand = rng(r.seed + k * 7919);
        const lateral = (rand() - 0.5) * (kind === 'person' ? 0.7 : 0.35);
        const tk = t + (cycle * k) / r.n + rand() * 0.6;
        const s = loopS(r, tk);
        sampleInto(r.track, s, pose);
        const nx = -pose.dy, ny = pose.dx;
        let y = 0, sway = 0;
        if (kind === 'person') {
          const ph = tk * 9.5 + k;
          y = Math.abs(Math.sin(ph)) * 0.06;
          sway = Math.sin(ph) * 0.06;
        }
        M.compose(P.set(pose.x + nx * lateral, y, pose.y + ny * lateral), Q.setFromAxisAngle(UP, yawOf(pose.dx, pose.dy) + sway), S.set(1, 1, 1));
        paint.setMatrixAt(i, M);
        base.setMatrixAt(i, M);
        if (kind === 'tugger' && cartRef.current) {
          for (let c = 1; c <= 3; c++) {
            const sc = s - c * 2.35;
            if (sc < 0) { cartRef.current.setMatrixAt(ic++, HIDE); continue; }
            sampleInto(r.track, sc, pose);
            M.compose(P.set(pose.x - pose.dy * lateral, 0, pose.y + pose.dx * lateral), Q.setFromAxisAngle(UP, yawOf(pose.dx, pose.dy)), S.set(1, 1, 1));
            cartRef.current.setMatrixAt(ic++, M);
          }
        }
      }
    }
    for (const k of kinds) {
      const p = paintRefs.current[k], b = baseRefs.current[k];
      if (p) p.instanceMatrix.needsUpdate = true;
      if (b) b.instanceMatrix.needsUpdate = true;
    }
    if (cartRef.current) cartRef.current.instanceMatrix.needsUpdate = true;
    invalidate();
  });

  const pinGeo = useMemo(() => new THREE.RingGeometry(0.55, 0.9, 28).rotateX(-Math.PI / 2), []);

  if (!visible) return null;
  return (
    <group>
      {ribbons.map((r, i) => <mesh key={i} geometry={r.geo} material={r.material} raycast={noRaycast} renderOrder={3} />)}
      {showFlow && <Crossings routes={routes} />}
      {ribbons.length > 0 && (
        <instancedMesh key={`pin${ribbons.length}`} ref={pinRef} args={[pinGeo, mats.pin, ribbons.length * 2]} raycast={noRaycast} renderOrder={4} />
      )}
      {animate && kinds.map(k => counts[k] > 0 && (
        <group key={k}>
          <instancedMesh key={`p${counts[k]}`} ref={el => { paintRefs.current[k] = el; }} args={[geos[k].paint, mats.paint, counts[k]]} raycast={noRaycast} frustumCulled={false} />
          <instancedMesh key={`b${counts[k]}`} ref={el => { baseRefs.current[k] = el; }} args={[geos[k].base, mats.base, counts[k]]} raycast={noRaycast} frustumCulled={false} />
        </group>
      ))}
      {animate && counts.cart > 0 && (
        <instancedMesh key={`c${counts.cart}`} ref={cartRef} args={[geos.cart, mats.base, counts.cart]} raycast={noRaycast} frustumCulled={false} />
      )}
    </group>
  );
}
