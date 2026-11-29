import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactElement } from 'react';
import { ArrowUpLeft, Map as MapIcon, Minus } from 'lucide-react';
import { useStore } from '../core/store';
import type { Item, Project, Vec2 } from '../core/types';
import { footprint } from '../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { getCameraPose, type CameraPose } from '../render/scene/pose';
import { useElevation } from '../render/scene/elevation';
import { useMapState } from '../render/env/frame';
import s from './MiniMap.module.css';

const W = 160, H = 110;
const PREF = 'sveaflow.minimap';
const DEG = Math.PI / 180;
// Plan and elevations report distance for a 12° lens; the 3D view uses 40°.
const LENS = Math.tan(6 * DEG) / Math.tan(20 * DEG);
const LINE: Record<string, number> = { road: 1, taxiway: 1, runway: 1, walkway: 1 };
const AREA: Record<string, number> = { yard: 1, apron: 1, parking: 1, lawn: 1 };

type Box = [number, number, number, number];
const pts = (vs: Vec2[]) => vs.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');

function readPref(): boolean {
  try { return localStorage.getItem(PREF) !== 'closed'; } catch { return true; }
}
function writePref(open: boolean) {
  try { localStorage.setItem(PREF, open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
}

// Items keep their shape and element while unchanged, so an edit or drag among thousands redraws only what moved.
type ItemShape = { id: string; color: string; p: string };
const shapeOf = new WeakMap<Item, ItemShape>();
const itemShape = (i: Item): ItemShape => {
  let sh = shapeOf.get(i);
  if (!sh) shapeOf.set(i, (sh = { id: i.id, color: i.color ?? '#94a3b8', p: pts(footprint(i)) }));
  return sh;
};
const polygonOf = new WeakMap<ItemShape, ReactElement>();
const itemPolygon = (i: ItemShape): ReactElement => {
  let el = polygonOf.get(i);
  if (!el) polygonOf.set(i, (el = <polygon key={i.id} className={s.item} points={i.p} fill={i.color} />));
  return el;
};

function grow(b: Box, vs: Vec2[]) {
  for (const v of vs) { b[0] = Math.min(b[0], v.x); b[1] = Math.min(b[1], v.y); b[2] = Math.max(b[2], v.x); b[3] = Math.max(b[3], v.y); }
}

/** What the map draws for the level in view: the compound on the site, the active hall inside a building. */
function useShapes(p: Project, site: boolean) {
  const buildings = useMemo(() => (site ? resolvedBuildings(p) : []), [site, p]);
  return useMemo(() => {
    if (site && p.site) {
      const S = p.site;
      const areas = S.elements.filter(e => AREA[e.kind] && e.polygon && e.polygon.length > 2).map(e => ({ id: e.id, kind: e.kind, p: pts(e.polygon!) }));
      const lines = S.elements.filter(e => LINE[e.kind] && e.path && e.path.length > 1).map(e => ({ id: e.id, kind: e.kind, w: e.width ?? 4, p: pts(e.path!) }));
      const blds = buildings.map(b => ({ id: b.id, color: b.color, active: b.id === p.activeBuildingId, poly: buildingFootprint(b) }));
      // Big compounds (airfields) are framed around what is built, not the empty field.
      let box: Box = [0, 0, S.width, S.depth];
      if (Math.max(S.width, S.depth) > 500) {
        box = [Infinity, Infinity, -Infinity, -Infinity];
        blds.forEach(b => grow(box, b.poly));
        S.elements.forEach(e => grow(box, e.polygon ?? e.path ?? []));
        if (!Number.isFinite(box[0])) box = [0, 0, S.width, S.depth];
      }
      return { kind: 'site' as const, box, areas, lines, blds: blds.map(b => ({ ...b, p: pts(b.poly) })), ground: [0, 0, S.width, S.depth] as Box };
    }
    const items = p.items.map(itemShape);
    const zones = p.zones.filter(z => z.polygon.length > 2).map(z => ({ id: z.id, p: pts(z.polygon) }));
    const walls = p.hall.walls.map(w => ({ id: w.id, w: Math.max(0.15, w.thickness), a: w.a, b: w.b }));
    return { kind: 'hall' as const, box: [0, 0, p.hall.width, p.hall.depth] as Box, items, zones, walls };
  }, [site, p.site, p.items, p.zones, p.hall, p.activeBuildingId, buildings]);
}

interface View { tgt: [number, number]; poly: [number, number][] }

/** The patch of ground the camera sees (stage area right of the sidebar), on the plan. */
function viewPatch(pose: CameraPose, fovDeg: number, reach: number): View {
  const [px, py, pz] = pose.position, [tx, ty, tz] = pose.target;
  let fx = tx - px, fy = ty - py, fz = tz - pz;
  const dist = Math.hypot(fx, fy, fz) || 1;
  fx /= dist; fy /= dist; fz /= dist;
  // right = forward × up, up' = right × forward
  let rx = -fz, rz = fx;
  const rl = Math.hypot(rx, rz);
  if (rl < 1e-9) { rx = 1; rz = 0; } else { rx /= rl; rz /= rl; }
  const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
  const vw = window.innerWidth, vh = window.innerHeight;
  const side = vw < 760 ? 0 : parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 280;
  const tv = Math.tan((fovDeg / 2) * DEG), th = tv * Math.max(0.3, (vw - side) / Math.max(1, vh));
  const far = Math.max(reach, dist * 2.5);
  const poly: [number, number][] = [];
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const dx = fx + rx * sx * th + ux * sy * tv, dy = fy + uy * sy * tv, dz = fz + rz * sx * th + uz * sy * tv;
    let k = dy < -1e-6 ? -py / dy : Infinity;
    const len = Math.hypot(dx, dz) || 1;
    if (k * len > far) k = far / len;
    poly.push([px + dx * k, pz + dz * k]);
  }
  return { tgt: [tx, tz], poly };
}

/** Compact overview of the site or the active hall, with the camera's view on it. Click to glide there. */
export default function MiniMap() {
  const view = useStore(st => st.view);
  const started = useStore(st => st.started);
  const [open, setOpen] = useState(readPref);
  const raised = useMapState(st => view === 'site' && st.tiles > 0); // keep the map credit readable
  const shown = started && (view === 'site' || view === 'plan' || view === 'orbit');
  if (!shown) return null;
  const toggle = (v: boolean) => { setOpen(v); writePref(v); };
  if (!open) {
    return (
      <button type="button" className={s.pip} data-chrome data-raised={raised || undefined} onClick={() => toggle(true)} title="Show map" aria-label="Show map">
        <MapIcon size={14} aria-hidden />
      </button>
    );
  }
  return <Card site={view === 'site'} raised={raised} onCollapse={() => toggle(false)} />;
}

function Card({ site, raised, onCollapse }: { site: boolean; raised: boolean; onCollapse: () => void }) {
  const project = useStore(st => st.project);
  const shapes = useShapes(project, site);
  const svg = useRef<SVGSVGElement>(null);
  const patch = useRef<SVGPolygonElement>(null);
  const dot = useRef<SVGCircleElement>(null);

  const [x0, y0, x1, y1] = shapes.box;
  const pad = Math.max(x1 - x0, y1 - y0) * 0.06 + (site ? 2 : 0.6);
  const vb: Box = [x0 - pad, y0 - pad, x1 - x0 + pad * 2, y1 - y0 + pad * 2];
  const upx = Math.max(vb[2] / W, vb[3] / H); // metres per screen pixel

  // Follow the camera every frame; ease toward each new pose so glides read as motion, not jumps.
  useEffect(() => {
    let raf = 0, last = '', prev = performance.now();
    let disp: CameraPose | null = null;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const goal = getCameraPose();
      const st = useStore.getState(), look = useElevation.getState().look;
      const flat = st.view === 'plan' || look !== 'persp';
      const k = disp ? 1 - Math.exp(-(now - prev) / 70) : 1;
      prev = now;
      const mix = (a: number[], b: number[]) => a.map((v, i) => v + (b[i] - v) * k) as [number, number, number];
      disp = disp ? { position: mix(disp.position, goal.position), target: mix(disp.target, goal.target) } : goal;
      const fov = flat ? 12 : st.view === 'site' ? 30 : 40;
      const v = viewPatch(disp, fov, Math.max(vb[2], vb[3]) * 1.5);
      const key = v.poly.map(q => `${q[0].toFixed(2)},${q[1].toFixed(2)}`).join(' ');
      if (key === last) return;
      last = key;
      patch.current?.setAttribute('points', key);
      dot.current?.setAttribute('cx', v.tgt[0].toFixed(2));
      dot.current?.setAttribute('cy', v.tgt[1].toFixed(2));
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [vb[2], vb[3]]);

  const glide = (e: MouseEvent<SVGSVGElement>) => {
    const ctm = svg.current?.getScreenCTM();
    if (!ctm) return;
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    const x = Math.min(x1, Math.max(x0, q.x)), y = Math.min(y1, Math.max(y0, q.y));
    const st = useStore.getState(), cur = getCameraPose();
    const [px, py, pz] = cur.position, [tx, ty, tz] = cur.target;
    let off: [number, number, number] = [px - tx, py - ty, pz - tz];
    if (st.view === 'orbit' && useElevation.getState().look !== 'persp') {
      // From a flat elevation, arrive in 3D at a comparable distance, a little above the horizon.
      const r = Math.hypot(...off) * LENS, th = Math.atan2(off[0], off[2]), ph = 1.2;
      off = [r * Math.sin(ph) * Math.sin(th), r * Math.cos(ph), r * Math.sin(ph) * Math.cos(th)];
    }
    st.set({ focus: { kind: 'pose', pose: { target: [x, ty, y], position: [x + off[0], ty + off[1], y + off[2]] }, t: Date.now() } });
  };

  const toSite = () => {
    const st = useStore.getState();
    st.set({ view: 'site', placing: null, focus: { kind: 'building', id: st.project.activeBuildingId, t: Date.now() } });
  };

  return (
    <section className={s.card} data-chrome data-raised={raised || undefined} aria-label="Map">
      <svg ref={svg} className={s.map} viewBox={vb.map(n => n.toFixed(2)).join(' ')} preserveAspectRatio="xMidYMid meet"
        onClick={glide} role="img" aria-label={site ? 'Site map' : 'Hall map'}>
        <title>Go here</title>
        {shapes.kind === 'site' ? (
          <>
            <rect className={s.ground} x={shapes.ground[0]} y={shapes.ground[1]} width={shapes.ground[2]} height={shapes.ground[3]} />
            {shapes.areas.map(a => <polygon key={a.id} className={a.kind === 'lawn' ? s.lawn : s.paved} points={a.p} />)}
            {shapes.lines.map(l => <polyline key={l.id} className={s.road} points={l.p} strokeWidth={Math.max(l.w, upx * 1.2)} />)}
            {shapes.blds.map(b => (
              <polygon key={b.id} className={b.active ? `${s.bld} ${s.active}` : s.bld} points={b.p} fill={b.color} />
            ))}
          </>
        ) : (
          <>
            <rect className={s.floor} x={0} y={0} width={shapes.box[2]} height={shapes.box[3]} />
            {shapes.zones.map(z => <polygon key={z.id} className={s.zone} points={z.p} />)}
            {shapes.walls.map(w => <line key={w.id} className={s.wall} x1={w.a.x} y1={w.a.y} x2={w.b.x} y2={w.b.y} strokeWidth={Math.max(w.w, upx * 1.4)} />)}
            {shapes.items.map(itemPolygon)}
          </>
        )}
        <polygon ref={patch} className={s.patch} points="" />
        <circle ref={dot} className={s.dot} r={upx * 2.6} strokeWidth={upx * 1.4} />
      </svg>
      {!site && (
        <button type="button" className={s.site} onClick={toSite} title="Back to site">
          <ArrowUpLeft size={11} strokeWidth={2.2} aria-hidden /> Site
        </button>
      )}
      <button type="button" className={s.fold} onClick={onCollapse} title="Hide map" aria-label="Hide map">
        <Minus size={12} strokeWidth={2.2} aria-hidden />
      </button>
    </section>
  );
}
