import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { Billboard, Html, Text } from '@react-three/drei';
import { useStore } from '../core/store';
import { footprint, bounds, rad, toPlan } from '../core/geometry';
import { activeDeck, deckFrame, elevationFor } from '../core/levels';
import type { Hall, Item, Vec2, Zone } from '../core/types';
import { patchLookFlat } from './look/patchLook';
import { useLens } from './look/lensStore';
import { zoneNameRect } from './scene/Zones';
import { useAnalysis } from '../analysis/useAnalysis';
import { allStatuses, clearanceSides, corridorStretches, sizeClass, REASON_ICON, REASON_LABEL, STATUS_COLOR, type ItemStatus, type Status } from '../analysis/status';
import { stationLoad } from '../analysis/station';
import { DoorOpen, Hand, Layers, MoveHorizontal, SquareDashed } from 'lucide-react';
import DimsLayer from './dims/DimsLayer';

/** The reason glyphs by name (importing lucide's whole `icons` map would ship every icon). */
const icons = { DoorOpen, Hand, Layers, MoveHorizontal, SquareDashed };

// Categorical overlays: colour and shape say ok / tight / blocked. No numbers in the default view.

const ACCENT = '#0b5fff';
const MAX_PILLS = 4;
const MAX_BANDS = 12;     // selected items that show their access zone
const noRaycast = () => {};
const NO_LABELS: PlanLabel[] = [];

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

function Lines({ segs, color, opacity = 1, onTop = false, lens = false }: { segs: number[]; color: string; opacity?: number; onTop?: boolean; lens?: boolean }) {
  const g = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(segs), 3));
    return geo;
  }, [segs]);
  useEffect(() => () => g.dispose(), [g]);
  if (!segs.length) return null;
  return (
    <lineSegments geometry={g} renderOrder={onTop ? 10 : 4} raycast={noRaycast}>
      <lineBasicMaterial color={color} transparent opacity={opacity} depthTest={!onTop} depthWrite={false} toneMapped={false}
        ref={(m: THREE.LineBasicMaterial | null) => { if (m && lens) patchLookFlat(m); }} />
    </lineSegments>
  );
}

/** Flat triangles on the floor, one draw call per colour. */
function Tris({ pos, color, opacity, order }: { pos: number[]; color: string; opacity: number; order: number }) {
  const g = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    return geo;
  }, [pos]);
  useEffect(() => () => g.dispose(), [g]);
  if (!pos.length) return null;
  return (
    <mesh geometry={g} renderOrder={order} raycast={noRaycast}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} side={THREE.DoubleSide} toneMapped={false}
        polygonOffset polygonOffsetFactor={-4} polygonOffsetUnits={-4} />
    </mesh>
  );
}

function fanTris(poly: Vec2[], y: number, out: number[]) {
  for (let i = 1; i < poly.length - 1; i++) out.push(poly[0].x, y, poly[0].y, poly[i].x, y, poly[i].y, poly[i + 1].x, y, poly[i + 1].y);
}

// ---------------------------------------------------------------- halo

const HALO_Y = 0.02;
/**
 * Ring profile outward from the footprint edge: [pad m, corner radius m, alpha].
 * A faint wash hugging the item, then a crisp 5 cm line with a hard edge (no soft falloff).
 */
const HALO: [number, number, number][] = [[0, 0.02, 0.14], [0.1, 0.1, 0.14], [0.1, 0.1, 1], [0.15, 0.15, 1]];

