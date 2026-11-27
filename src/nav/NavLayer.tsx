import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { ZoneKind } from '../core/types';
import { useStore } from '../core/store';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { bounds, pointInPoly, polygonArea } from '../core/geometry';
import { useWorld } from '../render/scene/world';
import { useNav } from './navStore';
import { usePortal } from './usePortal';
import { isRoomScale } from './scale';

const ROOM_KINDS = new Set<ZoneKind>(['room', 'work', 'loading', 'storage']);
const ROOM_SETTLE_MS = 300;

/** In building views, the room under the camera's orbit target (or the walker) becomes the current room. */
function useAutoRoom() {
  const view = useStore(s => s.view);
  const activeId = useStore(s => s.project.activeBuildingId);
  const get = useThree(s => s.get);

  useEffect(() => {
    const nav = useNav.getState;
    if (view !== 'plan' && view !== 'orbit' && view !== 'walk') {
      if (nav().room || nav().inRoom) nav().set({ room: null, inRoom: false });
      return;
    }
    let pending: string | null | undefined;
    let since = 0;
    const tick = () => {
      if (useWorld.getState().world !== 'building') return; // still flying in
      const { camera, controls } = get();
      const c = controls as unknown as OrbitControlsImpl | null;
      const pt = view === 'walk' || !c?.target ? camera.position : c.target;
      let zone = null as null | { id: string; area: number; span: number };
      const { zones, hall } = useStore.getState().project;
      const hallArea = hall.width * hall.depth;
      for (const z of zones) {
        if (!ROOM_KINDS.has(z.kind) || z.polygon.length < 3 || !pointInPoly({ x: pt.x, y: pt.z }, z.polygon)) continue;
        const area = polygonArea(z.polygon);
        if (zone && zone.area <= area) continue;
        const bb = bounds(z.polygon);
        zone = { id: z.id, area, span: Math.max(bb.x1 - bb.x0, bb.y1 - bb.y0) };
      }
      const id = zone?.id ?? null, now = performance.now();
      if (id !== pending) { pending = id; since = now; }
      const n = nav();
      if (now - since < ROOM_SETTLE_MS) return;
      let inRoom = false;
      if (zone && zone.area < hallArea * 0.5) { // a zone spanning most of the hall is the building, not a room
        if (view === 'walk') inRoom = true;
        else if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
          const o = camera as THREE.OrthographicCamera;
          inRoom = isRoomScale((o.top - o.bottom) / o.zoom, zone.span);
        } else if (c) {
          const p = camera as THREE.PerspectiveCamera;
          inRoom = isRoomScale(2 * c.getDistance() * Math.tan(THREE.MathUtils.degToRad(p.fov) / 2), zone.span);
        }
      }
      if (n.room !== id || n.inRoom !== inRoom) n.set({ room: id, inRoom });
    };
    tick();
    const iv = window.setInterval(tick, 150);
    return () => window.clearInterval(iv);
  }, [view, activeId, get]);
}

