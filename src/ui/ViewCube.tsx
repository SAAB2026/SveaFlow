import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Home } from 'lucide-react';
import * as THREE from 'three';
import { useStore } from '../core/store';
import { getCameraPose, poseAround } from '../render/scene/pose';
import { sceneRef } from '../render/sceneRef';
import { setLook, useElevation } from '../render/scene/elevation';
import { isFocusable, useJig } from '../render/jig/jigModel';
import { useStory } from './StoryPanel';
import { useInsights } from './Insights';
import { useScoreOpen } from './ScoreBadge';
import s from './ViewCube.module.css';

type V3 = [number, number, number];
type FaceId = 'top' | 'front' | 'side' | 'back' | 'left';

const HALF = 20; // half the cube edge, px
// Plan and elevations report distance for a 12° lens; the 3D view uses 40°.
const LENS = Math.tan(THREE.MathUtils.degToRad(6)) / Math.tan(THREE.MathUtils.degToRad(20));

/** Each face: outward normal n, and its own right r and up u (3D axes: X east, Y up, Z south). */
const FACES: { id: FaceId; label: string; n: V3; r: V3; u: V3; tf: string; rows: number[] }[] = [
  { id: 'top', label: 'TOP', n: [0, 1, 0], r: [1, 0, 0], u: [0, 0, -1], tf: `rotateX(90deg) translateZ(${HALF}px)`, rows: [-1, 0, 1] },
  { id: 'front', label: 'FRONT', n: [0, 0, 1], r: [1, 0, 0], u: [0, 1, 0], tf: `translateZ(${HALF}px)`, rows: [-1, 0] },
  { id: 'side', label: 'SIDE', n: [1, 0, 0], r: [0, 0, -1], u: [0, 1, 0], tf: `rotateY(90deg) translateZ(${HALF}px)`, rows: [-1, 0] },
  { id: 'back', label: 'BACK', n: [0, 0, -1], r: [-1, 0, 0], u: [0, 1, 0], tf: `rotateY(180deg) translateZ(${HALF}px)`, rows: [-1, 0] },
  { id: 'left', label: 'LEFT', n: [-1, 0, 0], r: [0, 0, 1], u: [0, 1, 0], tf: `rotateY(-90deg) translateZ(${HALF}px)`, rows: [-1, 0] },
];
const FACE_KEY: Record<string, FaceId> = { '0,1,0': 'top', '0,0,1': 'front', '1,0,0': 'side', '0,0,-1': 'back', '-1,0,0': 'left' };
const TITLE: Record<FaceId, string> = { top: 'Top', front: 'Front', side: 'Side', back: 'Back', left: 'Left' };

const cellDir = (f: (typeof FACES)[number], col: number, row: number): V3 =>
  [0, 1, 2].map(k => f.n[k] + col * f.r[k] - row * f.u[k]) as V3;
const keyOf = (d: V3) => d.map(Math.sign).join(',');
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Turn the current view to look from direction d, around the point it is looking at now. */
function orientTo(d: V3) {
  const st = useStore.getState();
  const site = st.view === 'site';
  const flat = st.view === 'plan' || (st.view === 'orbit' && useElevation.getState().look !== 'persp');
  const cur = getCameraPose();
  const t = cur.target;
  let r = Math.hypot(cur.position[0] - t[0], cur.position[1] - t[1], cur.position[2] - t[2]);
  if (flat) r *= LENS;
  r = site ? Math.max(12, r) : clamp(r, 3, 140);
  const phi = clamp(Math.atan2(Math.hypot(d[0], d[2]), d[1]), site ? 0.12 : 0.02, site ? 1.25 : Math.PI / 2 - 0.1);
  const theta = d[0] === 0 && d[2] === 0 ? 0 : Math.atan2(d[0], d[2]);
  const focus = { kind: 'pose' as const, pose: poseAround([t[0], t[1], t[2]], r, phi, theta), t: Date.now() };
  st.set(st.view === 'plan' ? { view: 'orbit', focus } : { focus });
}

/** Front or side elevation, the same looks as the 3D view's menu. From the plan, switch to 3D first. */
function elevation(l: 'front' | 'side') {
  const st = useStore.getState();
  if (st.view === 'orbit') { setLook(l); return; }
  st.set({ view: 'orbit' });
  // The view switch resets the look as it starts, so the flat look takes over the flight a frame later.
  requestAnimationFrame(() => {
    setLook(l);
    window.setTimeout(() => { if (useStore.getState().view === 'orbit' && useElevation.getState().look !== l) setLook(l); }, 700);
  });
}

function act(key: string, d: V3) {
  const st = useStore.getState();
  const face = FACE_KEY[key];
  if (st.view !== 'site') {
    if (face === 'top') { st.set({ view: 'plan' }); return; }
    if (face === 'front' || face === 'side') { elevation(face); return; }
  }
  orientTo(d);
}

function frameAll() {
  const st = useStore.getState();
  // Home frames the whole compound on the site; inside a building it frames the hall.
  if (st.view === 'site') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
  else st.set({ focus: { kind: 'hall', t: Date.now() } });
}

const m4 = new THREE.Matrix4();
const fwd = new THREE.Vector3();

