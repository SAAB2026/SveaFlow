import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Billboard, Html, Line } from '@react-three/drei';
import * as THREE from 'three';
import type { Hall, Opening, Project, Vec2 } from '../../core/types';
import { useStore } from '../../core/store';
import {
  MIN_HALL, OPENING_SPEC, addOpening, openingAt, openingClash, openingOnWall, removeOpening, resizeOps, roomRect, roomZone,
  shiftFor, snapDimension, type Side,
} from '../../core/hallEdit';
import { useWorld } from '../scene/world';
import * as sfx from '../../ui/sfx';
import { hallNote, useHallEdit } from './store';

// In-canvas half of the building editor: wall handles, door and gate ghosts, room painting.
// Pointer input is read on the window in the capture phase, so the editor decides first whether a press is its own;
// anything it leaves alone still pans and orbits the camera. Item picking is paused while editing.

const ACCENT = '#0b5fff', WARN = '#e11d48';
const HY = 1;          // handles and ghosts sit just above the 0.9 m wall cut
const PICK_PX = 22;    // handle grab radius
const WALL_PX = 18;    // wall hover distance in the 3D view
const CLICK_PX = 5;    // a press that moves further is a pan, not a click
const HOLD_MS = 250;   // keep the camera still this long after a drag (the view may refit to the new size)
const SIDES: Side[] = ['n', 'e', 's', 'w'];

const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();
const tmp = new THREE.Vector3();
const flat = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const upright = new THREE.Plane();

type Drag =
  | { kind: 'resize'; side: Side; base: Project; cam: THREE.Camera; start: Vec2; delta: number; pointerId: number }
  | { kind: 'room'; a: Vec2; b: Vec2; pointerId: number }
  | { kind: 'press'; o: Opening; cx: number; cy: number; pointerId: number };

interface Hold { cam: THREE.Camera; pos: THREE.Vector3; quat: THREE.Quaternion; zoom: number; target: THREE.Vector3 | null; shift: Vec2; until: number }
interface Active { side: Side; value: number; atMin: boolean }

const handlePos = (h: Pick<Hall, 'width' | 'depth'>, s: Side): Vec2 =>
  s === 'n' ? { x: h.width / 2, y: 0 } : s === 's' ? { x: h.width / 2, y: h.depth } : s === 'e' ? { x: h.width, y: h.depth / 2 } : { x: 0, y: h.depth / 2 };
const inside = (h: Hall, p: Vec2) => p.x >= 0 && p.y >= 0 && p.x <= h.width && p.y <= h.depth;
const sameOpening = (a: Opening | null | undefined, b: Opening | null | undefined) =>
  a === b || (!!a && !!b && a.id === b.id && a.a.x === b.a.x && a.a.y === b.a.y && a.b.x === b.b.x && a.b.y === b.b.y);
const fmt = (m: number) => `${+m.toFixed(2)}`;
const segPx = (x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }) => {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / L2)) : 0;
  return Math.hypot(x - a.x - dx * t, y - a.y - dy * t);
};
// Drag tags sit on the inner side of their handle so they never run off the screen edge.
const INWARD: Record<Side, string> = { n: 'translateY(30px)', s: 'translateY(-30px)', e: 'translateX(calc(-50% - 26px))', w: 'translateX(calc(50% + 26px))' };
const tag = (color: string, transform = 'none'): CSSProperties => ({
  transform, padding: '3px 8px', borderRadius: 999, background: '#fff', color,
  font: '600 11px Inter, system-ui, sans-serif', whiteSpace: 'nowrap', boxShadow: '0 6px 24px rgba(15,23,42,.14)',
  fontVariantNumeric: 'tabular-nums', pointerEvents: 'none',
});

export default function HallEditLayer() {
  const on = useHallEdit(s => s.on);
  const view = useStore(s => s.view);
  const world = useWorld(s => s.world);
  if (!on || world !== 'building' || (view !== 'plan' && view !== 'orbit')) return null;
  return <Editor />;
}

