import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStore } from '../../core/store';
import type { Item } from '../../core/types';
import { footprint, rad } from '../../core/geometry';
import { jigInfo, REACH, useJig, type JigInfo } from './jigModel';

// Jig focus in the hall: the rest of the scene fades behind a soft veil with a clear opening around the jig,
// a work ring on the floor shows its operations against takt, standing spots mark the crew, and the reach
// zone turns green when tools and parts are both at hand.

const OK = '#16a34a', AMBER = '#f59e0b', WARN = '#e11d48', CREW = '#14b8a6';
const VEIL = { light: '#eef0f3', dark: '#0b0e14' } as const;
const VEIL_ALPHA = 0.68;
const RING_W = 0.34;
const GAP = 0.025;
const ORDER = 60;

const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- veil

const veilVert = /* glsl */ `
varying vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const veilFrag = /* glsl */ `
uniform vec2 uCentre; uniform float uRadius; uniform float uAspect; uniform vec3 uColor; uniform float uAlpha;
varying vec2 vNdc;
void main() {
  vec2 d = vNdc - uCentre; d.x *= uAspect;
  float a = smoothstep(uRadius, uRadius * 1.55 + 0.04, length(d)) * uAlpha;
  gl_FragColor = vec4(uColor, a);
  #include <colorspace_fragment>
}`;

const C = new THREE.Vector3(), E = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3();

function Veil({ item, clearR }: { item: Item; clearR: number }) {
  const theme = useStore(s => s.theme);
  const invalidate = useThree(s => s.invalidate);
  const start = useRef(0);
  const mat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: veilVert, fragmentShader: veilFrag, transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uCentre: { value: new THREE.Vector2() }, uRadius: { value: 0.4 }, uAspect: { value: 1 }, uColor: { value: new THREE.Color() }, uAlpha: { value: 0 } },
  }), []);
  useEffect(() => () => mat.dispose(), [mat]);
  useEffect(() => { mat.uniforms.uColor.value.set(VEIL[theme]); invalidate(); }, [theme, mat, invalidate]);
  useEffect(() => { start.current = performance.now(); invalidate(); }, [item.id, invalidate]);

  useFrame(({ camera, size }) => {
    const h = item.elevation + item.size.h / 2;
    C.set(item.position.x, h, item.position.y);
    camera.updateMatrixWorld();
    R.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    U.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    const aspect = size.width / Math.max(1, size.height);
    E.copy(C).project(camera);
    const behind = E.z > 1;
    const cx = E.x, cy = E.y;
    let r = 0;
    for (const axis of [R, U]) {
      E.copy(C).addScaledVector(axis, clearR).project(camera);
      r = Math.max(r, Math.hypot((E.x - cx) * aspect, E.y - cy));
    }
    mat.uniforms.uCentre.value.set(cx, cy);
    mat.uniforms.uRadius.value = behind ? 0 : r;
    mat.uniforms.uAspect.value = aspect;
    const k = reduced() ? 1 : Math.min(1, (performance.now() - start.current) / 260);
    mat.uniforms.uAlpha.value = VEIL_ALPHA * (1 - (1 - k) * (1 - k));
    if (k < 1) invalidate();
  });

  return (
    <mesh frustumCulled={false} renderOrder={ORDER - 1} raycast={() => null} material={mat}>
      <planeGeometry args={[2, 2]} />
    </mesh>
  );
}

// ---------------------------------------------------------------- work ring

interface Arc { start: number; len: number; color: string; key: string; opacity: number }

/** Clockwise from north as seen from above. Full turn = takt, or the work when it runs over. */
function arcs(info: JigInfo): { list: Arc[]; taktAt: number | null } {
  const work = info.ops.map(o => o.minutes / info.crew);
  const total = work.reduce((a, b) => a + b, 0);
  const full = Math.max(info.takt, total) || 1;
  const list: Arc[] = [];
  let at = 0;
  info.ops.forEach((o, i) => {
    const len = (work[i] / full) * Math.PI * 2;
    list.push({ start: at, len, color: o.color, key: `${o.flowId}-${i}`, opacity: 0.92 });
    at += len;
  });
  if (at < Math.PI * 2 - 1e-3) list.push({ start: at, len: Math.PI * 2 - at, color: '#94a3b8', key: 'slack', opacity: 0.28 });
  const taktAt = info.takt > 0 && total > info.takt ? (info.takt / full) * Math.PI * 2 : null;
  return { list, taktAt };
}

function WorkRing({ item, info }: { item: Item; info: JigInfo }) {
  const { list } = useMemo(() => arcs(info), [info]);
  const r0 = info.ringR, r1 = info.ringR + RING_W;
  const many = list.length > 1;
  return (
    <group position={[item.position.x, 0.035, item.position.y]} rotation-x={-Math.PI / 2}>
      {list.map(a => {
        const g = many ? Math.min(GAP, a.len / 4) : 0;
        // Ring geometry runs counter-clockwise from +x; north is +y after laying it flat.
        const thetaStart = Math.PI / 2 - (a.start + a.len) + g;
        return (
          <mesh key={a.key} renderOrder={ORDER} raycast={() => null}>
            <ringGeometry args={[r0, r1, Math.max(8, Math.ceil(a.len * 24)), 1, thetaStart, Math.max(0.001, a.len - 2 * g)]} />
            <meshBasicMaterial color={a.color} transparent opacity={a.opacity} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
          </mesh>
        );
      })}
    </group>
  );
}

// The takt tick is a thin bar laid radially; planeGeometry is centred, so shift it out to the ring.
function TaktTick({ item, info }: { item: Item; info: JigInfo }) {
  const { taktAt } = useMemo(() => arcs(info), [info]);
  if (taktAt === null) return null;
  const mid = info.ringR + RING_W / 2;
  const x = item.position.x + Math.sin(taktAt) * mid, z = item.position.y - Math.cos(taktAt) * mid;
  return (
    <mesh position={[x, 0.04, z]} rotation={[-Math.PI / 2, 0, -taktAt]} renderOrder={ORDER + 1} raycast={() => null}>
      <planeGeometry args={[0.08, RING_W + 0.32]} />
      <meshBasicMaterial color={WARN} depthWrite={false} toneMapped={false} transparent />
    </mesh>
  );
}

// ---------------------------------------------------------------- reach zone

function reachShape(item: Item): THREE.Shape {
  const hw = item.size.w / 2, hd = item.size.d / 2, r = REACH;
  const s = new THREE.Shape();
  const corner = (cx: number, cy: number, a0: number) => {
    for (let k = 0; k <= 8; k++) {
      const a = a0 + (k / 8) * (Math.PI / 2);
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      if (k === 0 && cx === hw && cy === hd) s.moveTo(x, y); else s.lineTo(x, y);
    }
  };
  corner(hw, hd, 0); corner(-hw, hd, Math.PI / 2); corner(-hw, -hd, Math.PI); corner(hw, -hd, Math.PI * 1.5);
  s.closePath();
  const hole = new THREE.Path();
  const e = 0.02;
  hole.moveTo(-hw - e, -hd - e); hole.lineTo(-hw - e, hd + e); hole.lineTo(hw + e, hd + e); hole.lineTo(hw + e, -hd - e); hole.closePath();
  s.holes.push(hole);
  return s;
}

function ReachZone({ item, ok }: { item: Item; ok: boolean }) {
  const geo = useMemo(() => new THREE.ShapeGeometry(reachShape(item), 6), [item.size.w, item.size.d]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => geo.dispose(), [geo]);
  const c = ok ? OK : AMBER;
  return (
    <group position={[item.position.x, 0.025, item.position.y]} rotation-y={rad(item.rotation)}>
      <mesh geometry={geo} rotation-x={-Math.PI / 2} renderOrder={ORDER} raycast={() => null}>
        <meshBasicMaterial color={c} transparent opacity={0.16} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function Outline({ item, color, y = 0.045 }: { item: Item; color: string; y?: number }) {
  const geo = useMemo(() => {
    const pts = footprint(item, 0.06).map(p => new THREE.Vector3(p.x, y, p.y));
    return new THREE.BufferGeometry().setFromPoints([...pts, pts[0]]);
  }, [item, y]);
  useEffect(() => () => geo.dispose(), [geo]);
  const line = useMemo(() => {
    const l = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, toneMapped: false, transparent: true, depthWrite: false }));
    l.renderOrder = ORDER + 1;
    l.raycast = () => {};
    return l;
  }, [geo, color]);
  useEffect(() => () => (line.material as THREE.Material).dispose(), [line]);
  return <primitive object={line} />;
}

// ---------------------------------------------------------------- crew

function Crew({ info }: { info: JigInfo }) {
  return (
    <>
      {info.spots.map((s, i) => (
        <group key={s.personId ?? `ghost-${i}`} position={[s.pos.x, 0, s.pos.y]}>
          <mesh rotation-x={-Math.PI / 2} position-y={0.03} renderOrder={ORDER} raycast={() => null}>
            <circleGeometry args={[0.42, 28]} />
            <meshBasicMaterial color={CREW} transparent opacity={0.22} depthWrite={false} toneMapped={false} />
          </mesh>
          <mesh rotation-x={-Math.PI / 2} position-y={0.032} renderOrder={ORDER + 1} raycast={() => null}>
            <ringGeometry args={[0.4, 0.46, 32]} />
            <meshBasicMaterial color={CREW} transparent opacity={s.personId ? 0.95 : 0.6} depthWrite={false} toneMapped={false} />
          </mesh>
          {!s.personId && (
            <group>
              <mesh position-y={0.62} renderOrder={ORDER + 1} raycast={() => null}>
                <cylinderGeometry args={[0.13, 0.19, 1.15, 14]} />
                <meshBasicMaterial color={CREW} transparent opacity={0.32} depthWrite={false} toneMapped={false} />
              </mesh>
              <mesh position-y={1.42} renderOrder={ORDER + 1} raycast={() => null}>
                <sphereGeometry args={[0.14, 14, 10]} />
                <meshBasicMaterial color={CREW} transparent opacity={0.32} depthWrite={false} toneMapped={false} />
              </mesh>
            </group>
          )}
        </group>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- layer

export default function JigLayer() {
  const id = useJig(s => s.id);
  const project = useStore(s => s.project);
  const invalidate = useThree(s => s.invalidate);
  const item = id ? project.items.find(i => i.id === id) : undefined;
  const info = useMemo(() => (item ? jigInfo(project, item) : null), [project, item]);
  useEffect(() => { invalidate(); }, [info, invalidate]);
  if (!item || !info) return null;
  const supplies = [...info.tools, ...info.parts].map(s => project.items.find(i => i.id === s.id)).filter((i): i is Item => !!i);
  return (
    <group>
      <Veil item={item} clearR={info.clearR} />
      <ReachZone item={item} ok={info.tools.length > 0 && info.parts.length > 0} />
      {supplies.map(s => <Outline key={s.id} item={s} color={OK} />)}
      <WorkRing item={item} info={info} />
      <TaktTick item={item} info={info} />
      <Crew info={info} />
    </group>
  );
}