/** Ring triangles (positions, vertex colours) of one item, kept while the item object is unchanged. */
const haloParts = new WeakMap<Item, { pos: Float32Array; col: Float32Array }>();
function haloOf(it: Item) {
  let h = haloParts.get(it);
  if (h) return h;
  const pos: number[] = [], col: number[] = [];
  const rings = HALO.map(([pad, r, a]) => ({
    pts: roundRect(0, 0, it.size.w + pad * 2, it.size.d + pad * 2, r, 4).map(v => toPlan(it, v.x, v.y)), a,
  }));
  for (let k = 0; k + 1 < rings.length; k++) {
    const A = rings[k], B = rings[k + 1], n = A.pts.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = A.pts[i], b = A.pts[j], c = B.pts[j], d = B.pts[i];
      pos.push(a.x, HALO_Y, a.y, b.x, HALO_Y, b.y, c.x, HALO_Y, c.y, a.x, HALO_Y, a.y, c.x, HALO_Y, c.y, d.x, HALO_Y, d.y);
      col.push(1, 1, 1, A.a, 1, 1, 1, A.a, 1, 1, 1, B.a, 1, 1, 1, A.a, 1, 1, 1, B.a, 1, 1, 1, B.a);
    }
  }
  h = { pos: new Float32Array(pos), col: new Float32Array(col) };
  haloParts.set(it, h);
  return h;
}

/** Soft rounded ring hugging each footprint, alpha in the vertex colours; one mesh per status. */
function haloGeometry(items: Item[]) {
  const parts = items.map(haloOf);
  const pos = new Float32Array(parts.reduce((n, p) => n + p.pos.length, 0));
  const col = new Float32Array(parts.reduce((n, p) => n + p.col.length, 0));
  let a = 0, b = 0;
  for (const p of parts) { pos.set(p.pos, a); col.set(p.col, b); a += p.pos.length; b += p.col.length; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  haloBounds(g, items);
  return g;
}
const tmpA = new THREE.Vector3();

/** Bounding sphere of the halos from the footprints, not by walking every ring vertex. */
function haloBounds(g: THREE.BufferGeometry, items: Item[]) {
  const box = new THREE.Box3();
  for (const it of items) {
    const r = Math.hypot(it.size.w, it.size.d) / 2 + HALO[HALO.length - 1][0];
    box.expandByPoint(tmpA.set(it.position.x - r, HALO_Y, it.position.y - r)).expandByPoint(tmpA.set(it.position.x + r, HALO_Y, it.position.y + r));
  }
  g.boundingSphere = box.isEmpty() ? new THREE.Sphere() : box.getBoundingSphere(new THREE.Sphere());
}

function Halos({ items, color, opacity }: { items: Item[]; color: string; opacity: number }) {
  // Every item's rings have the same vertex count, so when the list keeps its length (a drag, a status that holds)
  // only the slots of items that changed are rewritten and uploaded.
  const last = useRef<{ items: Item[]; g: THREE.BufferGeometry } | null>(null);
  const g = useMemo(() => {
    const prev = last.current;
    if (prev && prev.items.length === items.length && items.length) {
      const pos = prev.g.getAttribute('position') as THREE.BufferAttribute;
      const per = pos.array.length / items.length;
      items.forEach((it, k) => {
        if (it === prev.items[k]) return;
        (pos.array as Float32Array).set(haloOf(it).pos, k * per);
        pos.addUpdateRange(k * per, per);
      });
      pos.needsUpdate = true;
      haloBounds(prev.g, items);
      last.current = { items, g: prev.g };
      return prev.g;
    }
    const geo = haloGeometry(items);
    last.current = { items, g: geo };
    return geo;
  }, [items]);
  useEffect(() => () => g.dispose(), [g]);
  if (!items.length) return null;
  return (
    <mesh geometry={g} renderOrder={5} raycast={noRaycast}>
      <meshBasicMaterial color={color} vertexColors transparent opacity={opacity} depthWrite={false} side={THREE.DoubleSide}
        toneMapped={false} polygonOffset polygonOffsetFactor={-4} polygonOffsetUnits={-4} />
    </mesh>
  );
}

// ---------------------------------------------------------------- status badge

const tmpV = new THREE.Vector3();
const BADGE_PX = 10; // disc radius in screen pixels

/** Billboard disc with a cross (blocked) or an exclamation mark (tight), kept at a steady screen size. */
export function StatusMark({ position, status, dark }: { position: [number, number, number]; status: Exclude<Status, 'ok'>; dark: boolean }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ camera, size }) => {
    const g = ref.current;
    if (!g) return;
    let wpp: number;
    const o = camera as THREE.OrthographicCamera;
    if (o.isOrthographicCamera) wpp = (o.top - o.bottom) / o.zoom / size.height;
    else {
      const pc = camera as THREE.PerspectiveCamera;
      wpp = (2 * pc.position.distanceTo(g.getWorldPosition(tmpV)) * Math.tan(rad(pc.fov) / 2)) / size.height;
    }
    g.scale.setScalar(wpp * BADGE_PX);
  });
  const mat = (color: string) => (
    <meshBasicMaterial color={color} depthTest={false} depthWrite={false} transparent toneMapped={false} />
  );
  return (
    <Billboard position={position}>
      <group ref={ref}>
        <mesh renderOrder={30} raycast={noRaycast}><circleGeometry args={[1.22, 28]} />{mat(dark ? '#161b24' : '#ffffff')}</mesh>
        <mesh renderOrder={31} raycast={noRaycast}><circleGeometry args={[1, 28]} />{mat(STATUS_COLOR[status])}</mesh>
        {status === 'blocked' ? (
          <>
            <mesh renderOrder={32} rotation-z={Math.PI / 4} raycast={noRaycast}><planeGeometry args={[1.15, 0.26]} />{mat('#ffffff')}</mesh>
            <mesh renderOrder={32} rotation-z={-Math.PI / 4} raycast={noRaycast}><planeGeometry args={[1.15, 0.26]} />{mat('#ffffff')}</mesh>
          </>
        ) : (
          <>
            <mesh renderOrder={32} position-y={0.17} raycast={noRaycast}><planeGeometry args={[0.26, 0.82]} />{mat('#ffffff')}</mesh>
            <mesh renderOrder={32} position-y={-0.5} raycast={noRaycast}><circleGeometry args={[0.15, 12]} />{mat('#ffffff')}</mesh>
          </>
        )}
      </group>
    </Billboard>
  );
}

