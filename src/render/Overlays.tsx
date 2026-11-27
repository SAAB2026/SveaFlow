import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Billboard, Text } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useStore } from '../core/store';
import { footprint, bounds, fmtM } from '../core/geometry';
import type { Item, Vec2 } from '../core/types';
import { clearanceZone, corridorWidth, nearestGaps } from '../analysis/checks';
import { useAnalysis } from '../analysis/useAnalysis';

const ACCENT = '#0b5fff';
const RED = '#e11d48';
const AMBER = '#f59e0b';

function polyGeo(poly: Vec2[]) {
  const sh = new THREE.Shape(poly.map(p => new THREE.Vector2(p.x, -p.y)));
  const g = new THREE.ShapeGeometry(sh);
  g.rotateX(-Math.PI / 2);
  return g;
}

function useSegGeo(segs: number[]) {
  return useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(segs), 3));
    return geo;
  }, [segs]);
}

function outlineSegs(polys: Vec2[][], y: number) {
  const out: number[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      out.push(a.x, y, a.y, b.x, y, b.y);
    }
  }
  return out;
}

/** Diagonal hatch lines for a convex polygon. */
function hatchSegs(poly: Vec2[], y: number, step = 0.18): number[] {
  const out: number[] = [];
  const b = bounds(poly);
  for (let c = b.x0 + b.y0; c <= b.x1 + b.y1; c += step) {
    const hits: Vec2[] = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const sp = p.x + p.y - c, sq = q.x + q.y - c;
      if ((sp < 0) !== (sq < 0)) {
        const t = sp / (sp - sq);
        hits.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
    if (hits.length >= 2) out.push(hits[0].x, y, hits[0].y, hits[1].x, y, hits[1].y);
  }
  return out;
}

function Lines({ segs, color, opacity = 1, onTop = false }: { segs: number[]; color: string; opacity?: number; onTop?: boolean }) {
  const g = useSegGeo(segs);
  if (!segs.length) return null;
  return (
    <lineSegments geometry={g} renderOrder={onTop ? 10 : 2}>
      <lineBasicMaterial color={color} transparent opacity={opacity} depthTest={!onTop} />
    </lineSegments>
  );
}

function Fill({ poly, color, opacity, y }: { poly: Vec2[]; color: string; opacity: number; y: number }) {
  const g = useMemo(() => polyGeo(poly), [poly]);
  return (
    <mesh geometry={g} position-y={y} renderOrder={1}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} side={THREE.DoubleSide} />
    </mesh>
  );
}

function Label({ item, plan }: { item: Item; plan: boolean }) {
  const top = item.elevation + item.size.h;
  const common = {
    color: '#0f172a', outlineWidth: 0.025, outlineColor: '#ffffff',
    anchorX: 'center' as const, anchorY: 'middle' as const, renderOrder: 5,
  };
  if (plan) {
    return (
      <Text {...common} position={[item.position.x, top + 0.03, item.position.y]} rotation={[-Math.PI / 2, 0, 0]}
        fontSize={Math.min(0.28, Math.max(0.14, item.size.w * 0.25))}>
        {item.label}
      </Text>
    );
  }
  return (
    <Billboard position={[item.position.x, top + 0.3, item.position.y]}>
      <Text {...common} fontSize={0.2} material-depthTest={false}>{item.label}</Text>
    </Billboard>
  );
}

function FlatText({ at, y, text, bad, size = 0.17 }: { at: Vec2; y: number; text: string; bad: boolean; size?: number }) {
  return (
    <Text position={[at.x, y, at.y]} rotation={[-Math.PI / 2, 0, 0]} fontSize={size}
      color={bad ? RED : '#0f172a'} outlineWidth={0.025} outlineColor="#ffffff"
      anchorX="center" anchorY="middle" renderOrder={12} material-depthTest={false}>
      {text}
    </Text>
  );
}

