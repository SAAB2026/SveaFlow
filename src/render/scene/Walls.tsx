import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Hall } from '../../core/types';
import { useStore } from '../../core/store';
import { lift, clamp01, easeInOut } from './lift';
import { SHADOW_LAYER } from './Shadows';
import { patchLook, patchLookFlat } from '../look/patchLook';

/** Cutaway height in plan and 3D: low enough to read the whole interior like a dollhouse. */
const CUT = 0.9;

const PALETTE = {
  light: { body: '#f4f2ee', cap: '#bcb6ac', plan: '#2f343c', door: '#d3cec6', exit: '#22a35a' },
  dark: { body: '#2c323e', cap: '#7c8596', plan: '#c3cad6', door: '#3a4250', exit: '#22a35a' },
};

interface WallGeo { body: THREE.BufferGeometry; cap: THREE.BufferGeometry | null; sills: THREE.BufferGeometry | null }

function merge(parts: THREE.BufferGeometry[]) {
  if (!parts.length) return null;
  const m = mergeGeometries(parts, false);
  parts.forEach(p => p.dispose());
  return m;
}

/**
 * Every wall as boxes split around its openings, capped at `cap` metres (null = real height, with headers over doors).
 * Also returns the flat top faces (the darker cut line) and floor sills that mark each opening.
 */
function buildWalls(hall: Hall, cap: number | null, dark: boolean): WallGeo | null {
  const body: THREE.BufferGeometry[] = [], tops: THREE.BufferGeometry[] = [], sills: THREE.BufferGeometry[] = [];
  const pal = PALETTE[dark ? 'dark' : 'light'];
  const doorCol = new THREE.Color(pal.door), exitCol = new THREE.Color(pal.exit);
  for (const w of hall.walls) {
    const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, L = Math.hypot(dx, dy);
    if (L < 0.01 || w.height <= 0) continue;
    const H = cap === null ? w.height : Math.min(w.height, cap);
    const ux = dx / L, uy = dy / L, ext = w.thickness / 2, tol = w.thickness / 2 + 0.05, ang = Math.atan2(-uy, ux);
    const along = (p: { x: number; y: number }) => (p.x - w.a.x) * ux + (p.y - w.a.y) * uy;
    const off = (p: { x: number; y: number }) => (p.x - w.a.x) * uy - (p.y - w.a.y) * ux;
    const place = (g: THREE.BufferGeometry, sm: number, y: number) => {
      g.rotateY(ang);
      g.translate(w.a.x + ux * sm, y, w.a.y + uy * sm);
      return g;
    };
    const box = (s0: number, s1: number, y0: number, y1: number) => {
      const len = s1 - s0, h = y1 - y0;
      if (len < 0.005 || h < 0.005) return;
      body.push(place(new THREE.BoxGeometry(len, h, w.thickness), (s0 + s1) / 2, y0 + h / 2));
      if (y1 >= H - 1e-4) tops.push(place(new THREE.PlaneGeometry(len, w.thickness).rotateX(-Math.PI / 2), (s0 + s1) / 2, y1 + 0.002));
    };

    const cuts: { s0: number; s1: number; h: number; exit: boolean }[] = [];
    for (const o of hall.openings) {
      if (Math.abs(off(o.a)) > tol || Math.abs(off(o.b)) > tol) continue;
      const sa = along(o.a), sb = along(o.b);
      const s0 = Math.max(-ext, Math.min(sa, sb)), s1 = Math.min(L + ext, Math.max(sa, sb));
      if (s1 - s0 < 0.05) continue;
      cuts.push({ s0, s1, h: Math.min(o.height, H), exit: o.kind === 'emergency' });
    }
    cuts.sort((p, q) => p.s0 - q.s0);

    let s = -ext;
    for (const c of cuts) {
      if (c.s0 > s) box(s, c.s0, 0, H);
      box(Math.max(s, c.s0), c.s1, c.h, H);
      s = Math.max(s, c.s1);
      const sill = place(new THREE.PlaneGeometry(c.s1 - c.s0, w.thickness + 0.16).rotateX(-Math.PI / 2), (c.s0 + c.s1) / 2, 0.006);
      const col = c.exit ? exitCol : doorCol, n = sill.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) col.toArray(arr, i * 3);
      sill.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      sills.push(sill);
    }
    box(s, L + ext, 0, H);
  }
  const b = merge(body);
  if (!b) return null;
  return { body: b, cap: merge(tops), sills: merge(sills) };
}

export default function Walls() {
  const hall = useStore(s => s.project.hall);
  const view = useStore(s => s.view);
  const xray = useStore(s => s.xray);
  const dark = useStore(s => s.theme === 'dark');
  const plan = view === 'plan', walk = view === 'walk';
  const geo = useMemo(() => buildWalls(hall, walk ? null : CUT, dark), [hall, walk, dark]);
  useEffect(() => () => { geo?.body.dispose(); geo?.cap?.dispose(); geo?.sills?.dispose(); }, [geo]);

  const group = useRef<THREE.Group>(null);
  const lifted = useRef(false);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    if (lift.active) {
      g.scale.y = Math.max(0.002, easeInOut(clamp01((lift.t - 0.16) / 0.5)));
      lifted.current = true;
    } else if (lifted.current) {
      g.scale.y = 1;
      lifted.current = false;
    }
  });

  if (!geo) return null;
  const pal = PALETTE[dark ? 'dark' : 'light'];
  const see = xray && !walk && !plan;
  const op = see ? 0.3 : 1;

  return (
    <group>
      <group ref={group}>
        <mesh name="walls" geometry={geo.body} renderOrder={see ? 8 : 0} ref={m => { m?.layers.enable(SHADOW_LAYER); }}>
          {plan
            ? <meshBasicMaterial key="plan" color={pal.plan} toneMapped={false} />
            : <meshStandardMaterial key={see ? 'see' : 'solid'} color={pal.body} roughness={0.92} metalness={0}
                transparent={see} opacity={op} depthWrite={!see} envMapIntensity={0.8}
                ref={(m: THREE.MeshStandardMaterial | null) => { if (m) patchLook(m); }} />}
        </mesh>
        {geo.cap && !walk && (
          <mesh name="wall-tops" geometry={geo.cap} renderOrder={see ? 9 : 0}>
            <meshBasicMaterial color={plan ? pal.plan : pal.cap} transparent={see} opacity={op} depthWrite={!see} toneMapped={false}
              ref={(m: THREE.MeshBasicMaterial | null) => { if (m) patchLookFlat(m); }} />
          </mesh>
        )}
      </group>
      {geo.sills && (
        <mesh name="door-sills" geometry={geo.sills} renderOrder={2}>
          <meshBasicMaterial vertexColors toneMapped={false} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        </mesh>
      )}
    </group>
  );
}
