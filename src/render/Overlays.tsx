import { useEffect, useMemo, type CSSProperties } from 'react';
import * as THREE from 'three';
import { Html, Text } from '@react-three/drei';
import { useStore } from '../core/store';
import { footprint, bounds, fmtM, rad } from '../core/geometry';
import type { Item, Vec2 } from '../core/types';
import { clearanceZone, corridorWidth, nearestGaps } from '../analysis/checks';
import { useAnalysis } from '../analysis/useAnalysis';

const ACCENT = '#0b5fff';
const RED = '#e11d48';
const AMBER = '#f59e0b';
const MAX_PILLS = 4;
const noRaycast = () => {};

function polyGeo(poly: Vec2[]) {
  const sh = new THREE.Shape(poly.map(p => new THREE.Vector2(p.x, -p.y)));
  const g = new THREE.ShapeGeometry(sh);
  g.rotateX(-Math.PI / 2);
  return g;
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

/** A dimension line with end ticks, on the floor. */
function dimSegs(a: Vec2, b: Vec2, y: number, tick = 0.08): number[] {
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
  const nx = (-dy / L) * tick, ny = (dx / L) * tick;
  return [a.x, y, a.y, b.x, y, b.y, a.x - nx, y, a.y - ny, a.x + nx, y, a.y + ny, b.x - nx, y, b.y - ny, b.x + nx, y, b.y + ny];
}

function Lines({ segs, color, opacity = 1, onTop = false }: { segs: number[]; color: string; opacity?: number; onTop?: boolean }) {
  const g = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(segs), 3));
    return geo;
  }, [segs]);
  useEffect(() => () => g.dispose(), [g]);
  if (!segs.length) return null;
  return (
    <lineSegments geometry={g} renderOrder={onTop ? 10 : 2} raycast={noRaycast}>
      <lineBasicMaterial color={color} transparent opacity={opacity} depthTest={!onTop} toneMapped={false} />
    </lineSegments>
  );
}

function Fill({ poly, color, opacity, y }: { poly: Vec2[]; color: string; opacity: number; y: number }) {
  const g = useMemo(() => polyGeo(poly), [poly]);
  useEffect(() => () => g.dispose(), [g]);
  return (
    <mesh geometry={g} position-y={y} renderOrder={1} raycast={noRaycast}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
    </mesh>
  );
}

