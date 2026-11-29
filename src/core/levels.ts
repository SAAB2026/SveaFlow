import type { Hall, Item, Vec2 } from './types';

// Multi-deck buildings: decks stacked inside one hall, sharing its plan (outline, walls and zones).
// Deck 0 is the ground floor; the floor of deck k is at k × levelHeight.

/** Most decks a building may have. */
export const MAX_LEVELS = 12;
/** Thickness of a deck slab in metres; its top is the deck floor. */
export const DECK_SLAB = 0.3;

type Decked = Pick<Hall, 'height' | 'levels' | 'levelHeight'>;

/** Number of decks, at least 1. */
export function levelCount(hall: Pick<Hall, 'levels'>): number {
  const n = Math.floor(hall.levels ?? 1);
  return Number.isFinite(n) ? Math.min(MAX_LEVELS, Math.max(1, n)) : 1;
}

/** Metres from one deck floor to the next (the full hall height for a single deck). */
export function levelHeight(hall: Decked): number {
  const h = hall.levelHeight;
  if (h !== undefined && Number.isFinite(h) && h > 0) return h;
  return (Number.isFinite(hall.height) && hall.height > 0 ? hall.height : 6) / levelCount(hall);
}

/** Free height on a deck, under the slab of the deck above. */
export const clearHeight = (hall: Decked) => (levelCount(hall) > 1 ? levelHeight(hall) - DECK_SLAB : levelHeight(hall));

/** Floor height of deck `level`, clamped to the building's decks. */
export function elevationFor(level: number, hall: Decked): number {
  const k = Math.min(levelCount(hall) - 1, Math.max(0, Math.round(level)));
  return +(k * levelHeight(hall)).toFixed(4);
}

/** Deck an item stands on: the highest deck floor at or below its base. */
export function levelOf(item: Pick<Item, 'elevation'>, hall: Decked): number {
  const n = levelCount(hall);
  if (n === 1) return 0;
  const k = Math.floor((item.elevation + 1e-3) / levelHeight(hall));
  return Math.min(n - 1, Math.max(0, k));
}

/**
 * The deck being viewed and edited: the one picked, clamped to the building. Until one is picked, the highest deck that
 * holds anything (a building opens on its contents, the decks above cut away), else the top deck.
 */
export function activeDeck(s: { activeLevel: number | null; project: { hall: Decked; items?: Pick<Item, 'elevation'>[] } }): number {
  const n = levelCount(s.project.hall);
  if (s.activeLevel !== null) return Math.min(n - 1, Math.max(0, Math.round(s.activeLevel)));
  if (n === 1 || !s.project.items?.length) return n - 1;
  let top = -1;
  for (const i of s.project.items) top = Math.max(top, levelOf(i, s.project.hall));
  return top;
}

/**
 * One deck as a floor of its own: only its items, with elevations measured from the deck floor.
 * Single-floor logic (snapping, stacking, placement checks) then works on any deck. A single-deck hall comes back as is.
 */
export function deckFrame<P extends { hall: Hall; items: Item[] }>(p: P, level: number): P {
  if (levelCount(p.hall) < 2) return p;
  const base = elevationFor(level, p.hall);
  const items: Item[] = [];
  for (const i of p.items) if (levelOf(i, p.hall) === level) items.push({ ...i, elevation: +(i.elevation - base).toFixed(4) });
  return { ...p, items };
}

/** Deck fields from a saved file, kept only when they make sense (an old file has none and stays as it was). */
export function cleanLevels<H extends object>(hall: H): H {
  const { levels, levelHeight: lh, ...rest } = hall as H & { levels?: unknown; levelHeight?: unknown };
  const out: { levels?: number; levelHeight?: number } = rest;
  if (typeof levels === 'number' && Number.isInteger(levels) && levels > 1 && levels <= MAX_LEVELS) out.levels = levels;
  if (out.levels && typeof lh === 'number' && lh >= 2 && lh <= 20) out.levelHeight = lh;
  return out as H;
}

// ---- Parking garage layout: perpendicular bays off two-way aisles, a straight ramp between decks ----

export interface Rect { x0: number; y0: number; x1: number; y1: number }
/** A parking bay: centre and the rotation of a car reversed in, facing the aisle and ready to drive out. */
export interface Bay { position: Vec2; rotation: number }
export interface ParkingLayout {
  /** Bay rows; cars stand across the row and face `rotation` (towards their aisle). */
  rows: (Rect & { rotation: number })[];
  bays: Bay[];
  /** Driving aisles, including the turning lanes at the ends. */
  aisles: Rect[];
  /** Footprint of the ramps (one per deck, stacked), rising towards +x. Null when the hall is too small. */
  ramp: Rect | null;
  /** Stair core in the north-east corner, through every deck. */
  stairs: Rect | null;
}