/** Status mark of an item: beside it at mid-height, so the floating name tag above it never covers the mark. */
function Badge({ item, status, dark }: { item: Item; status: Exclude<Status, 'ok'>; dark: boolean }) {
  const b = bounds(footprint(item));
  return <StatusMark position={[b.x1 + 0.2, item.elevation + item.size.h * 0.55, (b.y0 + b.y1) / 2]} status={status} dark={dark} />;
}

/* Plan labels: solid pills sized in screen pixels, placed outside small footprints with a greedy collision pass. */
const LBL = { font: 10.5, h: 16, padX: 6, gap: 3, line: 1, inset: 3 };
const MIN_AREA = 0.5;    // m2; smaller items are labelled only on hover or selection
type Rect = { x0: number; y0: number; x1: number; y1: number };
interface PlanLabel { id: string; text: string; x: number; y: number; w: number; h: number }

let measureCtx: CanvasRenderingContext2D | null | undefined;
const widthCache = new Map<string, number>();
function textPx(s: string) {
  let v = widthCache.get(s);
  if (v === undefined) {
    if (measureCtx === undefined) measureCtx = document.createElement('canvas').getContext('2d');
    if (measureCtx) {
      measureCtx.font = `500 ${LBL.font}px Inter, Roboto, ui-sans-serif, system-ui, sans-serif`;
      v = measureCtx.measureText(s).width;
    } else v = s.length * LBL.font * 0.62;
    widthCache.set(s, v);
  }
  return v;
}