let glowTex: THREE.CanvasTexture | null = null;
/** Soft radial falloff, white with alpha, tinted by the material colour. */
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.75)');
  g.addColorStop(0.75, 'rgba(255,255,255,0.25)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

/** Soft coloured pool of light on the floor under an item in conflict. */
function Glow({ item, color, opacity }: { item: Item; color: string; opacity: number }) {
  return (
    <mesh position={[item.position.x, 0.014, item.position.y]} rotation={[-Math.PI / 2, 0, rad(item.rotation)]}
      scale={[item.size.w * 1.25 + 1.0, item.size.d * 1.25 + 1.0, 1]} renderOrder={6} raycast={noRaycast}>
      <planeGeometry />
      <meshBasicMaterial map={glowTexture()} color={color} transparent opacity={opacity} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function SpotGlow({ at, color }: { at: Vec2; color: string }) {
  return (
    <mesh position={[at.x, 0.016, at.y]} rotation-x={-Math.PI / 2} scale={1.3} renderOrder={6} raycast={noRaycast}>
      <planeGeometry />
      <meshBasicMaterial map={glowTexture()} color={color} transparent opacity={0.7} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

const pillStyle = (dark: boolean): CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 6, padding: '3px 9px 3px 3px', borderRadius: 999,
  background: dark ? '#161b24' : '#ffffff', color: dark ? '#e6e9ef' : '#0f172a',
  border: `1px solid ${dark ? 'rgba(255,255,255,.1)' : 'rgba(15,23,42,.08)'}`,
  boxShadow: dark ? '0 6px 18px rgba(0,0,0,.45)' : '0 6px 18px rgba(15,23,42,.12)',
  font: '500 11px Inter, ui-sans-serif, system-ui, sans-serif', whiteSpace: 'nowrap',
  transform: 'translate(-50%, calc(-100% - 6px))', pointerEvents: 'none', userSelect: 'none',
});
const chipStyle = (on: boolean, dark: boolean): CSSProperties => ({
  padding: '1px 6px', borderRadius: 999, fontWeight: 650, fontSize: 10.5, letterSpacing: '.01em',
  background: on ? ACCENT : dark ? 'rgba(255,255,255,.1)' : '#eef1f5', color: on ? '#fff' : 'inherit',
});
const tagStyle = (color: string, dark: boolean): CSSProperties => ({
  font: '600 11px Inter, ui-sans-serif, system-ui, sans-serif', color, background: dark ? '#161b24' : '#ffffff',
  padding: '1px 6px', borderRadius: 999, whiteSpace: 'nowrap', pointerEvents: 'none', userSelect: 'none',
  boxShadow: dark ? '0 2px 8px rgba(0,0,0,.4)' : '0 2px 8px rgba(15,23,42,.12)',
});

/** Small floating name tag above a hovered or selected item. */
function Pill({ item, selected, dark }: { item: Item; selected: boolean; dark: boolean }) {
  return (
    <Html position={[item.position.x, item.elevation + item.size.h + 0.12, item.position.y]} zIndexRange={[8, 0]} style={{ pointerEvents: 'none' }}>
      <div style={pillStyle(dark)}>
        <span style={chipStyle(selected, dark)}>{item.label}</span>
        <span>{item.name}</span>
      </div>
    </Html>
  );
}

/** Label painted flat on top of the item, for the plan view. */
function FlatLabel({ item, dark }: { item: Item; dark: boolean }) {
  const size = Math.min(0.26, Math.max(0.12, Math.min(item.size.w, item.size.d) * 0.3));
  return (
    <Text position={[item.position.x, item.elevation + item.size.h + 0.03, item.position.y]} rotation={[-Math.PI / 2, 0, 0]}
      fontSize={size} color={dark ? '#e6e9ef' : '#1e293b'} outlineWidth={size * 0.12} outlineColor={dark ? '#0f1218' : '#ffffff'}
      anchorX="center" anchorY="middle" renderOrder={7} material-toneMapped={false}>
      {item.label}
    </Text>
  );
}

function FloorTag({ at, text, color, dark }: { at: Vec2; text: string; color: string; dark: boolean }) {
  return (
    <Html position={[at.x, 0.1, at.y]} center zIndexRange={[8, 0]} style={{ pointerEvents: 'none' }}>
      <div style={tagStyle(color, dark)}>{text}</div>
    </Html>
  );
}

export default function Overlays() {
  const project = useStore(s => s.project);
  const selection = useStore(s => s.selection);
  const hover = useStore(s => s.hover);
  const xray = useStore(s => s.xray);
  const view = useStore(s => s.view);
  const dark = useStore(s => s.theme === 'dark');
  const dragging = useStore(s => s.gestureBase !== null);
  const { conflicts } = useAnalysis();
  const plan = view === 'plan';

  const byId = useMemo(() => new Map(project.items.map(i => [i.id, i])), [project.items]);
  const sel = useMemo(() => selection.map(id => byId.get(id)).filter(Boolean) as Item[], [selection, byId]);

  const pills = useMemo(() => {
    const out: { item: Item; selected: boolean }[] = [];
    if (sel.length <= MAX_PILLS) for (const i of sel) out.push({ item: i, selected: true });
    const h = hover ? byId.get(hover) : undefined;
    if (h && !selection.includes(h.id)) out.push({ item: h, selected: false });
    return out;
  }, [sel, hover, byId, selection]);

  const selSegs = useMemo(() => outlineSegs(sel.map(i => footprint(i)), 0.02), [sel]);

  // Live gaps around a single selected item. While it is being dragged the drag feedback shows them instead.
  const gaps = useMemo(() => (sel.length === 1 && !dragging ? nearestGaps(project, sel[0].id) : []), [project, sel, dragging]);
  const gapSegs = useMemo(() => {
    const ok: number[] = [], bad: number[] = [];
    for (const g of gaps) (g.distance < 0.6 ? bad : ok).push(...dimSegs(g.from, g.to, 0.1));
    return { ok, bad };
  }, [gaps]);

  const glows = useMemo(() => {
    const err = new Set<string>(), warn = new Set<string>();
    for (const c of conflicts) for (const id of c.ids) (c.severity === 'error' ? err : warn).add(id);
    warn.forEach(id => { if (err.has(id)) warn.delete(id); });
    const mk = (s: Set<string>) => [...s].map(id => byId.get(id)).filter((i): i is Item => !!i);
    return { err: mk(err), warn: mk(warn) };
  }, [conflicts, byId]);

  // Corridors only speak up when they are too narrow.
  const narrow = useMemo(() => project.zones.filter(z => z.kind === 'corridor').flatMap(z => {
    const r = corridorWidth(project, z);
    if (!r || !isFinite(r.min) || r.ok) return [];
    const b = bounds(z.polygon);
    const alongX = b.x1 - b.x0 >= b.y1 - b.y0;
    const d = alongX ? { x: 0, y: 1 } : { x: 1, y: 0 }, h = r.min / 2;
    const a = { x: r.at.x - d.x * h, y: r.at.y - d.y * h }, c = { x: r.at.x + d.x * h, y: r.at.y + d.y * h };
    return [{ id: z.id, segs: dimSegs(a, c, 0.1, 0.14), at: r.at, text: `${fmtM(r.min)} clear · needs ${fmtM(r.required)}` }];
  }), [project]);
  const narrowSegs = useMemo(() => narrow.flatMap(n => n.segs), [narrow]);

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
      {plan && project.items.map(i => <FlatLabel key={i.id} item={i} dark={dark} />)}
      {view !== 'walk' && pills.map(p => <Pill key={p.item.id} item={p.item} selected={p.selected} dark={dark} />)}

      <Lines segs={selSegs} color={ACCENT} opacity={0.75} onTop />
      {gaps.length > 0 && (
        <>
          <Lines segs={gapSegs.ok} color={ACCENT} onTop />
          <Lines segs={gapSegs.bad} color={RED} onTop />
          {gaps.map((g, k) => (
            <FloorTag key={k} at={{ x: (g.from.x + g.to.x) / 2, y: (g.from.y + g.to.y) / 2 }}
              text={fmtM(g.distance)} color={g.distance < 0.6 ? RED : ACCENT} dark={dark} />
          ))}
        </>
      )}

      {glows.err.map(i => <Glow key={'e' + i.id} item={i} color={RED} opacity={dark ? 0.6 : 0.5} />)}
      {glows.warn.map(i => <Glow key={'w' + i.id} item={i} color={AMBER} opacity={dark ? 0.5 : 0.42} />)}
      {conflicts.map(c => <SpotGlow key={c.id} at={c.at} color={c.severity === 'error' ? RED : AMBER} />)}

      <Lines segs={narrowSegs} color={RED} onTop />
      {narrow.map(n => <FloorTag key={n.id} at={{ x: n.at.x, y: n.at.y }} text={n.text} color={RED} dark={dark} />)}

      {xr && (
        <>
          {xr.zones.map((z, k) => <Fill key={k} poly={z} color={ACCENT} opacity={0.12} y={0.03} />)}
          <Lines segs={xr.hatch} color={ACCENT} opacity={0.35} />
          <Lines segs={xr.segs} color={ACCENT} opacity={0.8} />
          {xr.circles.map((c, k) => (
            <mesh key={k} position={[c.c.x, 0.035, c.c.y]} rotation-x={-Math.PI / 2} renderOrder={1} raycast={noRaycast}>
              <circleGeometry args={[c.r, 48]} />
              <meshBasicMaterial color={AMBER} transparent opacity={0.12} depthWrite={false} toneMapped={false} />
            </mesh>
          ))}
          <Lines segs={xr.reach} color={AMBER} opacity={0.9} />
        </>
      )}
    </group>
  );
}
