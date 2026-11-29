import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { applyOp, useStore, uid } from '../core/store';
import type { Id, Item, Project, Vec2 } from '../core/types';
import { bounds, footprint, pointInPoly, rad, rect } from '../core/geometry';
import {
  ROW_MAX, STACK_TOL, canSupport, firstIssue, labelPrefix, moveIssues, nextLabel, placementIssues, ridersOf, rowPitch, snapBox, snapMove,
  stackMove, surfaceUnder, type Gap, type Guide, type Issue, type MoveIssues, type SnapOpts,
} from '../core/snap';
import { isSiteAsset } from '../catalog/siteCatalog';
import { activeDeck, deckFrame, elevationFor, levelOf } from '../core/levels';
import ItemModel from './ItemModel';
import DropRing from './fx/DropRing';
import { useItemFx } from './fx/useItemFx';
import { useHand } from './fx/useHand';
import { ACCENT, CarryShadow, FootPlate, RotateHint, WARN, tag, type Plate } from './fx/Hints';
import { cancelGesture, clearHand, dropFx, finishSpringBack, fx, hand, shakeFx, springBack, toast, usePlaceFx } from './fx/state';
import {
  carryRiders, commit, dropHeld, duplicateAction, pasteAction, remove as removeItems, rotatePatches, turned, useClip, withGroups,
} from '../core/actions';
import { openRadial } from '../ui/RadialMenu';
import * as sfx from '../ui/sfx';

const DRAG_PX = 3;
const Y = 0.02;
const CARRY = 0.04;
const SHAKE_MS = 320;
/** A right press shorter and stiller than this opens the radial menu; longer or moving pans the camera. */
const RIGHT_MS = 300;
/** Touch press held still this long opens the radial menu. */
const LONG_MS = 450;
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmp = new THREE.Vector3();
const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();

/** The deck placements and moves happen on (the floor in a one-deck hall) and its height. */
const deckNow = () => { const s = useStore.getState(); const k = activeDeck(s); return { k, y: elevationFor(k, s.project.hall) }; };
/** The project as the active deck sees it: its own items, heights from its floor (the project itself in a one-deck hall). */
const onDeck = (p: Project) => deckFrame(p, deckNow().k);

function itemIdOf(o: THREE.Object3D | null): Id | null {
  for (let x = o; x; x = x.parent) if (typeof x.userData?.itemId === 'string') return x.userData.itemId as Id;
  return null;
}

const hitFloor = (ray: THREE.Ray): Vec2 | null => {
  floorPlane.constant = -deckNow().y;
  return ray.intersectPlane(floorPlane, tmp) ? { x: tmp.x, y: tmp.z } : null;
};

/** What is held, so the pointer can land on a top it may rest on. */
type Holding = { size: Item['size']; exclude: Id[] } | null;
const topPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

/** Where the ray first meets the top of an item the held thing could stand on, else the floor (seen at an angle, a bench top is not where the floor is). */
function hitTop(ray: THREE.Ray, held: Holding): Vec2 | null {
  if (!held) return hitFloor(ray);
  let best: { t: number; p: Vec2 } | null = null;
  const dy = deckNow().y;
  for (const o of onDeck(useStore.getState().project).items) {
    if (held.exclude.includes(o.id) || !canSupport(o, held)) continue;
    topPlane.constant = -(dy + o.elevation + o.size.h);
    if (!ray.intersectPlane(topPlane, tmp)) continue;
    const t = tmp.distanceTo(ray.origin), p = { x: tmp.x, y: tmp.z };
    if ((!best || t < best.t) && pointInPoly(p, footprint(o))) best = { t, p };
  }
  return best?.p ?? hitFloor(ray);
}

/** The placing asset, as held. */
const heldAsset = (): Holding => { const a = useStore.getState().placing; return a && !isSiteAsset(a) ? { size: a.size, exclude: [] } : null; };
/** A single pasted item, as held; a pasted arrangement stays on the floor plane. */
const heldCopy = (): Holding => {
  const h = useClip.getState().held;
  return h?.kind === 'items' && h.items.length === 1 ? { size: h.items[0].size, exclude: [] } : null;
};
const holdsCopy = () => useClip.getState().held?.kind === 'items';
/** A single carried item, as held; a carried group stays on the floor plane. */
const heldItems = (project: Project, ids: Id[]): Holding => {
  const one = ids.length === 1 ? project.items.find(i => i.id === ids[0]) : undefined;
  return one ? { size: one.size, exclude: ids } : null;
};

const r4 = (v: number) => +v.toFixed(4);
const snapOpts = (alt: boolean): SnapOpts => (useStore.getState().snap && !alt ? {} : { grid: 0, align: false });
const angleOf = (c: Vec2, p: Vec2) => (Math.atan2(-(p.y - c.y), p.x - c.x) * 180) / Math.PI;
const norm = (deg: number) => +(((deg % 360) + 360) % 360).toFixed(3);
/** Views of the inside of the active building, where this layer is live. */
const inHall = () => { const v = useStore.getState().view; return v === 'plan' || v === 'orbit' || v === 'walk'; };
/** The hall layer handles equipment; site things are placed by the site layer. */
const holdsEquipment = () => { const p = useStore.getState().placing; return !!p && !isSiteAsset(p); };

/** Stable key of the lines a box is aligned to, so a tick plays once per new alignment. */
const guideKey = (gs: Guide[]) => gs.map(g => (Math.abs(g.a.x - g.b.x) < 1e-6 ? `x${g.a.x.toFixed(3)}` : `y${g.a.y.toFixed(3)}`)).sort().join('|');

type Drag = { cx: number; cy: number; active: boolean; shift: boolean; mod: boolean; pointerId: number } & (
  /** `dup`: Alt was held at the press, so copies of these items are carried and the originals stay. */
  | { kind: 'item'; start: Vec2; base: Project; ids: Id[]; onClick: Id[] | null; last: { p: Vec2; alt: boolean } | null; dup: Id[] | null }
  | { kind: 'box'; start: Vec2 }
  | { kind: 'rotate'; id: Id; centre: Vec2; a0: number; rot0: number }
  | { kind: 'click' }
  /** Pressed with an asset in hand: a click places one, a drag paints a row from `at` towards `last`. */
  | { kind: 'place'; at: { p: Vec2; alt: boolean } | null; last: Vec2 | null; tight: boolean }
  | { kind: 'paste' }
);
type ItemDrag = Extract<Drag, { kind: 'item' }>;
type PlaceDrag = Extract<Drag, { kind: 'place' }>;