const hits = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** mpp = plan metres per screen pixel. Larger items claim their spot first; small ones try N, S, E, W. */
function layoutLabels(items: Item[], zones: Zone[], hall: Hall, mpp: number): PlanLabel[] {
  const boxes = items.map(item => ({ item, b: bounds(footprint(item)) }));
  const soft = zones.map(z => zoneNameRect(z, items)).filter((r): r is Rect => !!r);
  const H = LBL.h * mpp, gap = LBL.gap * mpp, inset = LBL.inset * mpp;
  const placed: Rect[] = [], out: PlanLabel[] = [];
  const area = (i: Item) => i.size.w * i.size.d;
  const order = boxes.filter(o => area(o.item) >= MIN_AREA).sort((a, b) => area(b.item) - area(a.item));
  for (const o of order) {
    const { b } = o;
    const W = (textPx(o.item.label) + LBL.padX * 2) * mpp;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const cands: [number, number][] = [];
    if (b.x1 - b.x0 >= W + inset * 2 && b.y1 - b.y0 >= H + inset * 2) cands.push([cx, cy]);
    cands.push([cx, b.y0 - gap - H / 2], [cx, b.y1 + gap + H / 2], [b.x1 + gap + W / 2, cy], [b.x0 - gap - W / 2, cy]);
    let best: Rect | null = null, bestCost = Infinity;
    for (let k = 0; k < cands.length; k++) {
      const [x, y] = cands[k];
      const r = { x0: x - W / 2, y0: y - H / 2, x1: x + W / 2, y1: y + H / 2 };
      if (placed.some(p => hits(r, p))) continue;
      let cost = k * 0.02;
      for (const q of boxes) if (q !== o) cost += overlap(r, q.b) / (W * H);
      for (const z of soft) cost += (0.6 * overlap(r, z)) / (W * H);
      if (r.x0 < 0 || r.y0 < 0 || r.x1 > hall.width || r.y1 > hall.depth) cost += 1;
      if (cost < bestCost) { bestCost = cost; best = r; }
    }
    if (!best) continue;
    const r: Rect = best;
    placed.push({ x0: r.x0 - mpp * 2, y0: r.y0 - mpp * 2, x1: r.x1 + mpp * 2, y1: r.y1 + mpp * 2 });
    out.push({ id: o.item.id, text: o.item.label, x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, w: W, h: H });
  }
  return out;
}

/** Rounded-rect outline as a closed polygon (radius clamped to half the height). */
function roundRect(cx: number, cy: number, w: number, h: number, r: number, seg = 5): Vec2[] {
  r = Math.max(0, Math.min(r, h / 2, w / 2));
  const pts: Vec2[] = [];
  const corners: [number, number, number][] = [
    [cx + w / 2 - r, cy - h / 2 + r, -Math.PI / 2], [cx + w / 2 - r, cy + h / 2 - r, 0],
    [cx - w / 2 + r, cy + h / 2 - r, Math.PI / 2], [cx - w / 2 + r, cy - h / 2 + r, Math.PI],
  ];
  for (const [x, y, a0] of corners) for (let k = 0; k <= seg; k++) {
    const a = a0 + (k / seg) * (Math.PI / 2);
    pts.push({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r });
  }
  return pts;
}

const LABEL_Y = 0.06;
const tmpColor = new THREE.Color();