function Editor() {
  const get = useThree(s => s.get);
  const invalidate = useThree(s => s.invalidate);
  const hall = useStore(s => s.project.hall);
  const tool = useHallEdit(s => s.tool);
  const [hot, setHot] = useState<Side | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [ghost, setGhost] = useState<{ o: Opening; bad: boolean } | null>(null);
  const [doomed, setDoomed] = useState<Opening | null>(null);
  const [room, setRoom] = useState<{ a: Vec2; b: Vec2 } | null>(null);
  const drag = useRef<Drag | null>(null);
  const hold = useRef<Hold | null>(null);
  const handles = useRef<Partial<Record<Side, THREE.Group | null>>>({});
  const disc = useMemo(() => new THREE.CircleGeometry(1, 40), []);
  useEffect(() => () => disc.dispose(), [disc]);

  // Item picking and hover pause while the shell is being edited; the camera keeps its own controls.
  useEffect(() => {
    const st = get();
    const prev = st.events.enabled ?? true;
    st.setEvents({ enabled: false });
    if (useStore.getState().hover) useStore.getState().set({ hover: null });
    return () => {
      get().setEvents({ enabled: prev });
      get().gl.domElement.style.cursor = 'auto';
    };
  }, [get]);

  useEffect(() => {
    setHot(null); setGhost(null); setDoomed(null);
    get().gl.domElement.style.cursor = 'auto';
    invalidate();
  }, [tool, get, invalidate]);

  useFrame(({ camera, controls, size }) => {
    const h = hold.current;
    if (h && performance.now() > h.until) hold.current = null;
    else if (h && camera === h.cam) {
      // The view refits itself whenever the hall size changes; hold it still so the wall follows the cursor.
      camera.position.set(h.pos.x + h.shift.x, h.pos.y, h.pos.z + h.shift.y);
      camera.quaternion.copy(h.quat);
      const z = camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
      if (z.zoom !== h.zoom) { z.zoom = h.zoom; z.updateProjectionMatrix(); }
      camera.updateMatrixWorld();
      const c = controls as unknown as { target?: THREE.Vector3 } | null;
      if (c?.target && h.target) c.target.set(h.target.x + h.shift.x, h.target.y, h.target.z + h.shift.y);
    }
    // Handles keep a constant size on screen.
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera;
    for (const s of SIDES) {
      const g = handles.current[s];
      if (!g) continue;
      const mpp = ortho
        ? 1 / (camera as THREE.OrthographicCamera).zoom
        : (2 * g.position.distanceTo(camera.position) * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).getEffectiveFOV()) / 2)) / Math.max(1, size.height);
      g.scale.setScalar(mpp);
    }
  });

  useEffect(() => {
    const el = () => get().gl.domElement;
    const cursor = (c: string) => { el().style.cursor = c; };
    const isOrtho = () => (get().camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    const ray = (cam: THREE.Camera, cx: number, cy: number) => {
      const r = el().getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
      caster.setFromCamera(ndc, cam);
      return caster.ray;
    };
    const onPlane = (cam: THREE.Camera, cx: number, cy: number, y = 0): Vec2 | null => {
      flat.constant = -y;
      return ray(cam, cx, cy).intersectPlane(flat, tmp) ? { x: tmp.x, y: tmp.z } : null;
    };
    const screen = (x: number, y: number, z: number) => {
      const r = el().getBoundingClientRect();
      tmp.set(x, y, z).project(get().camera);
      return { x: r.left + ((tmp.x + 1) / 2) * r.width, y: r.top + ((1 - tmp.y) / 2) * r.height, front: tmp.z > -1 && tmp.z < 1 };
    };
    /** Wall distance tolerance in metres: a few pixels in the plan, a fixed band in 3D. */
    const tol = () => (isOrtho() ? Math.max(0.3, WALL_PX / (get().camera as THREE.OrthographicCamera).zoom) : 0.6);
    const curHall = () => useStore.getState().project.hall;

    const pickHandle = (cx: number, cy: number): Side | null => {
      let best: Side | null = null, bd = PICK_PX;
      for (const s of SIDES) {
        const p = handlePos(curHall(), s), q = screen(p.x, HY, p.y);
        const d = Math.hypot(q.x - cx, q.y - cy);
        if (q.front && d < bd) { bd = d; best = s; }
      }
      return best;
    };

    /** The plan point on the wall under the cursor: the floor point in the plan, the wall's own plane in 3D. */
    const wallPoint = (cx: number, cy: number): Vec2 | null => {
      const cam = get().camera;
      if (isOrtho()) return onPlane(cam, cx, cy, 0);
      let best: { ax: number; ay: number; bx: number; by: number; d: number } | null = null;
      for (const w of curHall().walls) {
        const a = screen(w.a.x, 0.45, w.a.y), b = screen(w.b.x, 0.45, w.b.y);
        if (!a.front || !b.front) continue;
        const d = segPx(cx, cy, a, b);
        if (d < WALL_PX && (!best || d < best.d)) best = { ax: w.a.x, ay: w.a.y, bx: w.b.x, by: w.b.y, d };
      }
      if (!best) return null;
      const L = Math.hypot(best.bx - best.ax, best.by - best.ay);
      if (L < 1e-6) return null;
      upright.setFromNormalAndCoplanarPoint(tmp.set(-(best.by - best.ay) / L, 0, (best.bx - best.ax) / L), new THREE.Vector3(best.ax, 0, best.ay));
      return ray(cam, cx, cy).intersectPlane(upright, tmp) ? { x: tmp.x, y: tmp.z } : null;
    };

    const kindOf = () => { const t = useHallEdit.getState().tool; return t === 'gate' ? 'gate' : 'door'; };
    const candidate = (cx: number, cy: number) => {
      const p = wallPoint(cx, cy);
      if (!p) return { existing: null, o: null };
      const h = curHall(), k = kindOf();
      const existing = openingAt(h, p, Math.min(tol(), 0.6));
      return { existing, o: existing ? null : openingOnWall(h, p, OPENING_SPEC[k].width, k, tol()) };
    };

    const hover = (e: PointerEvent) => {
      const t = useHallEdit.getState().tool;
      if (t === 'resize') {
        const s = pickHandle(e.clientX, e.clientY);
        setHot(prev => (prev === s ? prev : s));
        cursor(s ? 'grab' : 'auto');
      } else if (t === 'room') {
        const p = onPlane(get().camera, e.clientX, e.clientY);
        cursor(p && inside(curHall(), p) ? 'crosshair' : 'auto');
      } else {
        const { existing, o } = candidate(e.clientX, e.clientY);
        setDoomed(prev => (sameOpening(prev, existing) ? prev : existing));
        const bad = !!o && openingClash(curHall(), o);
        setGhost(prev => (prev && sameOpening(prev.o, o) && prev.bad === bad ? prev : o ? { o, bad } : null));
        cursor(existing ? 'context-menu' : o ? (bad ? 'not-allowed' : 'copy') : 'auto');
      }
      invalidate();
    };

    const startHold = () => {
      const { camera, controls } = get();
      const c = controls as unknown as { target?: THREE.Vector3 } | null;
      hold.current = {
        cam: camera, pos: camera.position.clone(), quat: camera.quaternion.clone(),
        zoom: (camera as THREE.PerspectiveCamera).zoom ?? 1, target: c?.target ? c.target.clone() : null,
        shift: { x: 0, y: 0 }, until: Infinity,
      };
    };

    const finishResize = (d: Extract<Drag, { kind: 'resize' }>, cancel: boolean) => {
      useHallEdit.setState({ busy: false });
      setActive(null);
      const s = useStore.getState();
      const h = s.project.hall;
      const tooSmall = h.width < Math.min(MIN_HALL, d.base.hall.width) - 1e-6 || h.depth < Math.min(MIN_HALL, d.base.hall.depth) - 1e-6;
      if (cancel || d.delta === 0 || tooSmall) {
        if (s.gestureBase) useStore.setState({ project: s.gestureBase, gestureBase: null });
        if (hold.current) hold.current.shift = { x: 0, y: 0 };
        if (tooSmall) { sfx.invalid(); hallNote(`Min ${MIN_HALL} × ${MIN_HALL} m`); }
      } else {
        s.endGesture();
        sfx.drop();
      }
      if (hold.current) hold.current.until = performance.now() + HOLD_MS;
      cursor('auto');
      invalidate();
    };

    const finishRoom = (d: Extract<Drag, { kind: 'room' }>) => {
      useHallEdit.setState({ busy: false });
      setRoom(null);
      const s = useStore.getState();
      const z = roomZone(s.project, d.a, d.b);
      if (z) { s.apply({ t: 'setZones', zones: [...s.project.zones, z] }); sfx.drop(); }
      else if (Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) > 0.4) { sfx.invalid(); hallNote('Min 1 × 1 m'); }
      invalidate();
    };

    const cancel = () => {
      const d = drag.current;
      drag.current = null;
      if (d?.kind === 'resize') finishResize(d, true);
      else if (d?.kind === 'room') { useHallEdit.setState({ busy: false }); setRoom(null); invalidate(); }
    };

    const consume = (e: Event) => { e.stopPropagation(); e.preventDefault(); };

    const onDown = (e: PointerEvent) => {
      if (e.target !== el() || drag.current) return;
      const t = useHallEdit.getState().tool;
      const s = useStore.getState();
      if (e.button === 2) {
        if (t !== 'door' && t !== 'gate') return;
        const { existing } = candidate(e.clientX, e.clientY);
        if (!existing) return;
        consume(e);
        s.apply({ t: 'setHall', hall: removeOpening(s.project.hall, existing.id) });
        sfx.undo();
        setDoomed(null);
        invalidate();
        return;
      }
      if (e.button !== 0) return;
      if (t === 'resize') {
        const side = pickHandle(e.clientX, e.clientY);
        if (!side) return;
        const cam = get().camera.clone();
        const start = onPlane(cam, e.clientX, e.clientY, HY);
        if (!start) return;
        consume(e);
        drag.current = { kind: 'resize', side, base: s.project, cam, start, delta: 0, pointerId: e.pointerId };
        startHold();
        useHallEdit.setState({ busy: true });
        setActive({ side, value: side === 'e' || side === 'w' ? s.project.hall.width : s.project.hall.depth, atMin: false });
        cursor('grabbing');
        sfx.pick();
      } else if (t === 'room') {
        const p = onPlane(get().camera, e.clientX, e.clientY);
        if (!p || !inside(s.project.hall, p)) return;
        consume(e);
        drag.current = { kind: 'room', a: p, b: p, pointerId: e.pointerId };
        useHallEdit.setState({ busy: true });
        setRoom({ a: p, b: p });
      } else {
        // Not consumed: if the press turns into a drag the camera pans, and nothing is added.
        const { o } = candidate(e.clientX, e.clientY);
        if (o) drag.current = { kind: 'press', o, cx: e.clientX, cy: e.clientY, pointerId: e.pointerId };
      }
    };

    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (d && e.pointerId === d.pointerId) {
        if (d.kind === 'resize') {
          e.stopPropagation();
          const p = onPlane(d.cam, e.clientX, e.clientY, HY);
          if (!p) return;
          const horiz = d.side === 'e' || d.side === 'w';
          const along = horiz ? p.x - d.start.x : p.y - d.start.y;
          const cur = horiz ? d.base.hall.width : d.base.hall.depth;
          const { value, atMin } = snapDimension(cur, d.side === 'e' || d.side === 's' ? along : -along);
          const delta = Math.round((value - cur) * 1000) / 1000;
          if (delta !== d.delta) {
            d.delta = delta;
            useStore.getState().preview(resizeOps(d.base, d.side, delta));
            if (hold.current) hold.current.shift = shiftFor(d.side, delta);
            sfx.snap();
          }
          setActive(a => (a && a.value === value && a.atMin === atMin ? a : { side: d.side, value, atMin }));
          invalidate();
          return;
        }
        if (d.kind === 'room') {
          e.stopPropagation();
          const p = onPlane(get().camera, e.clientX, e.clientY);
          if (p) { d.b = p; setRoom({ a: d.a, b: p }); invalidate(); }
          return;
        }
        if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > CLICK_PX) { drag.current = null; setGhost(null); }
        return;
      }
      if (e.target === el() && e.buttons === 0) hover(e);
    };

    const onUp = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointerId) return;
      drag.current = null;
      if (d.kind === 'resize') { e.stopPropagation(); finishResize(d, false); return; }
      if (d.kind === 'room') { e.stopPropagation(); finishRoom(d); return; }
      if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > CLICK_PX) return;
      const s = useStore.getState(), h = s.project.hall;
      if (openingClash(h, d.o)) { sfx.invalid(); hallNote('Too close to another opening'); return; }
      const next = addOpening(h, d.o);
      s.apply({ t: 'setHall', hall: next });
      sfx.drop();
      setGhost({ o: d.o, bad: true });
      setDoomed(null);
      invalidate();
    };

    const onCancel = (e: PointerEvent) => { if (drag.current && e.pointerId === drag.current.pointerId) cancel(); };
    const onMenu = (e: MouseEvent) => { if (e.target === el()) e.preventDefault(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current || drag.current.kind === 'press') return;
      consume(e);
      cancel();
    };
    const onLeave = () => { if (!drag.current) { setHot(null); setGhost(null); setDoomed(null); invalidate(); } };

    const cap = { capture: true } as const;
    const canvas = el();
    window.addEventListener('pointerdown', onDown, cap);
    window.addEventListener('pointermove', onMove, cap);
    window.addEventListener('pointerup', onUp, cap);
    window.addEventListener('pointercancel', onCancel, cap);
    window.addEventListener('contextmenu', onMenu, cap);
    window.addEventListener('keydown', onKey, cap);
    canvas.addEventListener('pointerleave', onLeave);
    return () => {
      window.removeEventListener('pointerdown', onDown, cap);
      window.removeEventListener('pointermove', onMove, cap);
      window.removeEventListener('pointerup', onUp, cap);
      window.removeEventListener('pointercancel', onCancel, cap);
      window.removeEventListener('contextmenu', onMenu, cap);
      window.removeEventListener('keydown', onKey, cap);
      canvas.removeEventListener('pointerleave', onLeave);
      cancel();
      hold.current = null;
    };
  }, [get, invalidate]);

  const roomBox = room && roomRect(hall, room.a, room.b);
  const activePos = active && handlePos(hall, active.side);

  return (
    <group>
      {tool === 'resize' && SIDES.map(s => {
        const p = handlePos(hall, s);
        const lit = hot === s || active?.side === s;
        const bad = active?.side === s && active.atMin;
        return (
          <group key={s} ref={g => { handles.current[s] = g; }} position={[p.x, HY, p.y]} scale={0.05}>
            <Billboard>
              <mesh geometry={disc} scale={lit ? 22 : 17} renderOrder={30}>
                <meshBasicMaterial color={bad ? WARN : ACCENT} transparent opacity={lit ? 0.3 : 0.18} depthTest={false} depthWrite={false} toneMapped={false} />
              </mesh>
              <mesh geometry={disc} scale={lit ? 11 : 10} renderOrder={31}>
                <meshBasicMaterial color="#ffffff" transparent depthTest={false} depthWrite={false} toneMapped={false} />
              </mesh>
              <mesh geometry={disc} scale={lit ? 8 : 7} renderOrder={32}>
                <meshBasicMaterial color={bad ? WARN : ACCENT} transparent depthTest={false} depthWrite={false} toneMapped={false} />
              </mesh>
            </Billboard>
          </group>
        );
      })}

      {active && activePos && (
        <Html position={[activePos.x, HY, activePos.y]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div style={tag(active.atMin ? WARN : '#0f172a', INWARD[active.side])}>{active.atMin ? `Min ${MIN_HALL} m` : `${fmt(active.value)} m`}</div>
        </Html>
      )}

      {ghost && <OpeningBox o={ghost.o} color={ghost.bad ? WARN : ACCENT} />}
      {doomed && <OpeningBox o={doomed} color={WARN} />}

      {room && (() => {
        const r = roomBox ?? {
          x0: Math.min(room.a.x, room.b.x), y0: Math.min(room.a.y, room.b.y), x1: Math.max(room.a.x, room.b.x), y1: Math.max(room.a.y, room.b.y),
        };
        const col = roomBox ? ACCENT : '#94a3b8', w = Math.max(r.x1 - r.x0, 1e-3), d = Math.max(r.y1 - r.y0, 1e-3), y = 0.04;
        return (
          <group>
            <mesh rotation-x={-Math.PI / 2} position={[(r.x0 + r.x1) / 2, y, (r.y0 + r.y1) / 2]} scale={[w, d, 1]} renderOrder={26}>
              <planeGeometry />
              <meshBasicMaterial color={col} transparent opacity={0.14} depthWrite={false} toneMapped={false} />
            </mesh>
            <Line points={[[r.x0, y, r.y0], [r.x1, y, r.y0], [r.x1, y, r.y1], [r.x0, y, r.y1], [r.x0, y, r.y0]]} color={col} lineWidth={1.5} />
            {roomBox && (
              <Html position={[(r.x0 + r.x1) / 2, y, (r.y0 + r.y1) / 2]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
                <div style={tag('#0f172a')}>{fmt(w)} × {fmt(d)} m</div>
              </Html>
            )}
          </group>
        );
      })()}
    </group>
  );
}

/** Translucent block marking an opening span, standing just above the wall cut so it reads in plan and 3D. */
function OpeningBox({ o, color }: { o: Opening; color: string }) {
  const dx = o.b.x - o.a.x, dy = o.b.y - o.a.y, L = Math.max(Math.hypot(dx, dy), 0.05);
  return (
    <mesh position={[(o.a.x + o.b.x) / 2, HY / 2, (o.a.y + o.b.y) / 2]} rotation-y={Math.atan2(-dy, dx)} scale={[L, HY, 0.42]} renderOrder={25}>
      <boxGeometry />
      <meshBasicMaterial color={color} transparent opacity={0.5} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}
