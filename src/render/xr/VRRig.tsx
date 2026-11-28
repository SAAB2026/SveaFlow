import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { TeleportTarget, XROrigin, XRSpace as XRSpaceGroup, useXR, useXRInputSourceState, useXRStore } from '@react-three/xr';
import { useStore } from '../../core/store';
import { footprint, pointInPoly } from '../../core/geometry';
import type { Hall, Item, Id } from '../../core/types';
import { distToItem, operatorPose } from '../WalkMode';
import { useWorld } from '../scene/world';
import { sceneRef } from '../sceneRef';

const SNAP = Math.PI / 4;   // 45° per thumbstick flick
const BODY = 0.25;          // keep this far from equipment when landing
const INSET = 0.2;          // keep landings off the wall line
const NEAR_MAX = 12;        // beyond this nothing counts as nearby
const BACKDROP = { light: '#f3f4f6', dark: '#10141c' };

/** Where the session starts: in front of the selected item, else just inside the emergency exit. Plan coords, walk-mode yaw. */
function startPose(hall: Hall, items: Item[], selection: Id[]) {
  const sel = items.find(i => i.id === selection[0]);
  if (sel) return operatorPose(sel);
  const exit = hall.openings.find(o => o.kind === 'emergency') ?? hall.openings[0];
  if (exit) {
    const mx = (exit.a.x + exit.b.x) / 2, my = (exit.a.y + exit.b.y) / 2;
    let nx = exit.a.y - exit.b.y, ny = exit.b.x - exit.a.x;
    const L = Math.hypot(nx, ny) || 1;
    nx /= L; ny /= L;
    if (nx * (hall.width / 2 - mx) + ny * (hall.depth / 2 - my) < 0) { nx = -nx; ny = -ny; }
    return { x: mx + nx * 1.5, y: my + ny * 1.5, yaw: Math.atan2(ny, nx) };
  }
  return { x: Math.min(1.5, hall.width / 2), y: hall.depth / 2, yaw: 0 };
}

function blocked(hall: Hall, items: Item[], x: number, y: number) {
  if (x < INSET || y < INSET || x > hall.width - INSET || y > hall.depth - INSET) return true;
  const p = { x, y };
  return items.some(it => it.elevation < 1.75 && pointInPoly(p, footprint(it, BODY)));
}

/** A small card that names the nearest piece of equipment, drawn into a canvas so it needs no font download. */
function useLabelCard() {
  return useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 144;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    let shown = '';
    const draw = (name: string, sub: string) => {
      const key = `${name}|${sub}`;
      if (key === shown) return;
      shown = key;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, 512, 144);
      ctx.fillStyle = 'rgba(255,255,255,0.94)';
      ctx.beginPath();
      ctx.roundRect(4, 4, 504, 136, 36);
      ctx.fill();
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 46px Inter, system-ui, sans-serif';
      let label = name;
      while (label.length > 1 && ctx.measureText(label).width > 440) label = label.slice(0, -1);
      ctx.fillText(label === name ? name : `${label.trimEnd()}…`, 36, 70);
      ctx.fillStyle = '#64748b';
      ctx.font = '500 32px Inter, system-ui, sans-serif';
      ctx.fillText(sub, 36, 112);
      tex.needsUpdate = true;
    };
    return { tex, draw };
  }, []);
}