/** All plan pills: one merged background mesh (hairline + fill via vertex colours) and a text per label. */
function PlanLabels({ labels, mpp, dark }: { labels: PlanLabel[]; mpp: number; dark: boolean }) {
  const blueprint = useLens(s => s.lens) === 'blueprint';
  const geo = useMemo(() => {
    const pos: number[] = [], col: number[] = [];
    const push = (poly: Vec2[], c: string) => {
      const n0 = pos.length;
      fanTris(poly, LABEL_Y, pos);
      tmpColor.set(c);
      for (let k = n0; k < pos.length; k += 3) col.push(tmpColor.r, tmpColor.g, tmpColor.b);
    };
    const line = LBL.line * mpp;
    for (const l of labels) {
      push(roundRect(l.x, l.y, l.w, l.h, l.h / 2), dark ? '#3a4252' : '#c3cad5');
      push(roundRect(l.x, l.y, l.w - line * 2, l.h - line * 2, l.h / 2 - line), dark ? '#1a202b' : '#ffffff');
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return g;
  }, [labels, mpp, dark]);
  useEffect(() => () => geo.dispose(), [geo]);
  if (!labels.length) return null;
  return (
    <group>
      <mesh geometry={geo} renderOrder={20} raycast={noRaycast}>
        <meshBasicMaterial vertexColors transparent depthTest={false} depthWrite={false} side={THREE.DoubleSide} toneMapped={false}
          ref={(m: THREE.MeshBasicMaterial | null) => { if (m) patchLookFlat(m); }} />
      </mesh>
      {labels.map(l => (
        <Text key={l.id} position={[l.x, LABEL_Y + 0.01, l.y + mpp * 0.5]} rotation={[-Math.PI / 2, 0, 0]} scale={mpp} fontSize={LBL.font}
          color={blueprint ? '#0d1f3c' : dark ? '#e6e9ef' : '#0f172a'} anchorX="center" anchorY="middle" renderOrder={21} raycast={noRaycast}
          material-depthTest={false} material-depthWrite={false} material-toneMapped={false}>
          {l.text}
        </Text>
      ))}
    </group>
  );
}

export const pillStyle = (dark: boolean): CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 6, padding: '3px 9px 3px 3px', borderRadius: 999,
  background: dark ? '#161b24' : '#ffffff', color: dark ? '#e6e9ef' : '#0f172a',
  border: `1px solid ${dark ? 'rgba(255,255,255,.1)' : 'rgba(15,23,42,.08)'}`,
  boxShadow: dark ? '0 6px 18px rgba(0,0,0,.45)' : '0 6px 18px rgba(15,23,42,.12)',
  fontWeight: 500, fontSize: 11, fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif', whiteSpace: 'nowrap',
  transform: 'translate(-50%, calc(-100% - 6px))', pointerEvents: 'none', userSelect: 'none',
});
const chipStyle = (on: boolean, dark: boolean): CSSProperties => ({
  padding: '1px 6px', borderRadius: 999, fontWeight: 650, fontSize: 11.5, letterSpacing: '.01em',
  background: on ? ACCENT : dark ? 'rgba(255,255,255,.1)' : '#eef1f5', color: on ? '#fff' : 'inherit',
});

/** Floating tag above a hovered or selected item: the short label, plus the name while hovered. */
function Pill({ item, selected, named, dark, plan }: { item: Item; selected: boolean; named: boolean; dark: boolean; plan: boolean }) {
  // In plan the tag sits just above the footprint's north edge; in 3D it floats over the item.
  const at: [number, number, number] = plan
    ? [item.position.x, item.elevation + item.size.h, bounds(footprint(item)).y0]
    : [item.position.x, item.elevation + item.size.h + 0.12, item.position.y];
  return (
    <Html position={at} zIndexRange={[8, 0]} style={{ pointerEvents: 'none' }}>
      {named ? (
        <div style={pillStyle(dark)}>
          <span style={chipStyle(selected, dark)}>{item.label}</span>
          <span>{item.name}</span>
        </div>
      ) : (
        <div style={{ ...pillStyle(dark), ...chipStyle(selected, dark), padding: '2px 7px' }}>{item.label}</div>
      )}
    </Html>
  );
}

// ---------------------------------------------------------------- hover peek

const PEEK_DELAY = 350;
const PEEK_WORD: Record<Status, string> = { ok: 'Ready', tight: 'Tight', blocked: 'Blocked' };