/** Camera axes (right, up, back) as a flat 3×3, live from the stage camera, or from the saved pose before it exists. */
function cameraAxes(out: number[]) {
  const cam = sceneRef.camera;
  if (cam) {
    const e = m4.makeRotationFromQuaternion(cam.quaternion).elements;
    out[0] = e[0]; out[1] = e[1]; out[2] = e[2]; out[3] = e[4]; out[4] = e[5]; out[5] = e[6]; out[6] = e[8]; out[7] = e[9]; out[8] = e[10];
    return;
  }
  const p = getCameraPose();
  fwd.set(p.position[0] - p.target[0], p.position[1] - p.target[1], p.position[2] - p.target[2]).normalize();
  const b = fwd, rx = b.z, rz = -b.x, rl = Math.hypot(rx, rz) || 1;
  const r = [rx / rl, 0, rz / rl];
  out.splice(0, 9, r[0], 0, r[2], b.y * r[2], b.z * r[0] - b.x * r[2], -b.y * r[0], b.x, b.y, b.z);
}

/** CAD-style orientation cube: turns with the camera; click a face, edge or corner to look from there. */
export default function ViewCube() {
  const view = useStore(st => st.view);
  const started = useStore(st => st.started);
  const panelOpen = useStore(st => st.panel !== 'none');
  // The object card (hidden while story, insights or the score are open) and, on the site, the building card.
  const storyOpen = useStory(st => st.open);
  const insightsOpen = useInsights(st => st.open);
  const scoreOpen = useScoreOpen(st => st.open);
  const cardOpen = useStore(st => st.selection.length > 0 && st.panel === 'none' && st.view !== 'site' && st.view !== 'world'
    && st.project.items.some(i => st.selection.includes(i.id))) && !storyOpen && !insightsOpen && !scoreOpen;
  const buildingCard = useStore(st => st.view === 'site' && st.panel === 'none' && st.selection.length === 1 && st.selection[0].startsWith('b:'))
    && !storyOpen && !insightsOpen;
  const jigItem = useStore(st => {
    if (st.selection.length !== 1 || st.panel !== 'none' || (st.view !== 'plan' && st.view !== 'orbit')) return null;
    const it = st.project.items.find(i => i.id === st.selection[0]);
    return it && isFocusable(st.project, it) ? it.id : null;
  });
  const jigOpen = useJig(st => st.id);
  const [hot, setHot] = useState<string | null>(null);
  const cube = useRef<HTMLDivElement>(null);
  const faces = useRef<Partial<Record<FaceId, HTMLDivElement | null>>>({});
  const shown = started && (view === 'plan' || view === 'orbit' || view === 'site');

  useEffect(() => {
    if (!shown) return;
    let raf = 0, last = '', lastFace: FaceId | null = null;
    const a = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const tick = () => {
      raf = requestAnimationFrame(tick);
      cameraAxes(a);
      const [rx, ry, rz, ux, uy, uz, bx, by, bz] = a;
      // The inverse camera rotation, in CSS axes (y down).
      const v = [rx, -ux, bx, 0, -ry, uy, -by, 0, rz, -uz, bz, 0, 0, 0, 0, 1].map(n => Math.round(n * 1e4) / 1e4);
      const tf = `matrix3d(${v.join(',')})`;
      if (tf !== last && cube.current) { cube.current.style.transform = tf; last = tf; }
      let face: FaceId | null = null;
      for (const f of FACES) if (f.n[0] * bx + f.n[1] * by + f.n[2] * bz > 0.985) face = f.id;
      if (face !== lastFace) {
        if (lastFace) faces.current[lastFace]?.removeAttribute('data-on');
        if (face) faces.current[face]?.setAttribute('data-on', '');
        lastFace = face;
      }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [shown]);

  if (!shown) return null;
  const right = panelOpen ? 332 : jigItem && jigOpen === jigItem ? 580 : cardOpen || buildingCard ? 292 : 16;
  const top = jigItem && jigOpen !== jigItem ? 106 : 66;

  return (
    <div className={s.root} style={{ right, top } as CSSProperties} data-chrome role="group" aria-label="View cube" onPointerLeave={() => setHot(null)}>
      <div className={s.cube} ref={cube}>
        {FACES.map(f => (
          <div key={f.id} ref={el => { faces.current[f.id] = el; }} className={`${s.face} ${s[f.id]}`} style={{ transform: f.tf }}
            data-rows={f.rows.length}>
            {f.rows.map(row => [-1, 0, 1].map(col => {
              const d = cellDir(f, col, row), key = keyOf(d), centre = row === 0 && col === 0;
              const cls = `${s.cell}${hot === key ? ` ${s.hot}` : ''}`;
              const props = { className: cls, onPointerEnter: () => setHot(key), onClick: () => act(key, d) };
              return centre
                ? <button key={key} type="button" {...props} aria-label={`${TITLE[f.id]} view`} />
                : <span key={key} {...props} aria-hidden />;
            }))}
            <span className={s.label} aria-hidden>{f.label}</span>
          </div>
        ))}
      </div>
      <button type="button" className={s.home} onClick={frameAll} title="Frame all (Home)" aria-label="Frame all">
        <Home size={11} strokeWidth={2.2} aria-hidden />
      </button>
    </div>
  );
}