const vert = /* glsl */ `
varying vec2 vP;
void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

// One quad: a faint track ring and the arc that fills with pressure, softly glowing.
const frag = /* glsl */ `
uniform vec3 uColor;
uniform float uP;
uniform float uA;
varying vec2 vP;
void main() {
  float r = length(vP);
  float a = fract(atan(vP.x, vP.y) / 6.2831853 + 1.0);
  float band = smoothstep(0.80, 0.85, r) * (1.0 - smoothstep(0.97, 1.02, r));
  float filled = 1.0 - smoothstep(uP - 0.004, uP + 0.004, a);
  float glow = exp(-pow((r - 0.91) * 7.0, 2.0)) * 0.5 * filled;
  float inside = (1.0 - smoothstep(0.7, 0.8, r)) * uP * uP * 0.14;
  float edge = 1.0 - smoothstep(0.98, 1.09, r);
  float alpha = (band * mix(0.2, 0.95, filled) + glow * edge + inside) * uA;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(uColor, min(alpha, 1.0));
}`;

/** The portal: a ring at the pointed spot that fills as zoom pressure builds, plus the building's footprint lit. */
function PortalRing() {
  const theme = useStore(s => s.theme);
  const invalidate = useThree(s => s.invalidate);
  const ring = useRef<THREE.Group>(null);
  const line = useRef<THREE.LineLoop>(null);
  const mat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: vert, fragmentShader: frag, transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uColor: { value: new THREE.Color('#0b5fff') }, uP: { value: 0 }, uA: { value: 0 } },
  }), []);
  const lineMat = useMemo(() => new THREE.LineBasicMaterial({ color: '#0b5fff', transparent: true, opacity: 0, depthTest: false, depthWrite: false }), []);
  const lineGeo = useMemo(() => new THREE.BufferGeometry(), []);
  const shown = useRef({ a: 0, p: 0, id: null as string | null, at: new THREE.Vector3(), snap: true });

  useEffect(() => {
    const c = theme === 'dark' ? '#4d8dff' : '#0b5fff';
    (mat.uniforms.uColor.value as THREE.Color).set(c);
    lineMat.color.set(c);
    invalidate();
  }, [theme, mat, lineMat, invalidate]);
  useEffect(() => () => { mat.dispose(); lineMat.dispose(); lineGeo.dispose(); }, [mat, lineMat, lineGeo]);

  useFrame(({ camera }, delta) => {
    const n = useNav.getState(), st = shown.current;
    const on = n.dir === 'in' && !!n.target && n.pressure > 0 && useWorld.getState().world === 'site';
    const k = 1 - Math.exp(-Math.min(delta, 0.1) * 16);
    if (on && n.target !== st.id) {
      st.id = n.target;
      const b = resolvedBuildings(useStore.getState().project).find(x => x.id === n.target);
      const pts = b ? buildingFootprint(b).map(v => new THREE.Vector3(v.x, 0.08, v.y)) : [];
      lineGeo.setFromPoints(pts);
      st.snap = true;
    }
    if (on && n.anchor) {
      if (st.snap || st.a < 0.05) st.at.set(...n.anchor);
      else st.at.lerp(tmp.set(...n.anchor), k);
      st.snap = false;
    }
    st.a += ((on ? 1 : 0) - st.a) * k;
    if (on) st.p += (n.pressure - st.p) * Math.min(1, k * 1.5);
    const visible = st.a > 0.003;
    if (ring.current) {
      ring.current.visible = visible;
      ring.current.position.copy(st.at);
      ring.current.scale.setScalar(THREE.MathUtils.clamp(camera.position.distanceTo(st.at) * 0.12, 0.8, 25));
      // Turn the ring so its fill starts at the far side and runs clockwise as seen on screen.
      ring.current.rotation.y = Math.atan2(camera.position.x - st.at.x, camera.position.z - st.at.z);
    }
    if (line.current) line.current.visible = visible;
    mat.uniforms.uP.value = st.p;
    mat.uniforms.uA.value = st.a;
    lineMat.opacity = 0.9 * st.a * Math.min(1, 0.25 + st.p);
    if (visible) invalidate();
    else if (!on) { st.id = null; st.p = 0; }
  });

  return (
    <>
      <group ref={ring} visible={false}>
        <mesh material={mat} rotation={[-Math.PI / 2, 0, 0]} renderOrder={1000} raycast={() => null} frustumCulled={false}>
          <planeGeometry args={[2.2, 2.2]} />
        </mesh>
      </group>
      <lineLoop ref={line} geometry={lineGeo} material={lineMat} renderOrder={999} visible={false} raycast={() => null} frustumCulled={false} />
    </>
  );
}
const tmp = new THREE.Vector3();

export default function NavLayer() {
  usePortal();
  useAutoRoom();
  const view = useStore(s => s.view);
  return view === 'site' ? <PortalRing /> : null;
}