function Pulse({ at, color }: { at: Vec2; color: string }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    const m = ref.current; if (!m) return;
    const t = (clock.elapsedTime * 1.4) % 1;
    m.scale.setScalar(0.6 + t * 1.2);
    (m.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - t);
  });
  return (
    <group position={[at.x, 0.06, at.y]}>
      <mesh rotation-x={-Math.PI / 2}>
        <circleGeometry args={[0.08, 16]} />
        <meshBasicMaterial color={color} depthTest={false} />
      </mesh>
      <mesh ref={ref} rotation-x={-Math.PI / 2} renderOrder={9}>
        <ringGeometry args={[0.16, 0.2, 32]} />
        <meshBasicMaterial color={color} transparent depthTest={false} />
      </mesh>
    </group>
  );
}

export default function Overlays() {
  const project = useStore(s => s.project);
  const selection = useStore(s => s.selection);
  const xray = useStore(s => s.xray);
  const view = useStore(s => s.view);
  const { conflicts } = useAnalysis();
  const plan = view === 'plan';

  const byId = useMemo(() => new Map(project.items.map(i => [i.id, i])), [project.items]);
  const sel = useMemo(() => selection.map(id => byId.get(id)).filter(Boolean) as Item[], [selection, byId]);

  const selSegs = useMemo(() => outlineSegs(sel.map(i => footprint(i)), 0.02), [sel]);

  const gaps = useMemo(() => (sel.length === 1 ? nearestGaps(project, sel[0].id) : []), [project, sel]);
  const gapSegs = useMemo(() => {
    const out: number[] = [];
    for (const g of gaps) {
      if (g.distance < 0.6) continue;
      out.push(g.from.x, 0.1, g.from.y, g.to.x, 0.1, g.to.y);
      const dx = g.to.x - g.from.x, dy = g.to.y - g.from.y, L = Math.hypot(dx, dy) || 1;
      const nx = (-dy / L) * 0.08, ny = (dx / L) * 0.08;
      for (const p of [g.from, g.to]) out.push(p.x - nx, 0.1, p.y - ny, p.x + nx, 0.1, p.y + ny);
    }
    return out;
  }, [gaps]);
  const badGapSegs = useMemo(() => {
    const out: number[] = [];
    for (const g of gaps) {
      if (g.distance >= 0.6) continue;
      out.push(g.from.x, 0.1, g.from.y, g.to.x, 0.1, g.to.y);
      const dx = g.to.x - g.from.x, dy = g.to.y - g.from.y, L = Math.hypot(dx, dy) || 1;
      const nx = (-dy / L) * 0.08, ny = (dx / L) * 0.08;
      for (const p of [g.from, g.to]) out.push(p.x - nx, 0.1, p.y - ny, p.x + nx, 0.1, p.y + ny);
    }
    return out;
  }, [gaps]);

  const errPolys = useMemo(() => {
    const err = new Set<string>(), warn = new Set<string>();
    for (const c of conflicts) for (const id of c.ids) (c.severity === 'error' ? err : warn).add(id);
    warn.forEach(id => { if (err.has(id)) warn.delete(id); });
    const mk = (s: Set<string>) => [...s].map(id => byId.get(id)).filter((i): i is Item => !!i).map(i => footprint(i));
    return { err: mk(err), warn: mk(warn) };
  }, [conflicts, byId]);

  const corridors = useMemo(() => project.zones.filter(z => z.kind === 'corridor').map(z => {
    const r = corridorWidth(project, z);
    const b = bounds(z.polygon);
    return { z, r, alongX: b.x1 - b.x0 >= b.y1 - b.y0 };
  }), [project]);
  const corrSegs = useMemo(() => {
    const ok: number[] = [], bad: number[] = [];
    for (const { r, alongX } of corridors) {
      if (!r || !isFinite(r.min)) continue;
      const h = r.min / 2, a = r.at, s = 0.1;
      const d = alongX ? { x: 0, y: 1 } : { x: 1, y: 0 };
      const n = { x: -d.y, y: d.x };
      const p0 = { x: a.x - d.x * h, y: a.y - d.y * h }, p1 = { x: a.x + d.x * h, y: a.y + d.y * h };
      const o = r.ok ? ok : bad;
      o.push(p0.x, 0.1, p0.y, p1.x, 0.1, p1.y);
      for (const [p, sg] of [[p0, 1], [p1, -1]] as const) {
        o.push(p.x, 0.1, p.y, p.x + (d.x * sg + n.x) * s, 0.1, p.y + (d.y * sg + n.y) * s);
        o.push(p.x, 0.1, p.y, p.x + (d.x * sg - n.x) * s, 0.1, p.y + (d.y * sg - n.y) * s);
      }
    }
    return { ok, bad };
  }, [corridors]);

  const xr = useMemo(() => {
    if (!xray) return null;
    const zones = project.items.map(i => clearanceZone(i));
    const segs: number[] = [], hatch: number[] = [], reach: number[] = [];
    for (const z of zones) { segs.push(...outlineSegs([z], 0.03)); hatch.push(...hatchSegs(z, 0.03)); }
    const circles: { c: Vec2; r: number }[] = [];
    for (const i of project.items) {
      if (!/robot/i.test(i.assetId) && !/robot/i.test(i.name)) continue;
      const r = i.size.w < 0.5 ? 0.58 : i.size.w * 2.5;
      circles.push({ c: i.position, r });
      for (let k = 0; k < 48; k++) {
        const a0 = (k / 48) * Math.PI * 2, a1 = ((k + 1) / 48) * Math.PI * 2;
        reach.push(
          i.position.x + Math.cos(a0) * r, 0.04, i.position.y + Math.sin(a0) * r,
          i.position.x + Math.cos(a1) * r, 0.04, i.position.y + Math.sin(a1) * r,
        );
      }
    }
    return { zones, segs, hatch, reach, circles };
  }, [xray, project.items]);

  return (
    <group>
      {project.items.map(i => <Label key={i.id} item={i} plan={plan} />)}

      <Lines segs={selSegs} color={ACCENT} onTop />
      {gaps.length > 0 && (
        <>
          <Lines segs={gapSegs} color={ACCENT} onTop />
          <Lines segs={badGapSegs} color={RED} onTop />
          {gaps.map((g, k) => (
            <FlatText key={k} at={{ x: (g.from.x + g.to.x) / 2, y: (g.from.y + g.to.y) / 2 }} y={0.12}
              text={fmtM(g.distance)} bad={g.distance < 0.6} />
          ))}
        </>
      )}

      {errPolys.err.map((p, k) => <Fill key={'e' + k} poly={p} color={RED} opacity={0.35} y={0.05} />)}
      {errPolys.warn.map((p, k) => <Fill key={'w' + k} poly={p} color={AMBER} opacity={0.3} y={0.05} />)}
      {conflicts.map(c => <Pulse key={c.id} at={c.at} color={c.severity === 'error' ? RED : AMBER} />)}

      <Lines segs={corrSegs.ok} color={ACCENT} onTop />
      <Lines segs={corrSegs.bad} color={RED} onTop />
      {corridors.map(({ z, r }) => r && isFinite(r.min) ? (
        <FlatText key={z.id} at={{ x: r.at.x, y: r.at.y - 0.25 }} y={0.14} text={`${fmtM(r.min)} clear`} bad={!r.ok} />
      ) : null)}

      {xr && (
        <>
          {xr.zones.map((z, k) => <Fill key={k} poly={z} color={ACCENT} opacity={0.12} y={0.03} />)}
          <Lines segs={xr.hatch} color={ACCENT} opacity={0.35} />
          <Lines segs={xr.segs} color={ACCENT} opacity={0.8} />
          {xr.circles.map((c, k) => (
            <mesh key={k} position={[c.c.x, 0.035, c.c.y]} rotation-x={-Math.PI / 2} renderOrder={1}>
              <circleGeometry args={[c.r, 48]} />
              <meshBasicMaterial color={AMBER} transparent opacity={0.12} depthWrite={false} />
            </mesh>
          ))}
          <Lines segs={xr.reach} color={AMBER} opacity={0.9} />
        </>
      )}
    </group>
  );
}
