import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import { useStore } from '../../core/store';
import { bounds, footprint } from '../../core/geometry';
import type { Project } from '../../core/types';
import { patchLookFlat } from '../look/patchLook';
import { useLens } from '../look/lensStore';
import { buildDims, PX, textPx, type Rect, type Tone } from './build';
import { useDims, useDimsKey } from './dimsStore';

// The on-demand Dimensions layer (tap I): crisp in Plan, faint on the floor in 3D.

const noRaycast = () => {};
const Y = 0.05;
const tmpV = new THREE.Vector3();
const tmpC = new THREE.Color();

/** Line, arrow and text colours per tone. In Blueprint the lines are white and the lens turns them cyan. */
function palette(dark: boolean, blueprint: boolean) {
  if (blueprint) return { line: ['#ffffff', '#ffffff', '#ffd0d8'], text: ['#9be6ff', '#c8f1ff', '#ffb3c1'], halo: '#0d1f3c' };
  return dark
    ? { line: ['#aab4c3', '#6d9bff', '#fb7185'], text: ['#dbe1ea', '#8fb3ff', '#fb7185'], halo: '#0f1218' }
    : { line: ['#334155', '#0b5fff', '#e11d48'], text: ['#1e293b', '#0b5fff', '#e11d48'], halo: '#ffffff' };
}

/** `project` is the floor being drawn: the whole project, or one deck of a multi-deck building (see `deckFrame`). */
export default function DimsLayer({ project, labels, dark }: { project: Project; labels: { x: number; y: number; w: number; h: number }[]; dark: boolean }) {
  useDimsKey();
  const on = useDims(s => s.on);
  const view = useStore(s => s.view);
  const selection = useStore(s => s.selection);
  const hover = useStore(s => s.hover);
  const blueprint = useLens(s => s.lens) === 'blueprint';
  const plan = view === 'plan';
  const live = on && (plan || view === 'orbit');
  // The stage draws on demand: ask for a frame so the layer shows (and goes) at once, not on the next camera move.
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => { invalidate(); }, [live, invalidate]);

  // Metres per screen pixel in quarter-octave steps, from whichever camera is live.
  const [step, setStep] = useState<number | null>(null);
  const stepRef = useRef<number | null>(null);
  const hall = project.hall;
  useFrame(({ camera, size }) => {
    if (!live) return;
    let wpp: number;
    const o = camera as THREE.OrthographicCamera;
    if (o.isOrthographicCamera) wpp = (o.top - o.bottom) / o.zoom / size.height;
    else {
      const pc = camera as THREE.PerspectiveCamera;
      const dist = pc.position.distanceTo(tmpV.set(hall.width / 2, 0, hall.depth / 2));
      wpp = (2 * dist * Math.tan(((pc.fov ?? 50) * Math.PI) / 360)) / size.height;
    }
    const z = Math.round(Math.log2(Math.max(1e-5, wpp)) * 4);
    if (z !== stepRef.current) { stepRef.current = z; setStep(z); }
  });
  const mpp = step === null ? 0 : Math.pow(2, step / 4);

  const selected = useMemo(() => (selection.length === 1 ? project.items.find(i => i.id === selection[0]) ?? null : null), [selection, project.items]);

  // Keep clear of the plan name pills and the floating tag over the selected or hovered item.
  const obstacles = useMemo<Rect[]>(() => {
    if (!plan || !mpp) return [];
    const out: Rect[] = labels.map(l => ({ x0: l.x - l.w / 2 - mpp * 2, y0: l.y - l.h / 2 - mpp * 2, x1: l.x + l.w / 2 + mpp * 2, y1: l.y + l.h / 2 + mpp * 2 }));
    const tagged = new Set(selection.length <= 4 ? selection : []);
    if (hover) tagged.add(hover);
    for (const id of tagged) {
      const it = project.items.find(i => i.id === id);
      if (!it) continue;
      const b = bounds(footprint(it));
      const wPx = textPx(it.label) + 24 + (id === hover ? textPx(it.name) * 1.15 + 16 : 0);
      out.push({ x0: it.position.x - (wPx / 2) * mpp, y0: b.y0 - 30 * mpp, x1: it.position.x + (wPx / 2) * mpp, y1: b.y0 - 2 * mpp });
    }
    return out;
  }, [plan, mpp, labels, selection, hover, project.items]);

  const dims = useMemo(() => {
    if (!live || !mpp) return null;
    return buildDims(project, { mpp, selected, chains: plan, corridor: plan, obstacles });
  }, [live, mpp, project, selected, plan, obstacles]);

  const colors = palette(dark, blueprint);
  const geo = useMemo(() => {
    if (!dims) return null;
    const pal = palette(dark, blueprint);
    const tone = (t: Tone) => tmpC.set(pal.line[t]);
    const lp: number[] = [], lc: number[] = [];
    for (let i = 0; i < dims.lineTone.length; i++) {
      const k = i * 4, c = tone(dims.lineTone[i]);
      lp.push(dims.lines[k], Y, dims.lines[k + 1], dims.lines[k + 2], Y, dims.lines[k + 3]);
      lc.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    const tp: number[] = [], tc: number[] = [];
    for (let i = 0; i < dims.triTone.length; i++) {
      const k = i * 6, c = tone(dims.triTone[i]);
      for (let j = 0; j < 3; j++) { tp.push(dims.tris[k + j * 2], Y, dims.tris[k + j * 2 + 1]); tc.push(c.r, c.g, c.b); }
    }
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lines.setAttribute('color', new THREE.Float32BufferAttribute(lc, 3));
    const tris = new THREE.BufferGeometry();
    tris.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));
    tris.setAttribute('color', new THREE.Float32BufferAttribute(tc, 3));
    return { lines, tris };
  }, [dims, dark, blueprint]);
  useEffect(() => () => { geo?.lines.dispose(); geo?.tris.dispose(); }, [geo]);

  if (!live || !dims || !geo) return null;
  // In 3D the layer is a quiet floor drawing that items and walls may cover.
  const opacity = plan ? 0.95 : 0.55;
  const onTop = plan;
  const lens = (m: THREE.Material | null) => { if (m) patchLookFlat(m); };
  return (
    <group>
      <lineSegments geometry={geo.lines} renderOrder={onTop ? 17 : 4} raycast={noRaycast}>
        <lineBasicMaterial vertexColors transparent opacity={opacity} depthTest={!onTop} depthWrite={false} toneMapped={false} ref={lens} />
      </lineSegments>
      <mesh geometry={geo.tris} renderOrder={onTop ? 17 : 4} raycast={noRaycast}>
        <meshBasicMaterial vertexColors transparent opacity={opacity} depthTest={!onTop} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} ref={lens} />
      </mesh>
      {dims.texts.map((t, i) => (
        <Text key={`${i}:${t.text}`} position={[t.x, Y + 0.01, t.y]} rotation={[-Math.PI / 2, 0, t.angle]} scale={mpp} fontSize={PX.font}
          color={colors.text[t.tone]} outlineWidth={plan ? 2.2 : 0} outlineColor={colors.halo} outlineOpacity={0.92} fillOpacity={plan ? 1 : 0.7}
          anchorX="center" anchorY="middle" renderOrder={onTop ? 18 : 5} raycast={noRaycast}
          material-depthTest={!onTop} material-depthWrite={false} material-toneMapped={false}>
          {t.text}
        </Text>
      ))}
    </group>
  );
}