/** Compact card over an item the pointer has rested on: name, status, size class, station load. */
function HoverPeek({ item, status, dark, plan }: { item: Item; status: ItemStatus | undefined; dark: boolean; plan: boolean }) {
  const [on, setOn] = useState(false);
  useEffect(() => { const r = requestAnimationFrame(() => setOn(true)); return () => cancelAnimationFrame(r); }, []);
  const project = useStore(s => s.project);
  const load = useMemo(() => stationLoad(project, item.id), [project, item.id]);
  const st = status?.status ?? 'ok';
  const color = STATUS_COLOR[st];
  const at: [number, number, number] = plan
    ? [item.position.x, item.elevation + item.size.h, bounds(footprint(item)).y0]
    : [item.position.x, item.elevation + item.size.h + 0.12, item.position.y];
  const util = load ? Math.min(1, load.utilisation) : 0;
  const barColor = load && load.utilisation > 1 ? STATUS_COLOR.blocked : load && load.utilisation > 0.85 ? STATUS_COLOR.tight : ACCENT;
  return (
    <Html position={at} zIndexRange={[9, 0]} style={{ pointerEvents: 'none' }}>
      <div role="status" style={{
        ...pillStyle(dark), flexDirection: 'column', alignItems: 'stretch', gap: 6, padding: '8px 10px', borderRadius: 12, minWidth: 150,
        transform: 'translate(-50%, calc(-100% - 38px))', opacity: on ? 1 : 0, transition: 'opacity 120ms ease-out',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={chipStyle(false, dark)}>{item.label}</span>
          <span style={{ fontWeight: 600 }}>{item.name}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 999, background: color, color: '#fff', fontWeight: 650, fontSize: 10.5 }}>
            {PEEK_WORD[st]}
          </span>
          {(status?.reasons ?? []).map(r => {
            const Icon = icons[REASON_ICON[r]];
            return <span key={r} title={REASON_LABEL[r]} style={{ display: 'inline-flex' }}><Icon size={13} color={color} aria-label={REASON_LABEL[r]} /></span>;
          })}
          <span style={{ marginLeft: 'auto', opacity: 0.6, fontWeight: 600 }}>{sizeClass(item)}</span>
        </div>
        {load && (
          <div style={{ height: 4, borderRadius: 2, background: dark ? 'rgba(255,255,255,.12)' : '#e6eaf0', overflow: 'hidden' }} aria-label="Station load">
            <div style={{ width: `${Math.max(4, util * 100)}%`, height: '100%', background: barColor, borderRadius: 2 }} />
          </div>
        )}
      </div>
    </Html>
  );
}

type Bands = Record<Status, { fill: number[]; edge: number[] }>;
const BAND_Y = 0.03;

