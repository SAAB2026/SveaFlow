import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStore } from '../core/store';
import { routeFlowsMemo, portPoint } from '../analysis/route';
import type { Vec2 } from '../core/types';

const Y = 0.03;
const WIDTH = 0.12;
const WARN = '#e11d48';
const CHEVRON_GAP = 1.1;     // m between direction chevrons
const SPEED = 1.2 * 2.5;     // walking pace, sped up for the preview (m/s)
const PART_GAP = 4.5;        // m between travelling parts on one route

// ---------- polyline helpers (plan coordinates) ----------

function roundCorners(path: Vec2[], r = 0.45, seg = 6): Vec2[] {
  if (path.length < 3) return path;
  const out: Vec2[] = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1], b = path[i], c = path[i + 1];
    const la = Math.hypot(a.x - b.x, a.y - b.y), lc = Math.hypot(c.x - b.x, c.y - b.y);
    const t = Math.min(r, la / 2, lc / 2);
    if (t < 1e-3) { out.push(b); continue; }
    const p1 = { x: b.x + ((a.x - b.x) * t) / la, y: b.y + ((a.y - b.y) * t) / la };
    const p2 = { x: b.x + ((c.x - b.x) * t) / lc, y: b.y + ((c.y - b.y) * t) / lc };
    for (let k = 0; k <= seg; k++) {
      const u = k / seg, v = 1 - u;
      out.push({ x: v * v * p1.x + 2 * v * u * b.x + u * u * p2.x, y: v * v * p1.y + 2 * v * u * b.y + u * u * p2.y });
    }
  }
  out.push(path[path.length - 1]);
  return out;
}

interface Track { pts: Vec2[]; cum: number[]; total: number }

function track(pts: Vec2[]): Track {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return { pts, cum, total: cum[cum.length - 1] };
}

/** Position and heading (plan) at arc length s. */
function sample(t: Track, s: number): { x: number; y: number; dx: number; dy: number } {
  const { pts, cum } = t;
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const a = pts[lo], b = pts[Math.min(lo + 1, pts.length - 1)];
  const L = cum[hi] - cum[lo] || 1;
  const u = Math.max(0, Math.min(1, (s - cum[lo]) / L));
  const dx = b.x - a.x, dy = b.y - a.y, dl = Math.hypot(dx, dy) || 1;
  return { x: a.x + dx * u, y: a.y + dy * u, dx: dx / dl, dy: dy / dl };
}

function dashes(pts: Vec2[], dash = 0.3, gap = 0.22): Vec2[][] {
  const t = track(pts);
  const out: Vec2[][] = [];
  for (let s = 0; s < t.total; s += dash + gap) {
    const e = Math.min(t.total, s + dash);
    const a = sample(t, s), b = sample(t, e);
    out.push([{ x: a.x, y: a.y }, { x: b.x, y: b.y }]);
  }
  return out;
}