/** One copy of a painted row. */
interface RowCopy { pos: Vec2; elev: number; bad: boolean }
interface Row { copies: RowCopy[]; rot: number; tip: Vec2; ok: number }

/** A footprint hint at height `z` (the floor, or the top the item rests on). */
type Held = Plate & { z: number };
/** A top the held items rest on. */
type Surface = Pick<Item, 'id' | 'position' | 'rotation' | 'size' | 'elevation'>;
interface Feedback { guides: Guide[]; gaps: Gap[]; plates: Held[]; surfaces: Surface[]; issue: string | null }
interface GhostState extends Feedback { pos: Vec2; rot: number; elev: number }
/** Pasted items following the pointer, each with its own fit. */
interface PasteState extends Feedback { items: Item[]; bad: boolean[]; centre: Vec2; r: number }

const loop = (poly: Vec2[], y = Y) => [...poly, poly[0]].map(p => [p.x, y, p.y] as [number, number, number]);

/** Soft outline round the top a held item will rest on. */
function SurfaceGlow({ t }: { t: Surface }) {
  return <Line points={loop(footprint(t), t.elevation + t.size.h + 0.004)} color={ACCENT} lineWidth={1.5} transparent opacity={0.7} />;
}

const issueText = (issue: Issue | null, i: MoveIssues): string | null =>
  issue === 'outside' ? 'Outside hall' : issue === 'overlap' ? 'Overlaps' : issue === 'zone' ? i.zoneName ?? 'Blocked zone' : null;