export default function Overlays() {
  const full = useStore(s => s.project);
  const deck = useStore(activeDeck);
  // Floor overlays speak for the deck in view: in a multi-deck building, its items, drawn on its floor.
  // Tags and badges float at each item's own height.
  const project = useMemo(() => deckFrame(full, deck), [full, deck]);
  const deckY = elevationFor(deck, full.hall);
  const selection = useStore(s => s.selection);
  const hover = useStore(s => s.hover);
  const xray = useStore(s => s.xray);
  const view = useStore(s => s.view);
  const dark = useStore(s => s.theme === 'dark');
  const { conflicts } = useAnalysis();
  const plan = view === 'plan';
  const busy = useStore(s => s.gestureBase !== null || s.placing !== null);
  const [peekId, setPeekId] = useState<string | null>(null);
  useEffect(() => {
    setPeekId(null);
    if (!hover || busy) return;
    const t = window.setTimeout(() => setPeekId(hover), PEEK_DELAY);
    return () => window.clearTimeout(t);
  }, [hover, busy]);
  const orthoLive = useThree(s => (s.camera as THREE.OrthographicCamera).isOrthographicCamera === true);

  // Plan zoom in quarter-octave steps, so pills keep a steady pixel size without re-laying out every frame.
  const [zoomStep, setZoomStep] = useState<number | null>(null);
  const zoomRef = useRef<number | null>(null);
  useFrame(({ camera }) => {
    const cam = camera as THREE.OrthographicCamera;
    if (!cam.isOrthographicCamera) return;
    const z = Math.round(Math.log2(Math.max(1e-3, cam.zoom)) * 4);
    if (z !== zoomRef.current) { zoomRef.current = z; setZoomStep(z); }
  });
  const mpp = zoomStep === null ? 0 : 1 / Math.pow(2, zoomStep / 4);
  const showLabels = plan && orthoLive && mpp > 0;
  const labels = useMemo(() => (showLabels ? layoutLabels(project.items, project.zones, project.hall, mpp) : []),
    [showLabels, project.items, project.zones, project.hall, mpp]);

  const byId = useMemo(() => new Map(full.items.map(i => [i.id, i])), [full.items]);
  const sel = useMemo(() => selection.map(id => byId.get(id)).filter(Boolean) as Item[], [selection, byId]);
  const onDeck = useMemo(() => new Map(project.items.map(i => [i.id, i])), [project.items]);
  const deckSel = useMemo(() => selection.map(id => onDeck.get(id)).filter(Boolean) as Item[], [selection, onDeck]);
  const statuses = useMemo(() => allStatuses(project, conflicts), [project, conflicts]);

  const pills = useMemo(() => {
    const out: { item: Item; selected: boolean; named: boolean }[] = [];
    if (sel.length <= MAX_PILLS) for (const i of sel) out.push({ item: i, selected: true, named: i.id === hover });
    const h = hover ? byId.get(hover) : undefined;
    if (h && !selection.includes(h.id)) out.push({ item: h, selected: false, named: true });
    return out;
  }, [sel, hover, byId, selection]);

  // The hover/selection tag replaces that item's plan pill.
  const visibleLabels = useMemo(() => {
    if (!pills.length) return labels;
    const tagged = new Set(pills.map(p => p.item.id));
    return labels.filter(l => !tagged.has(l.id));
  }, [labels, pills]);

  const selSegs = useMemo(() => outlineSegs(deckSel.map(i => footprint(i)), 0.02), [deckSel]);

  // Calm by default: only tight and blocked items get a halo.
  const halos = useMemo(() => {
    const tight: Item[] = [], blocked: Item[] = [];
    for (const it of project.items) {
      const s = statuses.get(it.id)?.status;
      if (s === 'tight') tight.push(it);
      else if (s === 'blocked') blocked.push(it);
    }
    return { tight, blocked };
  }, [project.items, statuses]);

  // Status badges only for the hovered or selected items that need attention.
  const badges = useMemo(() => {
    const ids = new Set(selection.length <= MAX_PILLS ? selection : []);
    if (hover) ids.add(hover);
    const out: { item: Item; status: Exclude<Status, 'ok'> }[] = [];
    for (const id of ids) {
      const it = byId.get(id), s = statuses.get(id)?.status;
      if (it && s && s !== 'ok') out.push({ item: it, status: s });
    }
    return out;
  }, [selection, hover, byId, statuses]);

  // Access zones: every item in X-ray, otherwise the selected (or carried) items.
  const bands = useMemo<Bands | null>(() => {
    const items = xray ? project.items : deckSel.length <= MAX_BANDS ? deckSel : [];
    if (!items.length) return null;
    const out: Bands = { ok: { fill: [], edge: [] }, tight: { fill: [], edge: [] }, blocked: { fill: [], edge: [] } };
    for (const it of items) {
      for (const s of clearanceSides(project, it)) {
        fanTris(s.poly, BAND_Y, out[s.status].fill);
        if (s.status !== 'ok') out[s.status].edge.push(...outlineSegs([s.poly], BAND_Y));
      }
    }
    return out;
  }, [xray, project, deckSel]);

  // Corridors only speak up where equipment narrows them.
  const stretches = useMemo(() => {
    const out: Record<'tight' | 'blocked', { fill: number[]; edge: number[] }> = { tight: { fill: [], edge: [] }, blocked: { fill: [], edge: [] } };
    for (const s of corridorStretches(project)) {
      if (s.status === 'ok') continue;
      fanTris(s.poly, 0.016, out[s.status].fill);
      out[s.status].edge.push(...outlineSegs([s.poly], 0.016));
    }
    return out;
  }, [project]);

  const reach = useMemo(() => {
    if (!xray) return null;
    const segs: number[] = [], circles: { c: Vec2; r: number }[] = [];
    for (const i of project.items) {
      if (!/robot/i.test(i.assetId) && !/robot/i.test(i.name)) continue;
      const r = i.size.w < 0.5 ? 0.58 : i.size.w * 2.5;
      circles.push({ c: i.position, r });
      for (let k = 0; k < 48; k++) {
        const a0 = (k / 48) * Math.PI * 2, a1 = ((k + 1) / 48) * Math.PI * 2;
        segs.push(
          i.position.x + Math.cos(a0) * r, 0.04, i.position.y + Math.sin(a0) * r,
          i.position.x + Math.cos(a1) * r, 0.04, i.position.y + Math.sin(a1) * r,
        );
      }
    }
    return { segs, circles };
  }, [xray, project.items]);

  const okFill = xray ? (dark ? 0.16 : 0.12) : dark ? 0.22 : 0.16;

  return (
    <group>
      {view !== 'walk' && pills.map(p => <Pill key={p.item.id} item={p.item} selected={p.selected} named={p.named} dark={dark} plan={plan} />)}
      {view !== 'walk' && peekId && peekId === hover && !busy && !selection.includes(peekId) && !document.body.dataset.presenting && byId.get(peekId) && (
        <HoverPeek key={peekId} item={byId.get(peekId)!} status={statuses.get(peekId)} dark={dark} plan={plan} />
      )}
      {view !== 'walk' && badges.map(b => <Badge key={b.item.id} item={b.item} status={b.status} dark={dark} />)}

      <group position-y={deckY}>
        {showLabels && <PlanLabels labels={visibleLabels} mpp={mpp} dark={dark} />}
        <DimsLayer project={project} labels={showLabels ? visibleLabels : NO_LABELS} dark={dark} />
        <Lines segs={selSegs} color={ACCENT} opacity={0.75} onTop lens />

        <Halos items={halos.tight} color={STATUS_COLOR.tight} opacity={0.95} />
        <Halos items={halos.blocked} color={STATUS_COLOR.blocked} opacity={0.95} />

        <Tris pos={stretches.tight.fill} color={STATUS_COLOR.tight} opacity={0.26} order={4} />
        <Tris pos={stretches.blocked.fill} color={STATUS_COLOR.blocked} opacity={0.3} order={4} />
        <Lines segs={stretches.tight.edge} color={STATUS_COLOR.tight} opacity={0.8} />
        <Lines segs={stretches.blocked.edge} color={STATUS_COLOR.blocked} opacity={0.85} />

        {bands && (
          <>
            <Tris pos={bands.ok.fill} color={STATUS_COLOR.ok} opacity={okFill} order={3} />
            <Tris pos={bands.tight.fill} color={STATUS_COLOR.tight} opacity={0.32} order={3} />
            <Tris pos={bands.blocked.fill} color={STATUS_COLOR.blocked} opacity={0.36} order={3} />
            <Lines segs={bands.tight.edge} color={STATUS_COLOR.tight} opacity={0.7} />
            <Lines segs={bands.blocked.edge} color={STATUS_COLOR.blocked} opacity={0.75} />
          </>
        )}

        {reach && (
          <>
            {reach.circles.map((c, k) => (
              <mesh key={k} position={[c.c.x, 0.035, c.c.y]} rotation-x={-Math.PI / 2} renderOrder={1} raycast={noRaycast}>
                <circleGeometry args={[c.r, 48]} />
                <meshBasicMaterial color={ACCENT} transparent opacity={0.08} depthWrite={false} toneMapped={false}
                  ref={(m: THREE.MeshBasicMaterial | null) => { if (m) patchLookFlat(m); }} />
              </mesh>
            ))}
            <Lines segs={reach.segs} color={ACCENT} opacity={0.7} lens />
          </>
        )}
      </group>
    </group>
  );
}