/** Flat ribbon geometry on the floor for a set of polylines. */
function ribbonGeometry(paths: Vec2[][], width = WIDTH): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  const hw = width / 2;
  for (const p of paths) {
    if (p.length < 2) continue;
    const base = pos.length / 3;
    for (let i = 0; i < p.length; i++) {
      const a = p[Math.max(0, i - 1)], b = p[i], c = p[Math.min(p.length - 1, i + 1)];
      let d1x = b.x - a.x, d1y = b.y - a.y, d2x = c.x - b.x, d2y = c.y - b.y;
      const l1 = Math.hypot(d1x, d1y) || 1, l2 = Math.hypot(d2x, d2y) || 1;
      d1x /= l1; d1y /= l1; d2x /= l2; d2y /= l2;
      if (i === 0) { d1x = d2x; d1y = d2y; }
      if (i === p.length - 1) { d2x = d1x; d2y = d1y; }
      let tx = d1x + d2x, ty = d1y + d2y;
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const nx = -ty, ny = tx;
      const miter = hw / Math.max(0.35, nx * -d1y + ny * d1x);
      pos.push(b.x + nx * miter, Y, b.y + ny * miter, b.x - nx * miter, Y, b.y - ny * miter);
      if (i > 0) { const k = base + (i - 1) * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

function chevronGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(0.08, 0); s.lineTo(-0.04, 0.12); s.lineTo(-0.1, 0.12); s.lineTo(0.02, 0);
  s.lineTo(-0.1, -0.12); s.lineTo(-0.04, -0.12); s.closePath();
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(-Math.PI / 2);
  return g;
}

// ---------- canvas badges (step numbers, warning) ----------

const badgeCache = new Map<string, THREE.CanvasTexture>();
function badge(text: string, fill: string, ink: string): THREE.CanvasTexture {
  const key = `${text}|${fill}|${ink}`;
  let tex = badgeCache.get(key);
  if (tex) return tex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.beginPath(); ctx.arc(32, 32, 28, 0, Math.PI * 2);
  ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = '#ffffff'; ctx.stroke();
  ctx.fillStyle = ink;
  ctx.font = '700 32px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 32, 34);
  tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  badgeCache.set(key, tex);
  return tex;
}

function Badge({ at, text, fill, scale = 0.42 }: { at: Vec2; text: string; fill: string; scale?: number }) {
  const map = useMemo(() => badge(text, fill, '#ffffff'), [text, fill]);
  return (
    <sprite position={[at.x, 0.32, at.y]} scale={[scale, scale, 1]} renderOrder={5}>
      <spriteMaterial map={map} transparent depthWrite={false} />
    </sprite>
  );
}

// ---------- layer ----------

const tmp = new THREE.Object3D();
const tmpColor = new THREE.Color();
const WHITE = new THREE.Color('#ffffff');

export default function FlowLayer() {
  const project = useStore(s => s.project);
  const showFlow = useStore(s => s.showFlow);
  const animate = useStore(s => s.animateFlow);
  const invalidate = useThree(s => s.invalidate);

  const routes = useMemo(() => (showFlow ? routeFlowsMemo(project) : []), [project, showFlow]);

  const data = useMemo(() => {
    const byId = new Map(project.items.map(i => [i.id, i]));
    const flows = project.flows.map((flow, fi) => {
      const r = routes.find(x => x.flowId === flow.id);
      const legs = (r?.legs ?? []).map(l => ({ ...l, smooth: l.blocked ? l.path : roundCorners(l.path) }));
      const ok = legs.filter(l => !l.blocked && l.length > 0);
      const full: Vec2[] = [];
      for (const l of legs) for (const p of l.smooth) {
        const last = full[full.length - 1];
        if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 1e-4) full.push(p);
      }
      const offset = (fi - (project.flows.length - 1) / 2) * 0.45;
      const stations = flow.steps
        .map((s, i) => ({ n: i + 1, item: byId.get(s.itemId) }))
        .filter(s => s.item)
        .map(s => { const p = portPoint(s.item!); return { n: s.n, at: { x: p.x + offset, y: p.y } }; });
      return {
        id: flow.id, color: flow.color,
        geo: ribbonGeometry(ok.map(l => l.smooth)),
        blocked: legs.filter(l => l.blocked),
        chevrons: ok.flatMap(l => {
          const t = track(l.smooth);
          const n = Math.floor(t.total / CHEVRON_GAP);
          return Array.from({ length: n }, (_, k) => sample(t, (k + 0.5) * (t.total / n)));
        }),
        stations,
        track: track(full),
      };
    });
    const blockedLegs = flows.flatMap(f => f.blocked);
    const warnGeo = ribbonGeometry(blockedLegs.flatMap(l => dashes(l.path)), WIDTH);
    const warnings = blockedLegs.map(l => ({ x: (l.path[0].x + l.path[1].x) / 2, y: (l.path[0].y + l.path[1].y) / 2 }));
    return { flows, warnGeo, warnings };
  }, [routes, project.items, project.flows]);

  useEffect(() => () => {
    data.flows.forEach(f => f.geo.dispose());
    data.warnGeo.dispose();
  }, [data]);

  // chevrons: one instanced mesh for all flows
  const chevGeo = useMemo(chevronGeometry, []);
  const chevCount = data.flows.reduce((s, f) => s + f.chevrons.length, 0);
  const chevRef = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = chevRef.current;
    if (!m) return;
    let i = 0;
    for (const f of data.flows) {
      tmpColor.set(f.color).lerp(WHITE, 0.15);
      for (const c of f.chevrons) {
        tmp.position.set(c.x, Y + 0.004, c.y);
        tmp.rotation.set(0, Math.atan2(-c.dy, c.dx), 0);
        tmp.scale.setScalar(1);
        tmp.updateMatrix();
        m.setMatrixAt(i, tmp.matrix);
        m.setColorAt(i, tmpColor);
        i++;
      }
    }
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    invalidate();
  }, [data, chevCount, invalidate]);

  // travelling parts: one instanced mesh, animated only while animateFlow is on
  const partsPlan = useMemo(() => data.flows
    .filter(f => f.track.total > 0.5)
    .map(f => ({ t: f.track, color: f.color, n: Math.max(1, Math.min(14, Math.round(f.track.total / PART_GAP))) })), [data]);
  const partCount = partsPlan.reduce((s, p) => s + p.n, 0);
  const partsRef = useRef<THREE.InstancedMesh>(null);
  const clock = useRef(0);
  useLayoutEffect(() => {
    const m = partsRef.current;
    if (!m) return;
    let i = 0;
    for (const p of partsPlan) { tmpColor.set(p.color); for (let k = 0; k < p.n; k++) m.setColorAt(i++, tmpColor); }
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [partsPlan, partCount, animate]);
  useEffect(() => { if (animate) invalidate(); }, [animate, invalidate]);

  useFrame((_, delta) => {
    const m = partsRef.current;
    if (!animate || !m || !showFlow) return;
    clock.current += Math.min(delta, 0.1);
    let i = 0;
    for (const p of partsPlan) {
      for (let k = 0; k < p.n; k++) {
        const s = (clock.current * SPEED + (k * p.t.total) / p.n) % p.t.total;
        const q = sample(p.t, s);
        tmp.position.set(q.x, 0.12, q.y);
        tmp.rotation.set(0, Math.atan2(-q.dy, q.dx), 0);
        tmp.scale.setScalar(1);
        tmp.updateMatrix();
        m.setMatrixAt(i++, tmp.matrix);
      }
    }
    m.instanceMatrix.needsUpdate = true;
    invalidate();
  });

  if (!showFlow) return null;

  return (
    <group name="flow-layer">
      {data.flows.map(f => (
        <mesh key={f.id} geometry={f.geo} renderOrder={2}>
          <meshBasicMaterial color={f.color} transparent opacity={0.45} depthWrite={false} side={THREE.DoubleSide}
            polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        </mesh>
      ))}
      {data.warnings.length > 0 && (
        <mesh geometry={data.warnGeo} renderOrder={2}>
          <meshBasicMaterial color={WARN} transparent opacity={0.9} depthWrite={false} side={THREE.DoubleSide}
            polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        </mesh>
      )}
      {chevCount > 0 && (
        <instancedMesh key={`c${chevCount}`} ref={chevRef} args={[chevGeo, undefined, chevCount]} renderOrder={3}>
          <meshBasicMaterial transparent depthWrite={false} side={THREE.DoubleSide}
            polygonOffset polygonOffsetFactor={-3} polygonOffsetUnits={-3} />
        </instancedMesh>
      )}
      {data.flows.flatMap(f => f.stations.map(s => (
        <Badge key={`${f.id}-${s.n}`} at={s.at} text={String(s.n)} fill={f.color} />
      )))}
      {data.warnings.map((w, i) => <Badge key={`w${i}`} at={w} text="!" fill={WARN} scale={0.5} />)}
      {animate && partCount > 0 && (
        <instancedMesh key={`p${partCount}`} ref={partsRef} args={[undefined, undefined, partCount]} frustumCulled={false}>
          <boxGeometry args={[0.28, 0.2, 0.22]} />
          <meshLambertMaterial />
        </instancedMesh>
      )}
    </group>
  );
}