export default function Interaction({ children }: { children?: ReactNode }) {
  const get = useThree(s => s.get);
  const drag = useRef<Drag | null>(null);
  const root = useRef<THREE.Group>(null);
  const shakeRef = useRef<THREE.Group>(null);
  const lastGuides = useRef('');
  const lastSurface = useRef('');
  const lastBad = useRef(false);
  const lastAngle = useRef<number | null>(null);
  const lastPt = useRef<{ p: Vec2; alt: boolean } | null>(null);
  const [fb, setFb] = useState<Feedback | null>(null);
  const [box, setBox] = useState<{ a: Vec2; b: Vec2 } | null>(null);
  const [ghost, setGhostState] = useState<GhostState | null>(null);
  const ghostRef = useRef<GhostState | null>(null);
  const [ringHot, setRingHot] = useState(false);
  const [row, setRowState] = useState<Row | null>(null);
  const rowRef = useRef<Row | null>(null);
  const [paste, setPasteState] = useState<PasteState | null>(null);
  const pasteRef = useRef<PasteState | null>(null);
  const lastClient = useRef<{ x: number; y: number } | null>(null);
  const longPress = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The window listeners of the live drag, exactly as added, so any later render can take them off. */
  const winRef = useRef<{ move: (e: PointerEvent) => void; up: (e: PointerEvent) => void } | null>(null);

  const placingAny = useStore(s => s.placing);
  const placing = placingAny && !isSiteAsset(placingAny) ? placingAny : null;
  const view = useStore(s => s.view);
  const tool = useStore(s => s.tool);
  const hall = useStore(s => s.project.hall);
  const ringItem = useStore(s => (s.selection.length === 1 ? s.project.items.find(i => i.id === s.selection[0]) ?? null : null));
  /** Floor of the active deck, where feedback on the floor is drawn. */
  const deckY = useStore(s => elevationFor(activeDeck(s), s.project.hall));
  const clipHeld = useClip(s => s.held);
  const held = clipHeld?.kind === 'items' ? clipHeld : null;

  useItemFx(root);
  useHand(() => inHall() && useStore.getState().tool === 'select');

  const setGhost = (g: GhostState | null) => { ghostRef.current = g; setGhostState(g); };
  // The stage draws on demand: previews that mount new ghosts ask for a frame (it runs after React commits).
  const setRow = (r: Row | null) => { if (r || rowRef.current) get().invalidate(); rowRef.current = r; setRowState(r); };
  const setPaste = (g: PasteState | null) => { if (g || pasteRef.current) get().invalidate(); pasteRef.current = g; setPasteState(g); };

  const ghostItem = useMemo<Item | null>(() => placing && {
    id: '__placing', assetId: placing.id, label: '', name: placing.name, position: { x: 0, y: 0 }, rotation: 0, elevation: 0,
    size: { ...placing.size }, color: placing.color, props: {}, provenance: { ...placing.provenance },
  }, [placing]);

  // Each pasted item drawn once; the wrapper groups place them.
  const heldModels = useMemo(() => held?.items.map(i => ({ ...i, position: { x: 0, y: 0 }, rotation: 0, elevation: 0 })) ?? [], [held]);

  const setControls = (enabled: boolean) => {
    const c = get().controls as unknown as { enabled?: boolean } | null;
    if (c && 'enabled' in c) c.enabled = enabled;
  };
  const cursor = (c: string) => { get().gl.domElement.style.cursor = c; };

  const floorAt = (cx: number, cy: number, held: Holding = null): Vec2 | null => {
    const { camera, gl } = get();
    const r = gl.domElement.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    caster.setFromCamera(ndc, camera);
    return hitTop(caster.ray, held);
  };

  const tick = (guides: Guide[], surfaces: Surface[] = []) => {
    const key = guideKey(guides);
    const top = surfaces.map(x => x.id).sort().join('|');
    if ((key && key !== lastGuides.current) || (top && top !== lastSurface.current)) sfx.snap();
    lastGuides.current = key;
    lastSurface.current = top;
  };

  const updateGhost = (p: Vec2, alt: boolean) => {
    const s = useStore.getState();
    const a = s.placing;
    if (!a || isSiteAsset(a)) return;
    lastPt.current = { p, alt };
    const rot = usePlaceFx.getState().rot;
    const local = bounds(footprint({ position: { x: 0, y: 0 }, rotation: rot, size: a.size }));
    const f = onDeck(s.project);
    const r = snapBox(f, [], local, p, snapOpts(alt));
    const pos = { x: r.delta.x, y: r.delta.y };
    // Over a bench, table or cart it can stand on, the ghost lands on its top; elsewhere on the floor (of the active deck).
    const top = surfaceUnder(f, pos, a);
    const lift = top ? top.elevation + top.size.h : 0;
    const elev = +(deckNow().y + lift).toFixed(4);
    const surfaces = top ? [top] : [];
    const issues = placementIssues(f, [{ position: pos, rotation: rot, size: a.size, elevation: lift }]);
    const issue = issueText(firstIssue(issues), issues);
    tick(r.guides, surfaces);
    cursor(issue ? 'not-allowed' : 'copy');
    setGhost({ pos, rot, elev, guides: r.guides, gaps: r.gaps, plates: [{ x: 0, y: 0, rot: 0, w: a.size.w, d: a.size.d, z: 0 }], surfaces, issue });
  };

  const placeAt = (keep: boolean) => {
    const s = useStore.getState();
    const a = s.placing;
    const g = ghostRef.current;
    if (!a || !g || isSiteAsset(a)) return;
    if (g.issue) { sfx.invalid(); shakeFx(); return; }
    const item: Item = {
      id: uid('it'), assetId: a.id, label: nextLabel(s.project.items, labelPrefix(a.category)), name: a.name,
      position: { x: +g.pos.x.toFixed(4), y: +g.pos.y.toFixed(4) }, rotation: g.rot, elevation: g.elev,
      size: { ...a.size }, color: a.color, props: {}, provenance: { ...a.provenance },
    };
    s.apply({ t: 'addItems', items: [item] }, `Place ${a.name}`);
    s.select([item.id]);
    dropFx([item]);
    sfx.drop();
    // Shift keeps the asset in hand for placing several in a row.
    if (keep && lastPt.current) updateGhost(lastPt.current.p, lastPt.current.alt);
    else s.set({ placing: null });
  };

  /** Lay copies from the press point along the dominant axis of the drag, spaced by footprint and access clearance. */
  const paintRow = (d: PlaceDrag, p: Vec2, tight: boolean) => {
    d.last = p;
    d.tight = tight;
    const s = useStore.getState();
    const a = s.placing;
    const g = ghostRef.current;
    if (!a || isSiteAsset(a) || !g) return;
    const dx = p.x - g.pos.x, dy = p.y - g.pos.y;
    const axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    const along = axis === 'x' ? dx : dy, dir = along < 0 ? -1 : 1;
    const pitch = Math.max(0.05, rowPitch(a, g.rot, axis, tight));
    // A copy appears a little before the pointer reaches its centre, so the row keeps up with the hand.
    const n = Math.min(ROW_MAX, Math.floor(Math.abs(along) / pitch + 0.4) + 1);
    const copies: RowCopy[] = [];
    const f = onDeck(s.project), floorY = deckNow().y;
    for (let k = 0; k < n; k++) {
      const pos = axis === 'x' ? { x: r4(g.pos.x + dir * k * pitch), y: r4(g.pos.y) } : { x: r4(g.pos.x), y: r4(g.pos.y + dir * k * pitch) };
      const top = surfaceUnder(f, pos, a);
      const lift = top ? r4(top.elevation + top.size.h) : 0;
      copies.push({ pos, elev: r4(floorY + lift), bad: !!firstIssue(placementIssues(f, [{ position: pos, rotation: g.rot, size: a.size, elevation: lift }])) });
    }
    const ok = copies.filter(c => !c.bad).length;
    if (rowRef.current && rowRef.current.copies.length !== n) sfx.snap();
    cursor(ok ? 'copy' : 'not-allowed');
    setRow({ copies, rot: g.rot, tip: p, ok });
  };

  /** Place the row's free copies as one undo step; blocked ones are left out. */
  const commitRow = (keep: boolean, at: Vec2 | null) => {
    const s = useStore.getState();
    const a = s.placing;
    const r = rowRef.current;
    setRow(null);
    if (!a || isSiteAsset(a) || !r) return;
    const good = r.copies.filter(c => !c.bad);
    if (!good.length) { sfx.invalid(); if (at) updateGhost(at, false); shakeFx(); toast('Nothing fits along that row'); return; }
    const taken: Pick<Item, 'label'>[] = [...s.project.items];
    const items = good.map(c => {
      const it: Item = {
        id: uid('it'), assetId: a.id, label: nextLabel(taken, labelPrefix(a.category)), name: a.name, position: c.pos, rotation: r.rot,
        elevation: c.elev, size: { ...a.size }, color: a.color, props: {}, provenance: { ...a.provenance },
      };
      taken.push(it);
      return it;
    });
    s.apply({ t: 'addItems', items }, items.length > 1 ? `Place ${items.length} × ${a.name}` : `Place ${a.name}`);
    s.select(items.map(i => i.id));
    dropFx(items);
    sfx.drop();
    if (keep && at) updateGhost(at, false);
    else s.set({ placing: null });
  };

  /** Esc or right-click mid-stroke: no row, the asset stays in hand. */
  const cancelPaint = () => {
    const d = release();
    setRow(null);
    if (d?.kind === 'place' && d.last) updateGhost(d.last, false);
    sfx.undo();
  };

  /** Pasted items follow the pointer as one arrangement, turned by the placement rotation. */
  const updatePaste = (p: Vec2, alt: boolean) => {
    const h = useClip.getState().held;
    if (h?.kind !== 'items') return;
    lastPt.current = { p, alt };
    const s = useStore.getState();
    const src = turned(h.items, usePlaceFx.getState().rot);
    const local = bounds(src.flatMap(i => footprint(i)));
    const f = onDeck(s.project), dy = deckNow().y, hall = s.project.hall;
    const r = snapBox(f, [], local, p, snapOpts(alt));
    const surfaces: Item[] = [];
    // Worked out from the active deck's floor: copies keep their height above the deck they came from.
    const onFloor = src.map(i => {
      const position = { x: r4(i.position.x + r.delta.x), y: r4(i.position.y + r.delta.y) };
      const own = r4(i.elevation - elevationFor(levelOf(i, hall), hall));
      // Copies standing on the floor climb onto a bench or cart under them; riders keep their place on their carrier.
      const top = own < STACK_TOL ? surfaceUnder(f, position, i) : null;
      if (top && !surfaces.includes(top)) surfaces.push(top);
      return { ...i, position, elevation: top ? r4(top.elevation + top.size.h) : own };
    });
    const items = onFloor.map(i => ({ ...i, elevation: r4(dy + i.elevation) }));
    const bad = onFloor.map(i => !!firstIssue(placementIssues(f, [i])));
    const all = placementIssues(f, onFloor);
    const issue = issueText(firstIssue(all), all);
    const b = bounds(items.flatMap(i => footprint(i)));
    tick(r.guides, surfaces);
    cursor(issue ? 'not-allowed' : 'copy');
    setPaste({
      items, bad, issue, guides: r.guides, gaps: r.gaps, plates: [], surfaces,
      centre: { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, r: Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + 0.35,
    });
  };

  /** Drop the pasted copies as new items with fresh labels (one undo step). */
  const dropPaste = (keep: boolean) => {
    const g = pasteRef.current;
    if (!g || !holdsCopy()) return;
    if (g.issue) { sfx.invalid(); shakeFx(); return; }
    commit(pasteAction(useStore.getState().project, g.items));
    if (!keep) dropHeld();
    else if (lastPt.current) updatePaste(lastPt.current.p, lastPt.current.alt);
  };

  /** A copy in hand answers the wheel, Q/E, right-click and Esc like a carried item. */
  const armHeld = () => {
    if (drag.current || !holdsCopy()) return;
    hand.rotate = deg => usePlaceFx.getState().rotate(deg);
    hand.secondary = hand.cancel = () => { dropHeld(); sfx.undo(); };
  };

  /** Preview the carried items moved so the grab point follows the pointer. */
  const moveCarried = (d: ItemDrag, p: Vec2, alt: boolean) => {
    d.last = { p, alt };
    const s = useStore.getState();
    const f = onDeck(d.base), dy = deckNow().y;
    const r = snapMove(f, d.ids, { x: p.x - d.start.x, y: p.y - d.start.y }, snapOpts(alt));
    // Resting items climb onto a surface under them or step back down to the floor (of their deck).
    const st = stackMove(f, d.ids, r.delta);
    const byId = new Map(d.base.items.map(i => [i.id, i]));
    const elevOf = (id: Id) => { const v = st.elevation.get(id); return v === undefined ? byId.get(id)!.elevation : +(dy + v).toFixed(4); };
    s.preview({ t: 'updateItems', patches: d.ids.map(id => {
      const o = byId.get(id)!;
      return { id, patch: { rotation: o.rotation, elevation: elevOf(id), position: { x: +(o.position.x + r.delta.x).toFixed(4), y: +(o.position.y + r.delta.y).toFixed(4) } } };
    }) });
    const issues = moveIssues(f, d.ids, r.delta, st.elevation);
    const issue = issueText(firstIssue(issues), issues);
    lastBad.current = !!issue;
    tick(r.guides, st.surfaces);
    cursor(issue ? 'not-allowed' : 'grabbing');
    const plates = d.ids.map(id => {
      const i = byId.get(id)!;
      return { x: i.position.x + r.delta.x, y: i.position.y + r.delta.y, rot: i.rotation, w: i.size.w, d: i.size.d, z: elevOf(id) };
    });
    // A single item's gaps are already labelled by the selection overlay.
    setFb({ guides: r.guides, gaps: d.ids.length > 1 ? r.gaps : [], plates, surfaces: st.surfaces, issue });
  };

  /** Turn the carried items about their common centre and keep them under the pointer. */
  const rotateCarried = (deg: number) => {
    const d = drag.current;
    if (!d || d.kind !== 'item' || !d.active || !d.ids.length) return;
    d.base = applyOp(d.base, { t: 'updateItems', patches: rotatePatches(d.base.items.filter(i => d.ids.includes(i.id)), deg) });
    if (d.last) moveCarried(d, d.last.p, d.last.alt);
  };

  /** Glide items from where they are now back to where the gesture started, then spring them. */
  const returnItems = (ids: Id[]) => {
    const s = useStore.getState();
    const base = s.gestureBase;
    if (!base) return;
    const from = new Map(s.project.items.filter(i => ids.includes(i.id)).map(i => [i.id, i]));
    const to = new Map(base.items.filter(i => ids.includes(i.id)).map(i => [i.id, i]));
    const live = ids.filter(id => from.has(id) && to.has(id));
    springBack(e => ({ t: 'updateItems', patches: live.map(id => {
      const { position: a, elevation: z } = from.get(id)!, b = to.get(id)!;
      return { id, patch: { rotation: b.rotation, elevation: z + (b.elevation - z) * e, position: { x: a.x + (b.position.x - a.x) * e, y: a.y + (b.position.y - a.y) * e } } };
    }) }), () => dropFx(base.items.filter(i => live.includes(i.id))));
  };

  // Handlers read through a ref so window and DOM listeners always see the latest closures.
  const latest = useRef({ updateGhost, placeAt, floorAt, paintRow, updatePaste, armHeld });
  latest.current = { updateGhost, placeAt, floorAt, paintRow, updatePaste, armHeld };

  useEffect(() => {
    lastGuides.current = '';
    lastSurface.current = '';
    usePlaceFx.getState().reset();
    if (!placing) { setGhost(null); setRow(null); lastPt.current = null; return; }
    dropHeld();
    sfx.pick();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placing]);

  // A pasted copy in hand: shown under the pointer at once, and the hand answers for it.
  useEffect(() => {
    lastGuides.current = '';
    lastSurface.current = '';
    usePlaceFx.getState().reset();
    if (!held) { setPaste(null); if (!drag.current) clearHand(); return; }
    sfx.pick();
    armHeld();
    const c = lastClient.current;
    const p = c && floorAt(c.x, c.y, heldCopy());
    if (p) updatePaste(p, false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held]);

  // Pasted items stay inside the building; leaving for the site lets go of them, and anything carried goes back.
  useEffect(() => {
    if (inHall()) return;
    if (holdsCopy()) dropHeld();
    abortDrag();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  // Turning the ghost re-snaps it where it is (and re-lays a row being painted).
  useEffect(() => usePlaceFx.subscribe((st, prev) => {
    if (st.rot === prev.rot) return;
    const L = latest.current, d = drag.current;
    if (d?.kind === 'place' && d.active) {
      if (d.at) L.updateGhost(d.at.p, d.at.alt);
      if (d.last) L.paintRow(d, d.last, d.tight);
    } else if (holdsCopy()) { if (lastPt.current) L.updatePaste(lastPt.current.p, lastPt.current.alt); }
    else if (lastPt.current) L.updateGhost(lastPt.current.p, lastPt.current.alt);
  }), []);

  // Shift tightens a row being painted without waiting for the pointer to move; the pointer is remembered for Ctrl+V.
  useEffect(() => {
    const el = get().gl.domElement;
    const onShift = (e: KeyboardEvent) => {
      const d = drag.current;
      if (e.key !== 'Shift' || d?.kind !== 'place' || !d.active || !d.last || d.tight === e.shiftKey) return;
      latest.current.paintRow(d, d.last, e.shiftKey);
    };
    const onPoint = (e: PointerEvent) => { if (e.target === el) lastClient.current = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('keydown', onShift);
    window.addEventListener('keyup', onShift);
    window.addEventListener('pointermove', onPoint, { passive: true });
    return () => {
      window.removeEventListener('keydown', onShift);
      window.removeEventListener('keyup', onShift);
      window.removeEventListener('pointermove', onPoint);
    };
  }, [get]);

  // Catalog rows dragged onto the canvas (HTML5 drag and drop).
  useEffect(() => {
    const el = get().gl.domElement;
    const over = (e: DragEvent) => {
      if (!holdsEquipment() || !inHall()) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      const p = latest.current.floorAt(e.clientX, e.clientY, heldAsset());
      if (p) latest.current.updateGhost(p, e.altKey);
    };
    const drop = (e: DragEvent) => {
      if (!holdsEquipment() || !inHall()) return;
      e.preventDefault();
      const p = latest.current.floorAt(e.clientX, e.clientY, heldAsset());
      if (p) latest.current.updateGhost(p, e.altKey);
      latest.current.placeAt(e.shiftKey);
    };
    const leave = () => { setGhost(null); };
    el.addEventListener('dragover', over);
    el.addEventListener('drop', drop);
    el.addEventListener('dragleave', leave);
    return () => {
      el.removeEventListener('dragover', over);
      el.removeEventListener('drop', drop);
      el.removeEventListener('dragleave', leave);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [get]);

  useFrame(({ invalidate }) => {
    const g = shakeRef.current;
    if (!g || !fx.shake) return;
    const k = (performance.now() - fx.shake) / SHAKE_MS;
    if (k >= 1) { fx.shake = 0; g.position.x = 0; }
    else { g.position.x = 0.07 * Math.sin(k * Math.PI * 7) * (1 - k); invalidate(); }
  });

  const unlisten = () => {
    const w = winRef.current;
    winRef.current = null;
    if (!w) return;
    window.removeEventListener('pointermove', w.move);
    window.removeEventListener('pointerup', w.up);
    window.removeEventListener('pointercancel', w.up);
  };

  /** End the current drag without committing anything and restore the camera and cursor. */
  const release = (): Drag | null => {
    const d = drag.current;
    drag.current = null;
    clearTimeout(longPress.current);
    fx.carried = [];
    clearHand();
    unlisten();
    if (d) { try { get().gl.domElement.releasePointerCapture(d.pointerId); } catch { /* not captured */ } }
    setControls(true);
    cursor('auto');
    setFb(null); setBox(null);
    lastGuides.current = '';
    lastSurface.current = '';
    latest.current.armHeld();
    return d;
  };

  /** Right-click while carrying: the carried items are removed (one undo step brings them back where they were). */
  const removeCarried = () => {
    const d = release();
    if (!d || d.kind !== 'item' || !d.ids.length) return;
    cancelGesture();
    // Carried copies simply vanish; carried originals are removed.
    if (d.dup) { useStore.getState().select(d.dup); sfx.undo(); return; }
    removeItems(d.ids);
  };

  /** Open the radial menu on an item: on the whole selection when the item is in it, else on the item and its group. */
  const openMenuFor = (id: Id, x: number, y: number, held: boolean) => {
    const s = useStore.getState();
    const live = new Set(s.project.items.map(i => i.id));
    if (!live.has(id)) return;
    const ids = s.selection.includes(id) ? s.selection.filter(x => live.has(x)) : withGroups(s.project.items, [id]);
    if (!s.selection.includes(id)) s.select(ids);
    openRadial(x, y, { kind: 'items', ids }, held);
  };

  /** A quick, still right-click on an item opens the radial menu; a right-drag keeps panning the camera. */
  const onRightDown = (e: ThreeEvent<PointerEvent>) => {
    const s = useStore.getState();
    if (!inHall() || s.view === 'walk' || s.tool !== 'select' || s.placing || holdsCopy() || drag.current) return;
    const id = itemIdOf(e.object);
    if (!id) return;
    e.stopPropagation();
    const r = { id, cx: e.clientX, cy: e.clientY, t: performance.now() };
    const far = (ev: PointerEvent) => Math.hypot(ev.clientX - r.cx, ev.clientY - r.cy) >= DRAG_PX;
    const done = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    const move = (ev: PointerEvent) => { if (far(ev)) done(); };
    const up = (ev: PointerEvent) => {
      if (ev.button !== 2) return;
      done();
      if (!far(ev) && performance.now() - r.t < RIGHT_MS && !drag.current) openMenuFor(r.id, r.cx, r.cy, false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** Esc while carrying: back to where they were picked up. */
  const cancelCarried = () => {
    const d = release();
    if (!d) return;
    if (d.kind === 'item') { returnItems(d.ids); if (d.dup) useStore.getState().select(d.dup); }
    else if (d.kind === 'rotate') returnItems([d.id]);
    sfx.undo();
  };

  const onWinMove = (ev: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.active) {
      if (Math.hypot(ev.clientX - d.cx, ev.clientY - d.cy) < DRAG_PX) return;
      d.active = true;
      if (d.kind === 'item' && d.ids.length) {
        if (d.dup) {
          // Alt-drag: copies appear on the originals and travel; the originals stay put.
          const a = duplicateAction(d.base, d.dup, { x: 0, y: 0 });
          if (a) {
            const st = useStore.getState();
            st.preview(a.ops);
            d.base = useStore.getState().project;
            d.ids = a.items.map(i => i.id);
            st.select(d.ids);
          }
        }
        fx.carried = d.ids;
        lastGuides.current = '';
        lastSurface.current = '';
        hand.rotate = rotateCarried;
        hand.secondary = removeCarried;
        hand.cancel = cancelCarried;
        sfx.pick();
      } else if (d.kind === 'rotate') hand.cancel = cancelCarried;
      else if (d.kind === 'box') hand.secondary = hand.cancel = () => { release(); };
      else if (d.kind === 'place') hand.secondary = hand.cancel = cancelPaint;
    }
    const holding = d.kind === 'item' ? heldItems(d.base, d.ids) : d.kind === 'place' ? heldAsset() : null;
    const p = latest.current.floorAt(ev.clientX, ev.clientY, holding);
    if (!p) return;
    const s = useStore.getState();
    if (d.kind === 'item') {
      // Alt chose a copy at the press, so it does not also turn snapping off.
      if (d.ids.length) moveCarried(d, p, d.dup ? false : ev.altKey);
    } else if (d.kind === 'place') {
      paintRow(d, p, ev.shiftKey);
    } else if (d.kind === 'box') {
      setBox({ a: d.start, b: p });
    } else if (d.kind === 'rotate') {
      let rot = d.rot0 + angleOf(d.centre, p) - d.a0;
      if (!ev.shiftKey) rot = Math.round(rot / 15) * 15;
      rot = norm(rot);
      if (lastAngle.current !== null && lastAngle.current !== rot && !ev.shiftKey) sfx.snap();
      lastAngle.current = rot;
      // Whatever rests on it turns with it.
      s.preview({ t: 'updateItems', patches: carryRiders(s.gestureBase ?? s.project, [{ id: d.id, patch: { rotation: rot } }]) });
    }
  };

  const onWinUp = (ev: PointerEvent) => {
    const bad = lastBad.current;
    const d = release();
    if (!d) return;
    const s = useStore.getState();
    if (d.kind === 'item' && d.dup && d.active) {
      if (bad) { sfx.invalid(); cancelGesture(); s.select(d.dup); return; }
      // The carried copies become new items in one undo step; the originals never moved.
      const copies = s.project.items.filter(i => d.ids.includes(i.id));
      cancelGesture();
      if (!copies.length) return;
      s.apply({ t: 'addItems', items: copies }, 'Duplicate');
      s.select(copies.map(i => i.id));
      dropFx(copies, ACCENT);
      sfx.drop();
      return;
    }
    if (d.kind === 'item' || d.kind === 'rotate') {
      if (d.active) {
        const ids = d.kind === 'item' ? d.ids : [d.id];
        if (d.kind === 'item' && bad) {
          // Never drop in a blocked spot: the items spring back to where they were picked up.
          sfx.invalid();
          returnItems(ids);
          return;
        }
        s.endGesture(d.kind === 'rotate' ? 'Rotate' : 'Move');
        const moved = useStore.getState().project.items.filter(i => ids.includes(i.id));
        if (moved.length) { dropFx(moved, ACCENT); sfx.drop(); }
      } else if (d.kind === 'item' && d.onClick) s.select(d.onClick);
    } else if (d.kind === 'box') {
      if (!d.active) { if (!d.shift) s.select([]); return; }
      const p = latest.current.floorAt(ev.clientX, ev.clientY) ?? d.start;
      const x0 = Math.min(p.x, d.start.x), x1 = Math.max(p.x, d.start.x), y0 = Math.min(p.y, d.start.y), y1 = Math.max(p.y, d.start.y);
      const hit = onDeck(s.project).items.filter(i => i.position.x >= x0 && i.position.x <= x1 && i.position.y >= y0 && i.position.y <= y1).map(i => i.id);
      const ids = withGroups(s.project.items, hit);
      s.select(d.mod ? [...new Set([...s.selection, ...ids])] : ids);
    } else if (d.kind === 'click') {
      if (!d.active && !d.shift) s.select([]);
    } else if (d.kind === 'place') {
      if (!d.active) latest.current.placeAt(d.shift);
      else commitRow(d.shift, d.last);
    } else if (d.kind === 'paste') {
      if (!d.active) dropPaste(d.shift);
    }
  };

  const begin = (d: Drag, lockControls: boolean) => {
    unlisten();
    drag.current = d;
    lastBad.current = false;
    lastAngle.current = null;
    if (lockControls) {
      setControls(false);
      try { get().gl.domElement.setPointerCapture(d.pointerId); } catch { /* pointer already gone */ }
    }
    winRef.current = { move: onWinMove, up: onWinUp };
    window.addEventListener('pointermove', onWinMove);
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinUp);
  };

  /** Leaving the hall mid-gesture: nothing carried or painted lands anywhere; it is back where it was at once. */
  const abortDrag = () => {
    if (!drag.current) return;
    release();
    finishSpringBack();
    cancelGesture();
    setRow(null);
  };
  const abortRef = useRef(abortDrag);
  abortRef.current = abortDrag;

  useEffect(() => () => {
    abortRef.current();
    unlisten();
    fx.carried = [];
    clearHand();
    if (holdsCopy()) dropHeld();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    if (e.button === 2) { onRightDown(e); return; }
    if (!inHall() || e.button !== 0 || drag.current) return;
    finishSpringBack();
    const s = useStore.getState();
    if (s.tool !== 'select') return;
    e.stopPropagation();
    const mod = e.ctrlKey || e.metaKey;
    const base = { cx: e.clientX, cy: e.clientY, active: false, shift: e.shiftKey || mod, mod, pointerId: e.pointerId };
    if (s.placing) {
      if (isSiteAsset(s.placing)) return;
      const p = hitTop(e.ray, heldAsset());
      if (p) updateGhost(p, e.altKey);
      // The camera holds still so a drag paints a row instead of panning.
      begin({ ...base, kind: 'place', at: p ? { p, alt: e.altKey } : null, last: null, tight: e.shiftKey }, true);
      return;
    }
    if (holdsCopy()) {
      const p = hitTop(e.ray, heldCopy());
      if (p) updatePaste(p, e.altKey);
      begin({ ...base, kind: 'paste' }, false);
      return;
    }
    const id = itemIdOf(e.object);
    const start = hitFloor(e.ray);
    if (!start) return;
    if (id) {
      const group = withGroups(s.project.items, [id]);
      const was = s.selection.includes(id);
      let onClick: Id[] | null = null;
      if (base.shift) {
        if (was) onClick = s.selection.filter(x => !group.includes(x));
        else s.select([...new Set([...s.selection, ...group])]);
      } else if (!was) s.select(group);
      else if (s.selection.length > group.length) onClick = group;
      const sel = useStore.getState().selection;
      const movable = s.view !== 'walk';
      // Alt-drag carries a copy, which a locked original may give too.
      const dup = e.altKey && movable;
      const picked = s.project.items.filter(i => sel.includes(i.id) && (dup || !i.locked)).map(i => i.id);
      // Whatever stands on a carried bench or cart travels with it.
      const ids = [...picked, ...ridersOf(s.project, picked)];
      // Grab on the same plane the pointer will move on, so a held vise does not jump when it starts moving.
      const grab = hitTop(e.ray, heldItems(s.project, ids)) ?? start;
      begin({ ...base, kind: 'item', start: grab, base: useStore.getState().project, ids: movable ? ids : [], onClick, last: null, dup: dup && ids.length ? ids : null }, movable);
      if (movable && e.nativeEvent.pointerType === 'touch') {
        // Long-press without moving: the radial menu, with the finger still down to slide onto a wedge.
        const d = drag.current as Drag | null; // set by begin() just above
        longPress.current = setTimeout(() => {
          if (!d || drag.current !== d || d.active) return;
          release();
          openMenuFor(id, base.cx, base.cy, true);
        }, LONG_MS);
      }
    } else if (s.view === 'plan' && e.shiftKey) {
      // Plain left-drag pans the plan, Shift+drag draws a selection box.
      begin({ ...base, kind: 'box', start }, true);
    } else {
      begin({ ...base, kind: 'click' }, false);
    }
  };

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const s = useStore.getState();
    if (!inHall() || s.tool !== 'select') return;
    e.stopPropagation();
    if (drag.current) return;
    if (s.placing) {
      if (isSiteAsset(s.placing)) return;
      const p = hitTop(e.ray, heldAsset());
      if (p) updateGhost(p, e.altKey);
      return;
    }
    if (holdsCopy()) {
      const p = hitTop(e.ray, heldCopy());
      if (p) updatePaste(p, e.altKey);
      return;
    }
    const id = itemIdOf(e.object);
    if (s.hover !== id) s.set({ hover: id });
    const locked = id && s.project.items.find(i => i.id === id)?.locked;
    cursor(id && s.view !== 'walk' ? (locked ? 'pointer' : 'grab') : 'auto');
  };

  const onOut = () => {
    if (drag.current || !inHall()) return;
    if (useStore.getState().hover) useStore.getState().set({ hover: null });
    setGhost(null);
    setPaste(null);
    cursor('auto');
  };

  const onDouble = (e: ThreeEvent<MouseEvent>) => {
    const s = useStore.getState();
    if (!inHall() || s.view === 'walk' || s.placing || holdsCopy() || s.tool !== 'select') return;
    const id = itemIdOf(e.object);
    if (!id) return;
    e.stopPropagation();
    s.set({ focus: { kind: 'item', id, t: Date.now() } });
  };

  const onRingDown = (e: ThreeEvent<PointerEvent>) => {
    if (!ringItem || e.button !== 0 || drag.current) return;
    e.stopPropagation();
    finishSpringBack();
    const p = hitFloor(e.ray);
    if (!p) return;
    begin({ cx: e.clientX, cy: e.clientY, active: false, shift: e.shiftKey, mod: false, pointerId: e.pointerId, kind: 'rotate', id: ringItem.id, centre: ringItem.position, a0: angleOf(ringItem.position, p), rot0: ringItem.rotation }, true);
  };

  const showRing = !!ringItem && !ringItem.locked && !placing && !held && view !== 'walk' && tool === 'select' && !fb;
  const ringR = ringItem ? Math.hypot(ringItem.size.w, ringItem.size.d) / 2 + 0.3 : 1;
  const feedback: Feedback | null = row ? null : placing && ghost ? { ...ghost, plates: [] } : held && paste ? paste : fb;
  const size = Math.max(hall.width, hall.depth) * 20 + 200;
  const carriedBox = fb?.plates.length ? bounds(fb.plates.flatMap(p => footprint({ position: { x: p.x, y: p.y }, rotation: p.rot, size: { w: p.w, d: p.d, h: 0 } }))) : null;
  const ghostR = placing ? Math.hypot(placing.size.w, placing.size.d) / 2 + 0.35 : 1;

  return (
    <>
      <group onPointerDown={onDown} onPointerMove={onMove} onPointerUp={e => e.stopPropagation()} onPointerOver={onMove} onPointerOut={onOut} onDoubleClick={onDouble}>
        <group ref={root}>{children}</group>
        <mesh rotation-x={-Math.PI / 2} position={[hall.width / 2, 0, hall.depth / 2]} visible={false}>
          <planeGeometry args={[size, size]} />
        </mesh>
      </group>

      <DropRing />

      {showRing && ringItem && (
        <group position={[ringItem.position.x, elevationFor(levelOf(ringItem, hall), hall) + 0.03, ringItem.position.y]}>
          <mesh rotation-x={-Math.PI / 2} onPointerDown={onRingDown} onPointerMove={e => e.stopPropagation()}
            onPointerOver={e => { e.stopPropagation(); setRingHot(true); cursor('grab'); }}
            onPointerOut={() => { setRingHot(false); if (!drag.current) cursor('auto'); }}>
            <ringGeometry args={[ringR, ringR + 0.1, 72]} />
            <meshBasicMaterial color={ACCENT} transparent opacity={ringHot ? 0.85 : 0.5} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
        </group>
      )}

      {placing && row && ghostItem && (
        <>
          {row.copies.map((c, k) => (
            <group key={k} position={[c.pos.x, c.elev, c.pos.y]} rotation-y={rad(row.rot)}>
              <group position-y={CARRY}>
                <ItemModel item={ghostItem} ghost selected={false} hovered={false} />
              </group>
              <FootPlate p={{ x: 0, y: 0, rot: 0, w: placing.size.w, d: placing.size.d }} bad={c.bad} pad={0.03} />
            </group>
          ))}
          {row.copies.length > 1 && (
            <Html position={[row.tip.x, deckY, row.tip.y]} style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
              <div style={{ ...tag(row.ok ? ACCENT : WARN), transform: 'translate(14px, -30px)' }}>{row.ok ? `×${row.ok}` : "Won't fit"}</div>
            </Html>
          )}
        </>
      )}

      {held && paste && (
        <>
          <group ref={shakeRef}>
            {paste.items.map((it, k) => (
              <group key={k} position={[it.position.x, it.elevation, it.position.y]} rotation-y={rad(it.rotation)}>
                <group position-y={CARRY}>
                  {heldModels[k] && <ItemModel item={heldModels[k]} ghost selected={false} hovered={false} />}
                </group>
                <FootPlate p={{ x: 0, y: 0, rot: 0, w: it.size.w, d: it.size.d }} bad={paste.bad[k]} pad={0.03} />
              </group>
            ))}
          </group>
          <group position-y={deckY}><RotateHint x={paste.centre.x} y={paste.centre.y} r={paste.r} color={paste.issue ? WARN : ACCENT} /></group>
          {paste.issue && (
            <Html position={[paste.centre.x, deckY + 0.1, paste.centre.y]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
              <div style={{ ...tag(WARN), transform: 'translateY(-28px)' }}>{paste.issue}</div>
            </Html>
          )}
        </>
      )}

      {placing && ghost && ghostItem && !row && (
        <>
          <group position={[ghost.pos.x, ghost.elev, ghost.pos.y]} rotation-y={rad(ghost.rot)}>
            <group ref={shakeRef}>
              <group position-y={CARRY}>
                <ItemModel item={ghostItem} ghost selected={false} hovered={false} />
              </group>
              <FootPlate p={ghost.plates[0]} bad={!!ghost.issue} pad={0.03} />
            </group>
            {ghost.issue && (
              <Html position={[0, placing.size.h + 0.35, 0]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
                <div style={tag(WARN)}>{ghost.issue}</div>
              </Html>
            )}
          </group>
          <group position-y={ghost.elev}><RotateHint x={ghost.pos.x} y={ghost.pos.y} r={ghostR} /></group>
        </>
      )}

      {fb && fb.plates.map((p, k) => (
        <group key={k} position-y={p.z}>
          <CarryShadow p={p} spread={0.12} />
          <FootPlate p={p} bad={!!fb.issue} />
        </group>
      ))}
      {fb && carriedBox && (
        <group position-y={deckY}>
          <RotateHint x={(carriedBox.x0 + carriedBox.x1) / 2} y={(carriedBox.y0 + carriedBox.y1) / 2}
            r={Math.hypot(carriedBox.x1 - carriedBox.x0, carriedBox.y1 - carriedBox.y0) / 2 + 0.35} color={fb.issue ? WARN : ACCENT} />
        </group>
      )}
      {fb?.issue && carriedBox && (
        <Html position={[(carriedBox.x0 + carriedBox.x1) / 2, deckY + 0.1, (carriedBox.y0 + carriedBox.y1) / 2]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
          <div style={{ ...tag(WARN), transform: 'translateY(-28px)' }}>{fb.issue}</div>
        </Html>
      )}

      {/* Surfaces, guides and the selection box are worked out on the active deck, heights from its floor. */}
      <group position-y={deckY}>
      {feedback?.surfaces.map(t => <SurfaceGlow key={t.id} t={t} />)}

      {feedback && (
        <group>
          {feedback.guides.map((g, k) => (
            <Line key={`g${k}`} points={[[g.a.x, Y + 0.005, g.a.y], [g.b.x, Y + 0.005, g.b.y]]} color={ACCENT} lineWidth={1} transparent opacity={0.9} />
          ))}
          {feedback.gaps.map((g, k) => (
            <Line key={`d${k}`} points={[[g.a.x, Y, g.a.y], [g.b.x, Y, g.b.y]]} color={ACCENT} lineWidth={1} dashed dashSize={0.08} gapSize={0.06} />
          ))}
        </group>
      )}

      {box && (() => {
        const x0 = Math.min(box.a.x, box.b.x), x1 = Math.max(box.a.x, box.b.x), y0 = Math.min(box.a.y, box.b.y), y1 = Math.max(box.a.y, box.b.y);
        return (
          <group>
            <mesh rotation-x={-Math.PI / 2} position={[(x0 + x1) / 2, 0.03, (y0 + y1) / 2]} scale={[Math.max(x1 - x0, 1e-3), Math.max(y1 - y0, 1e-3), 1]}>
              <planeGeometry />
              <meshBasicMaterial color={ACCENT} transparent opacity={0.1} depthWrite={false} />
            </mesh>
            <Line points={loop(rect(x0, y0, x1, y1), 0.035)} color={ACCENT} lineWidth={1} />
          </group>
        );
      })()}
      </group>
    </>
  );
}