function VRSession() {
  const gl = useThree(s => s.gl);
  const scene = useThree(s => s.scene);
  const setThree = useThree(s => s.set);
  const invalidate = useThree(s => s.invalidate);
  const xr = useXRStore();
  const hall = useStore(s => s.project.hall);
  const world = useWorld(s => s.world);
  const origin = useRef<THREE.Group>(null);
  const anchor = useRef<THREE.Object3D>(null);
  const card = useRef<THREE.Mesh>(null);
  const armed = useRef(true);
  const tick = useRef(0);
  const { tex, draw } = useLabelCard();
  const tmp = useMemo(() => ({ head: new THREE.Vector3(), at: new THREE.Vector3() }), []);

  // The label rides on the left controller (or wrist), falling back to the right one.
  const leftPad = useXRInputSourceState('controller', 'left');
  const rightPad = useXRInputSourceState('controller', 'right');
  const leftHand = useXRInputSourceState('hand', 'left');
  const rightHand = useXRInputSourceState('hand', 'right');
  const pad = leftPad ?? rightPad;
  const hand = leftHand ?? rightHand;
  const space: XRSpace | undefined = pad?.inputSource.gripSpace ?? hand?.inputSource.hand.get('wrist');

  // Stand on the hall floor at 1:1 scale, facing the way walk mode would.
  useLayoutEffect(() => {
    const o = origin.current;
    if (!o) return;
    const s = useStore.getState();
    const p = startPose(s.project.hall, s.project.items, s.selection);
    o.position.set(p.x, 0, p.y);
    o.rotation.set(0, -p.yaw - Math.PI / 2, 0);
  }, []);

  // The session shows the active building in 3D; leaving it puts back the view it started from.
  useEffect(() => {
    const s = useStore.getState();
    const prevView = s.view;
    s.set({ view: 'orbit', placing: null, hover: null });
    // Only the teleport arc reaches the scene, so a controller ray never starts an edit.
    const prevType = scene.pointerEventsType;
    scene.pointerEventsType = { allow: 'teleport' };
    // A flat backdrop: a screen-space gradient would follow the head around.
    const prevBg = scene.background;
    const bg = new THREE.Color(BACKDROP[s.theme]);
    scene.background = bg;
    return () => {
      scene.pointerEventsType = prevType;
      if (scene.background === bg) scene.background = prevBg;
      if (sceneRef.camera) setThree({ camera: sceneRef.camera as THREE.PerspectiveCamera });
      const st = useStore.getState();
      if (st.view === 'orbit' && prevView !== 'orbit') st.set({ view: prevView });
      invalidate();
    };
  }, [scene, setThree, invalidate]);

  useEffect(() => () => tex.dispose(), [tex]);

  const turn = (a: number) => {
    const o = origin.current;
    if (!o) return;
    gl.xr.getCamera().getWorldPosition(tmp.head);
    const dx = o.position.x - tmp.head.x, dz = o.position.z - tmp.head.z;
    const c = Math.cos(a), s = Math.sin(a);
    o.position.x = tmp.head.x + dx * c + dz * s;
    o.position.z = tmp.head.z - dx * s + dz * c;
    o.rotation.y += a;
  };

  const onTeleport = (_: THREE.Vector3, e: ThreeEvent<MouseEvent>) => {
    const o = origin.current;
    if (!o) return;
    const { project } = useStore.getState();
    if (blocked(project.hall, project.items, e.point.x, e.point.z)) return;
    gl.xr.getCamera().getWorldPosition(tmp.head);
    o.position.x += e.point.x - tmp.head.x;
    o.position.z += e.point.z - tmp.head.z;
  };

  useFrame((state) => {
    // The headset owns the view: if the rig hands the stage another camera mid-session, take it back.
    const xrCam = gl.xr.getCamera();
    if (state.camera !== xrCam) state.set({ camera: xrCam });

    // Snap turn on either thumbstick, re-armed once the stick returns to centre.
    let x = 0;
    for (const src of xr.getState().inputSourceStates) {
      if (src.type !== 'controller') continue;
      const ax = src.gamepad['xr-standard-thumbstick']?.xAxis ?? 0;
      if (Math.abs(ax) > Math.abs(x)) x = ax;
    }
    if (Math.abs(x) < 0.35) armed.current = true;
    else if (armed.current && Math.abs(x) > 0.7) { armed.current = false; turn(-Math.sign(x) * SNAP); }

    // Nearest equipment, a few times a second.
    const c = card.current, o = origin.current, a = anchor.current;
    if (!c || !o) return;
    if (!a || !space) { c.visible = false; return; }
    xrCam.getWorldPosition(tmp.head);
    if (++tick.current % 6 === 0) {
      const p = { x: tmp.head.x, y: tmp.head.z };
      let best: Item | null = null, bestD = NEAR_MAX;
      for (const it of useStore.getState().project.items) {
        const d = distToItem(p, it);
        if (d < bestD) { bestD = d; best = it; }
      }
      c.userData.has = !!best;
      if (best) draw(best.name, `${best.label} · ${bestD < 0.05 ? 'here' : `${bestD.toFixed(1)} m`}`);
    }
    c.visible = !!c.userData.has;
    if (!c.visible) return;
    a.getWorldPosition(tmp.at);
    tmp.at.y += 0.09;
    c.position.copy(o.worldToLocal(tmp.at));
    c.lookAt(tmp.head);
  }, -500);

  const fw = Math.max(0.5, hall.width - 2 * INSET), fd = Math.max(0.5, hall.depth - 2 * INSET);
  return (
    <>
      <XROrigin ref={origin}>
        {space && <XRSpaceGroup ref={anchor} space={space} />}
        <mesh ref={card} visible={false} renderOrder={10}>
          <planeGeometry args={[0.2, 0.05625]} />
          <meshBasicMaterial map={tex} transparent toneMapped={false} depthWrite={false} />
        </mesh>
      </XROrigin>
      {/* The hall floor takes the teleport arc; it is never drawn. Children of the origin would move with the player, so it sits beside it. */}
      {world === 'building' && (
        <TeleportTarget onTeleport={onTeleport}>
          <mesh visible={false} position={[hall.width / 2, 0.005, hall.depth / 2]} rotation-x={-Math.PI / 2}>
            <planeGeometry args={[fw, fd]} />
            <meshBasicMaterial />
          </mesh>
        </TeleportTarget>
      )}
    </>
  );
}

/** Immersive walk-through of the active building. Renders nothing outside a VR session. */
export default function VRRig() {
  const live = useXR(s => s.session != null && s.mode === 'immersive-vr');
  return live ? <VRSession /> : null;
}