export const BAY = { w: 2.5, d: 5 };
const AISLE = 6;
const MODULE = BAY.d * 2 + AISLE;
/** Steepest ramp, rise over run. */
const RAMP_SLOPE = 0.15;

const snapUp = (v: number) => Math.ceil(v / BAY.w - 1e-9) * BAY.w;

/** Bays, aisles, ramp and stairs of a parking garage that fills the hall (the same on every deck). */
export function parkingLayout(hall: Pick<Hall, 'width' | 'depth' | 'height' | 'levels' | 'levelHeight'>): ParkingLayout {
  const W = hall.width, D = hall.depth;
  const out: ParkingLayout = { rows: [], bays: [], aisles: [], ramp: null, stairs: null };
  const m = Math.floor((D + 1e-6) / MODULE);
  if (m < 1 || W < AISLE * 2 + BAY.w * 2) return out;

  const rampLen = snapUp(levelHeight(hall) / RAMP_SLOPE);
  const hasRamp = levelCount(hall) > 1 && W >= AISLE * 3 + rampLen + BAY.w * 2;
  const stairs = W >= 30 ? { x0: W - 7.5, y0: 0, x1: W, y1: BAY.d } : null;
  out.stairs = stairs;

  // The ramp sits in the strip between the first two modules (or in the first module's inner row when there is one module);
  // a cross aisle at its top end turns cars into the aisles.
  const rampBand = m > 1 ? { y0: MODULE - BAY.d, y1: MODULE + BAY.d } : { y0: AISLE + BAY.d, y1: MODULE };
  const rampX0 = AISLE, rampX1 = AISLE + rampLen;
  const crossX1 = hasRamp ? snapUp(rampX1 + AISLE) : 0;
  if (hasRamp) {
    const inset = m > 1 ? 1.5 : 0;
    out.ramp = { x0: rampX0, y0: rampBand.y0 + inset, x1: rampX1, y1: rampBand.y1 - inset };
  }

  // Inner rows stop at the turning lanes; their bays end on the bay grid.
  const innerX0 = AISLE, innerX1 = AISLE + Math.floor((W - AISLE * 2) / BAY.w + 1e-9) * BAY.w;
  const row = (x0: number, x1: number, y0: number, y1: number, rotation: number) => {
    if (x1 - x0 >= BAY.w - 1e-9) out.rows.push({ x0, y0, x1, y1, rotation });
  };
  for (let i = 0; i < m; i++) {
    const y = i * MODULE;
    const north = i === 0, south = i === m - 1;
    // Row A lies north of the module's aisle, so its cars face south; row C lies south of it and faces north.
    const inRampBand = (y0: number) => hasRamp && y0 >= rampBand.y0 - 1e-6 && y0 < rampBand.y1 - 1e-6;
    const ax0 = inRampBand(y) ? crossX1 : north ? 0 : innerX0;
    const ax1 = north ? (stairs ? stairs.x0 : W) : innerX1;
    row(ax0, ax0 + Math.floor((ax1 - ax0) / BAY.w + 1e-9) * BAY.w, y, y + BAY.d, 0);
    out.aisles.push({ x0: 0, y0: y + BAY.d, x1: W, y1: y + BAY.d + AISLE });
    const cy = y + BAY.d + AISLE;
    const cx0 = inRampBand(cy) ? crossX1 : south ? 0 : innerX0;
    const cx1 = south ? W : innerX1;
    row(cx0, cx0 + Math.floor((cx1 - cx0) / BAY.w + 1e-9) * BAY.w, cy, cy + BAY.d, 180);
  }
  // Turning lanes join the aisles across the inner rows; the cross aisle sits at the ramp's top end.
  if (m > 1) {
    const y0 = MODULE - BAY.d, y1 = (m - 1) * MODULE + BAY.d;
    out.aisles.push({ x0: 0, y0, x1: innerX0, y1 }, { x0: innerX1, y0, x1: W, y1 });
  }
  if (hasRamp) out.aisles.push({ x0: rampX1, y0: rampBand.y0, x1: crossX1, y1: rampBand.y1 });

  for (const r of out.rows) {
    const n = Math.round((r.x1 - r.x0) / BAY.w);
    for (let k = 0; k < n; k++) out.bays.push({ position: { x: +(r.x0 + BAY.w * (k + 0.5)).toFixed(4), y: (r.y0 + r.y1) / 2 }, rotation: r.rotation });
  }
  return out;
}
