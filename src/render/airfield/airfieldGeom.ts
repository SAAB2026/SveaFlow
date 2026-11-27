import type { SiteElement, Vec2 } from '../../core/types';
import { pointInPoly } from '../../core/geometry';

// Airfield surfaces, paint and the sortie route, in site coordinates (x east, y south, metres).
// Pure: no React, no DOM, no Three. The layer turns quads and polygons into merged meshes.

export const RUNWAY_W = 45;
export const TAXIWAY_W = 18;
/** Holding position lines sit this far from the runway centreline. */
export const HOLD_DIST = 75;
/** Footprint of the parked and taxiing jet: span (w), length (d), height. */
export const JET = { w: 10.5, d: 16, h: 4.8 };

/** Flat list of quads, 8 numbers each: four corners (x, y) in order around the quad. */
export type Quads = number[];

type V = Vec2;
const v = (x: number, y: number): V => ({ x, y });
const sub = (a: V, b: V) => v(a.x - b.x, a.y - b.y);
const addS = (a: V, b: V, s: number) => v(a.x + b.x * s, a.y + b.y * s);
const len = (a: V) => Math.hypot(a.x, a.y);
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y;
const norm = (a: V) => { const l = len(a) || 1; return v(a.x / l, a.y / l); };
const neg = (a: V) => v(-a.x, -a.y);
const dist = (a: V, b: V) => Math.hypot(a.x - b.x, a.y - b.y);
/** Right of a heading as seen from above (plan y points down). */
export const right = (f: V) => v(-f.y, f.x);

/** A paint frame: origin, forward and right unit vectors. Rectangles are given in (along, lateral) metres. */
interface Frame { o: V; f: V; r: V }
const frame = (o: V, f: V): Frame => ({ o, f, r: right(f) });
const at = (F: Frame, s: number, l: number) => v(F.o.x + F.f.x * s + F.r.x * l, F.o.y + F.f.y * s + F.r.y * l);
function rect(out: Quads, F: Frame, s0: number, s1: number, l0: number, l1: number) {
  const a = at(F, s0, l0), b = at(F, s0, l1), c = at(F, s1, l1), d = at(F, s1, l0);
  out.push(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y);
}
function quad(out: Quads, a: V, b: V, c: V, d: V) { out.push(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y); }
/** A straight band of width w from a to b. */
function band(out: Quads, a: V, b: V, w: number) {
  const L = dist(a, b);
  if (L < 1e-6) return;
  rect(out, frame(a, norm(sub(b, a))), 0, L, -w / 2, w / 2);
}

// ---- headings and designations ----

/** Compass heading (degrees, clockwise from true north) of a site direction. northDeg: bearing of site -y. */
export function headingOf(dx: number, dy: number, northDeg = 0): number {
  const h = (Math.atan2(dx, -dy) * 180) / Math.PI + northDeg;
  return ((h % 360) + 360) % 360;
}
/** Site direction of a compass bearing. */
export function dirOfBearing(bearing: number, northDeg = 0): V {
  const t = ((bearing - northDeg) * Math.PI) / 180;
  return v(Math.sin(t), -Math.cos(t));
}
/** Runway number painted at the end you land from: heading / 10, rounded, 36 instead of 0. */
export function designation(heading: number): string {
  let n = Math.round((((heading % 360) + 360) % 360) / 10) % 36;
  if (n === 0) n = 36;
  return String(n).padStart(2, '0');
}
/** Numbers for both ends of a runway whose centreline runs at `heading`: [this end, opposite end]. */
export const designations = (heading: number): [string, string] => [designation(heading), designation(heading + 180)];

// ---- polylines ----

/** Rounded corners: each interior vertex becomes a short quadratic curve. */
export function fillet(pts: V[], r: number, seg = 6): V[] {
  const p = pts.filter((q, i) => i === 0 || dist(q, pts[i - 1]) > 1e-3);
  if (p.length < 3) return p;
  const out: V[] = [p[0]];
  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i - 1], c = p[i], b = p[i + 1];
    const la = dist(a, c), lb = dist(c, b);
    const d = Math.min(r, la / 2, lb / 2);
    const ua = norm(sub(c, a)), ub = norm(sub(b, c));
    if (dot(ua, ub) > 0.9995 || d < 0.5) { out.push(c); continue; }
    const s = addS(c, ua, -d), e = addS(c, ub, d);
    for (let k = 0; k <= seg; k++) {
      const t = k / seg, m = 1 - t;
      out.push(v(m * m * s.x + 2 * m * t * c.x + t * t * e.x, m * m * s.y + 2 * m * t * c.y + t * t * e.y));
    }
  }
  out.push(p[p.length - 1]);
  return out;
}

/** Arc-length sampler for a polyline. */
export class Path {
  readonly pts: V[];
  readonly cum: number[];
  readonly length: number;
  constructor(pts: V[]) {
    this.pts = pts.length ? pts : [v(0, 0)];
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) this.cum.push(this.cum[i - 1] + dist(this.pts[i], this.pts[i - 1]));
    this.length = this.cum[this.cum.length - 1];
  }
  /** Point and unit tangent at arc length s (clamped). */
  at(s: number): { p: V; t: V } {
    const P = this.pts;
    if (P.length < 2) return { p: P[0], t: v(1, 0) };
    const x = Math.max(0, Math.min(this.length, s));
    let i = 1;
    while (i < P.length - 1 && this.cum[i] < x) i++;
    const a = P[i - 1], b = P[i], L = this.cum[i] - this.cum[i - 1];
    const k = L > 1e-9 ? (x - this.cum[i - 1]) / L : 0;
    return { p: v(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k), t: norm(sub(b, a)) };
  }
  /** Arc length of the closest point to q. */
  project(q: V): { s: number; d: number } {
    let best = { s: 0, d: Infinity };
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.pts[i - 1], b = this.pts[i], ab = sub(b, a), L2 = dot(ab, ab);
      const k = L2 > 0 ? Math.max(0, Math.min(1, dot(sub(q, a), ab) / L2)) : 0;
      const d = dist(q, addS(a, ab, k));
      if (d < best.d) best = { s: this.cum[i - 1] + k * Math.sqrt(L2), d };
    }
    return best;
  }
  /** Vertices between arc lengths s0 and s1 (either order), endpoints included. */
  slice(s0: number, s1: number): V[] {
    const lo = Math.min(s0, s1), hi = Math.max(s0, s1);
    const out = [this.at(lo).p];
    for (let i = 0; i < this.pts.length; i++) if (this.cum[i] > lo + 1e-6 && this.cum[i] < hi - 1e-6) out.push(this.pts[i]);
    out.push(this.at(hi).p);
    return s0 <= s1 ? out : out.reverse();
  }
}

// ---- runway ----

export interface Runway {
  id: string;
  a: V; b: V;
  dir: V;          // unit a -> b
  length: number;
  width: number;
  heading: number; // a -> b, degrees true
  labels: [string, string]; // painted at a (landing towards b), at b
}

export function runwayOf(el: SiteElement, northDeg = 0): Runway | null {
  const p = el.path;
  if (!p || p.length < 2) return null;
  const a = p[0], b = p[p.length - 1];
  const L = dist(a, b);
  if (L < 50) return null;
  const dir = norm(sub(b, a));
  const heading = headingOf(dir.x, dir.y, northDeg);
  return { id: el.id, a, b, dir, length: L, width: el.width ?? RUNWAY_W, heading, labels: designations(heading) };
}

/** Distance from p to the runway centreline segment, and its along-runway position (from a). */
export function runwayDist(rw: Runway, p: V): { d: number; s: number; lat: number } {
  const s = dot(sub(p, rw.a), rw.dir);
  const lat = dot(sub(p, rw.a), right(rw.dir));
  const sc = Math.max(0, Math.min(rw.length, s));
  return { d: dist(p, addS(rw.a, rw.dir, sc)), s, lat };
}
const onRunway = (rws: Runway[], p: V, pad = 0) => rws.some(r => { const q = runwayDist(r, p); return q.s > -pad && q.s < r.length + pad && Math.abs(q.lat) < r.width / 2 + pad; });

export const CENTRELINE = { on: 30, off: 20, start: 69, width: 0.9 };

/** Centreline dashes [from, to] along the runway, centred between the designation numbers. */
export function centrelineDashes(length: number): [number, number][] {
  const { on, off, start } = CENTRELINE;
  const span = length - 2 * start;
  if (span < on) return [];
  const n = Math.floor((span + off) / (on + off));
  const used = n * on + (n - 1) * off;
  const s0 = start + (span - used) / 2;
  return Array.from({ length: n }, (_, i) => [s0 + i * (on + off), s0 + i * (on + off) + on] as [number, number]);
}

/** Threshold stripe count by runway width. */
export const thresholdBars = (w: number) => (w >= 60 ? 16 : w >= 45 ? 12 : w >= 30 ? 8 : w >= 23 ? 6 : 4);
/** Aiming point distance from the threshold by runway length. */
export const aimingAt = (L: number) => (L >= 2400 ? 400 : L >= 1200 ? 300 : L >= 800 ? 250 : 150);

// 7-segment glyphs in a w x h box, u to the right, v up (towards the far end of the runway).
const SEG: Record<string, string> = {
  '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg',
};
function digit(out: Quads, F: Frame, ch: string, s0: number, l0: number, w: number, h: number, t: number) {
  const box = (u0: number, u1: number, v0: number, v1: number) => rect(out, F, s0 + v0, s0 + v1, l0 + u0, l0 + u1);
  if (ch === '1') { box(w / 2 - t / 2, w / 2 + t / 2, 0, h); return; }
  const segs = SEG[ch] ?? '';
  const m0 = (h - t) / 2, m1 = (h + t) / 2;
  for (const s of segs) {
    if (s === 'a') box(0, w, h - t, h);
    if (s === 'd') box(0, w, 0, t);
    if (s === 'g') box(0, w, m0, m1);
    if (s === 'f') box(0, t, m0, h);
    if (s === 'b') box(w - t, w, m0, h);
    if (s === 'e') box(0, t, 0, m1);
    if (s === 'c') box(w - t, w, 0, m1);
  }
}

export const DIGIT = { h: 9, w: 4.2, stroke: 0.9, gap: 3 };

/** Runway number as 7-segment quads, read upright by a pilot heading along F.f, bottom edge at s0. */
export function numberQuads(out: Quads, F: Frame, label: string, s0: number) {
  const { w, h, stroke, gap } = DIGIT;
  const n = label.length;
  const total = n * w + (n - 1) * gap;
  for (let i = 0; i < n; i++) digit(out, F, label[i], s0, -total / 2 + i * (w + gap), w, h, stroke);
}

export interface RunwayPaint { white: Quads; rubber: Quads }

/** Threshold bars, numbers, touchdown zone, aiming points, centreline dashes and edge lines. */
export function runwayPaint(rw: Runway): RunwayPaint {
  const white: Quads = [], rubber: Quads = [];
  const W = rw.width, L = rw.length;
  const aim = aimingAt(L);
  for (const end of [0, 1]) {
    const F = end ? frame(rw.b, neg(rw.dir)) : frame(rw.a, rw.dir);
    // Threshold: n bars 30 m long, 1.8 m wide, within 3 m of the edges, a double gap on the centreline.
    const n = thresholdBars(W), bw = 1.8, span = W - 6;
    const g = (span - n * bw) / n;
    for (let i = 0; i < n / 2; i++) {
      const l0 = g + i * (bw + g);
      rect(white, F, 6, 36, l0, l0 + bw);
      rect(white, F, 6, 36, -l0 - bw, -l0);
    }
    numberQuads(white, F, rw.labels[end], 48);
    // Aiming point: two 50 x 8 m blocks, inner edges 18 m apart.
    if (L > 2 * (aim + 60)) {
      rect(white, F, aim, aim + 50, 9, 17);
      rect(white, F, aim, aim + 50, -17, -9);
    }
    // Touchdown zone: pairs every 150 m, 3-3-2-2-1-1 stripes a side, skipping the aiming point.
    const counts = [3, 3, 2, 2, 1, 1];
    for (let k = 0; k < counts.length; k++) {
      const s = 150 * (k + 1);
      if (s + 22.5 > L / 2 - 30) break;
      if (s + 22.5 > aim - 20 && s < aim + 70) continue;
      for (let j = 0; j < counts[k]; j++) {
        const l0 = 9 + j * 3.3;
        rect(white, F, s, s + 22.5, l0, l0 + 1.8);
        rect(white, F, s, s + 22.5, -l0 - 1.8, -l0);
      }
    }
    // Tyre rubber where wheels meet the runway.
    const r1 = Math.min(950, L / 2 - 40);
    if (r1 > 260) rect(rubber, F, 220, r1, -8, 8);
  }
  const A = frame(rw.a, rw.dir);
  for (const [s0, s1] of centrelineDashes(L)) rect(white, A, s0, s1, -CENTRELINE.width / 2, CENTRELINE.width / 2);
  rect(white, A, 0, L, W / 2 - 0.9, W / 2);
  rect(white, A, 0, L, -W / 2, -W / 2 + 0.9);
  return { white, rubber };
}

// ---- taxiways ----

export interface Taxiway { id: string; path: Path; width: number }

export function taxiwayOf(el: SiteElement): Taxiway | null {
  if (!el.path || el.path.length < 2) return null;
  const w = el.width ?? TAXIWAY_W;
  return { id: el.id, path: new Path(fillet(el.path, Math.max(30, w * 2.4))), width: w };
}

/** Left/right edge strip of a polyline as quads (mitred joints). */
export function ribbon(out: Quads, pts: V[], w: number) {
  if (pts.length < 2) return;
  const n = pts.map((p, i) => {
    const a = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]));
    const segA = i > 0 ? norm(sub(p, pts[i - 1])) : a;
    const cos = Math.max(0.35, dot(right(a), right(segA)));
    return v((right(a).x * w) / 2 / cos, (right(a).y * w) / 2 / cos);
  });
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    quad(out, addS(a, n[i - 1], -1), addS(a, n[i - 1], 1), addS(b, n[i], 1), addS(b, n[i], -1));
  }
}

export interface Hold { taxi: number; runway: number; s: number; p: V; f: V }

/** Where each taxiway crosses HOLD_DIST from a runway centreline, heading towards the runway. */
export function holdPoints(taxis: Taxiway[], rws: Runway[]): Hold[] {
  const out: Hold[] = [];
  taxis.forEach((tw, ti) => rws.forEach((rw, ri) => {
    const P = tw.path, step = 1;
    let prev = runwayDist(rw, P.at(0).p).d - HOLD_DIST;
    for (let s = step; s <= P.length + 1e-6; s += step) {
      const x = Math.min(s, P.length);
      const cur = runwayDist(rw, P.at(x).p).d - HOLD_DIST;
      if ((prev > 0) !== (cur > 0)) {
        const sc = x - step + (step * prev) / (prev - cur);
        const { p, t } = P.at(sc);
        out.push({ taxi: ti, runway: ri, s: sc, p, f: prev > 0 ? t : neg(t) });
      }
      prev = cur;
    }
  }));
  return out;
}

export interface TaxiPaint { yellow: Quads }

/** Centrelines (0.3 m so they hold up at distance), off the runway, plus pattern-A holding position lines. */
export function taxiPaint(taxis: Taxiway[], rws: Runway[], holds: Hold[]): Quads {
  const y: Quads = [];
  for (const tw of taxis) {
    const P = tw.path, piece = 3;
    for (let s = 0; s < P.length; s += piece) {
      const a = P.at(s).p, b = P.at(Math.min(P.length, s + piece)).p;
      const m = v((a.x + b.x) / 2, (a.y + b.y) / 2);
      if (onRunway(rws, m, 1)) continue;
      band(y, a, b, 0.3);
    }
  }
  for (const h of holds) {
    const w = taxis[h.taxi].width;
    const F = frame(h.p, h.f);
    rect(y, F, -2.1, -1.8, -w / 2, w / 2);
    rect(y, F, -1.5, -1.2, -w / 2, w / 2);
    for (let l = -w / 2; l < w / 2; l += 2.4) {
      const l1 = Math.min(w / 2, l + 1.5);
      rect(y, F, -0.9, -0.6, l, l1);
      rect(y, F, -0.3, 0, l, l1);
    }
  }
  return y;
}

// ---- aprons and stands ----

export interface Stand { c: V; heading: V; stop: V; entry: V }
export interface Apron { poly: V[]; stands: Stand[]; lane: [V, V] | null; laneDir: V }

/** Stands along the apron edge facing the nearest taxiway: lead-in line from the taxilane, stop bar, nose in. */
export function apronOf(poly: V[], taxis: Taxiway[], jet = JET): Apron {
  let best = -1, bestScore = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], L = dist(a, b);
    if (L < 5) continue;
    const mid = v((a.x + b.x) / 2, (a.y + b.y) / 2);
    const d = taxis.length ? Math.min(...taxis.map(t => t.path.project(mid).d)) : 0;
    const score = d - L * (taxis.length ? 0.05 : 1);
    if (score < bestScore) { bestScore = score; best = i; }
  }
  if (best < 0) return { poly, stands: [], lane: null, laneDir: v(1, 0) };
  const p0 = poly[best], p1 = poly[(best + 1) % poly.length];
  const u = norm(sub(p1, p0)), Lu = dist(p0, p1);
  let n = right(u);
  if (!pointInPoly(addS(addS(p0, u, Lu / 2), n, 1), poly)) n = neg(n);
  const depth = Math.max(...poly.map(q => dot(sub(q, p0), n)));
  const lane = 24, sd = jet.d + 8, pitch = jet.w + 10;
  const hasLane = depth >= lane + sd;
  const v0 = hasLane ? lane : 2;
  if (depth < v0 + sd - 2) return { poly, stands: [], lane: null, laneDir: u };
  const count = Math.min(14, Math.floor((Lu - 8) / pitch));
  const first = (Lu - count * pitch) / 2 + pitch / 2;
  const P = (s: number, t: number) => addS(addS(p0, u, s), n, t);
  const stands: Stand[] = [];
  for (let i = 0; i < count; i++) {
    const s = first + i * pitch;
    const corners = [P(s - pitch * 0.45, v0), P(s + pitch * 0.45, v0), P(s - pitch * 0.45, v0 + sd), P(s + pitch * 0.45, v0 + sd)];
    if (!corners.every(c => pointInPoly(c, poly))) continue;
    const vs = v0 + sd - 3;
    stands.push({ c: P(s, vs + 2 - jet.d / 2), heading: n, stop: P(s, vs), entry: P(s, hasLane ? lane / 2 : -12) });
  }
  return { poly, stands, lane: hasLane ? [P(6, lane / 2), P(Lu - 6, lane / 2)] : null, laneDir: u };
}

export function apronPaint(ap: Apron): Quads {
  const y: Quads = [];
  if (ap.lane) band(y, ap.lane[0], ap.lane[1], 0.3);
  for (const st of ap.stands) {
    band(y, ap.lane ? st.entry : addS(st.stop, st.heading, -(JET.d + 6)), st.stop, 0.3);
    rect(y, frame(st.stop, st.heading), -0.25, 0.25, -2.5, 2.5);
  }
  return y;
}

// ---- compass rose pad and engine-run pen ----

export const COMPASS_R = 15;

export function compassPad(c: V, d = 30): V[] {
  const R = d / 2 + 6;
  return Array.from({ length: 40 }, (_, i) => { const t = (i / 40) * Math.PI * 2; return v(c.x + Math.cos(t) * R, c.y + Math.sin(t) * R); });
}

/** 30 m ring, 12 ticks (cardinals longer), a centre ring and an N set outside the ring towards true north. */
export function compassPaint(c: V, northDeg = 0, d = 30): Quads {
  const w: Quads = [], R = d / 2, k = 48;
  const ring = (r: number, t: number, segs: number) => {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const P = (a: number, rr: number) => v(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr);
      quad(w, P(a0, r - t / 2), P(a1, r - t / 2), P(a1, r + t / 2), P(a0, r + t / 2));
    }
  };
  ring(R, 0.4, k);
  ring(1.6, 0.3, 16);
  for (let i = 0; i < 12; i++) {
    const f = dirOfBearing(i * 30, northDeg);
    band(w, addS(c, f, i % 3 === 0 ? R * 0.45 : R * 0.72), addS(c, f, R), 0.4);
  }
  const F = frame(addS(c, dirOfBearing(0, northDeg), R + 1.6), dirOfBearing(0, northDeg));
  const lw = 2.8, lh = 4, t = 0.55;
  const L = (uu: number, vv: number) => at(F, vv, uu - lw / 2);
  quad(w, L(0, 0), L(t, 0), L(t, lh), L(0, lh));
  quad(w, L(lw - t, 0), L(lw, 0), L(lw, lh), L(lw - t, lh));
  quad(w, L(0, lh), L(t * 1.3, lh), L(lw, 0), L(lw - t * 1.3, 0));
  return w;
}

export interface Box { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }
export interface Pen { pad: V[]; walls: Box[]; c: V; rot: number }

/** Blast wall U: high back wall (local -y, where the jet exhaust points) and sides stepping down to the open front. */
export function penOf(el: SiteElement): Pen | null {
  if (!el.position) return null;
  const w = el.size?.w ?? 26, d = el.size?.d ?? 32, h = el.size?.h ?? 6, t = 0.8;
  const rot = el.rotation ?? 0;
  const walls: Box[] = [
    { x0: -w / 2, x1: w / 2, y0: 0, y1: h, z0: -d / 2, z1: -d / 2 + t },
    ...[-1, 1].flatMap(sx => [
      { x0: sx < 0 ? -w / 2 : w / 2 - t, x1: sx < 0 ? -w / 2 + t : w / 2, y0: 0, y1: h, z0: -d / 2, z1: 0 },
      { x0: sx < 0 ? -w / 2 : w / 2 - t, x1: sx < 0 ? -w / 2 + t : w / 2, y0: 0, y1: h * 0.6, z0: 0, z1: d / 2 },
    ]),
  ];
  const c = el.position, r = (rot * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  const toPlan = (lx: number, ly: number) => v(c.x + lx * cs + ly * sn, c.y - lx * sn + ly * cs);
  const pad = [toPlan(-w / 2 - 3, -d / 2 - 1), toPlan(w / 2 + 3, -d / 2 - 1), toPlan(w / 2 + 3, d / 2 + 8), toPlan(-w / 2 - 3, d / 2 + 8)];
  return { pad, walls, c, rot };
}

// ---- edge lights ----

export type LightKind = 'edge' | 'threshold' | 'approach' | 'taxi';
export interface Light { p: V; kind: LightKind }

export function airfieldLights(rws: Runway[], taxis: Taxiway[]): Light[] {
  const out: Light[] = [];
  for (const rw of rws) {
    const A = frame(rw.a, rw.dir), W = rw.width;
    const n = Math.max(1, Math.round(rw.length / 60));
    for (let i = 0; i <= n; i++) for (const sd of [-1, 1]) out.push({ p: at(A, (rw.length * i) / n, sd * (W / 2 + 1.5)), kind: 'edge' });
    for (const end of [0, 1]) {
      const F = end ? frame(rw.b, neg(rw.dir)) : frame(rw.a, rw.dir);
      for (let l = -W / 2; l <= W / 2 + 1e-6; l += 3) out.push({ p: at(F, -1, l), kind: 'threshold' });
      // Approach lights: a centre row out to 600 m with a crossbar at 300 m.
      for (let s = 30; s <= 600; s += 30) for (const l of [-1.5, 0, 1.5]) out.push({ p: at(F, -s, l), kind: 'approach' });
      for (let l = -15; l <= 15; l += 2.5) out.push({ p: at(F, -300, l), kind: 'approach' });
    }
  }
  for (const tw of taxis) {
    const P = tw.path;
    for (let s = 0; s <= P.length; s += 30) {
      const { p, t } = P.at(s);
      for (const sd of [-1, 1]) {
        const q = addS(p, right(t), sd * (tw.width / 2 + 1));
        if (onRunway(rws, q, 4)) continue;
        if (taxis.some(o => o !== tw && o.path.project(q).d < o.width / 2 + 0.5)) continue;
        out.push({ p: q, kind: 'taxi' });
      }
    }
  }
  return out;
}

// ---- the whole field ----

export interface Field {
  runways: Runway[];
  taxis: Taxiway[];
  aprons: Apron[];
  holds: Hold[];
  compasses: { c: V; d: number }[];
  pens: Pen[];
  white: Quads;
  yellow: Quads;
  rubber: Quads;
  runwaySurf: Quads;
  taxiSurf: Quads;
  concrete: V[][];
  lights: Light[];
}

export function buildField(elements: SiteElement[], northDeg = 0): Field | null {
  const runways = elements.filter(e => e.kind === 'runway').map(e => runwayOf(e, northDeg)).filter((r): r is Runway => !!r);
  const taxis = elements.filter(e => e.kind === 'taxiway').map(taxiwayOf).filter((t): t is Taxiway => !!t);
  const aprons = elements.filter(e => e.kind === 'apron' && e.polygon && e.polygon.length > 2).map(e => apronOf(e.polygon!, taxis));
  const compasses = elements.filter(e => e.kind === 'compass' && e.position).map(e => ({ c: e.position!, d: e.size?.w ?? 30 }));
  const pens = elements.filter(e => e.kind === 'pen').map(penOf).filter((p): p is Pen => !!p);
  if (!runways.length && !taxis.length && !aprons.length && !compasses.length && !pens.length) return null;

  const holds = holdPoints(taxis, runways);
  const white: Quads = [], rubber: Quads = [], runwaySurf: Quads = [], taxiSurf: Quads = [];
  for (const rw of runways) {
    const p = runwayPaint(rw);
    white.push(...p.white);
    rubber.push(...p.rubber);
    rect(runwaySurf, frame(rw.a, rw.dir), -3, rw.length + 3, -rw.width / 2 - 1.5, rw.width / 2 + 1.5);
  }
  for (const tw of taxis) ribbon(taxiSurf, tw.path.pts, tw.width);
  const yellow = taxiPaint(taxis, runways, holds);
  for (const ap of aprons) yellow.push(...apronPaint(ap));
  for (const c of compasses) white.push(...compassPaint(c.c, northDeg, c.d));
  const concrete = [...aprons.map(a => a.poly), ...compasses.map(c => compassPad(c.c, c.d)), ...pens.map(p => p.pad)];
  return { runways, taxis, aprons, holds, compasses, pens, white, yellow, rubber, runwaySurf, taxiSurf, concrete, lights: airfieldLights(runways, taxis) };
}

// ---- sortie: tow, taxi, hold, line up, take off, climb ----

export interface SortieStart { p: V; heading: V; out: V }

export interface Sortie {
  tow: Path;
  towReverse: boolean;
  taxi: Path;
  lineup: Path;
  roll: { o: V; dir: V; length: number };
  /** Index of the stand the jet leaves from (hidden from the parked set), or -1. */
  apron: number;
  stand: number;
}

interface Line { pts: V[]; path: Path; reach: number }

/** Shortest route over taxiway centrelines and apron taxilanes from `from` to the hold point. */
function route(lines: Line[], links: [V, V][], from: V, to: { line: number; s: number }): V[] | null {
  const cuts: { line: number; s: number }[][] = lines.map(l => l.path.cum.map(s => ({ line: -1, s })));
  const extra: [V, V][] = [...links];
  // Crossings between lines.
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const A = lines[i].pts, B = lines[j].pts;
    for (let a = 1; a < A.length; a++) for (let b = 1; b < B.length; b++) {
      const p = A[a - 1], r = sub(A[a], p), q = B[b - 1], s = sub(B[b], q);
      const den = r.x * s.y - r.y * s.x;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((q.x - p.x) * s.y - (q.y - p.y) * s.x) / den, u = ((q.x - p.x) * r.y - (q.y - p.y) * r.x) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      cuts[i].push({ line: -1, s: lines[i].path.cum[a - 1] + t * len(r) });
      cuts[j].push({ line: -1, s: lines[j].path.cum[b - 1] + u * len(s) });
    }
  }
  // Ends that stop short of (or on) another line join it at the closest point.
  const attach = (p: V, skip: number, maxD: number) => {
    let best: { i: number; s: number; d: number } | null = null;
    lines.forEach((l, i) => { if (i === skip) return; const pr = l.path.project(p); if (pr.d < maxD && (!best || pr.d < best.d)) best = { i, s: pr.s, d: pr.d }; });
    if (!best) return;
    const b = best as { i: number; s: number; d: number };
    cuts[b.i].push({ line: -1, s: b.s });
    extra.push([p, lines[b.i].path.at(b.s).p]);
  };
  // Taxiway ends join only what they touch; apron taxilanes reach out to the nearest taxiway.
  lines.forEach((l, i) => { const r = l.reach; attach(l.pts[0], i, r); attach(l.pts[l.pts.length - 1], i, r); });
  attach(from, -1, 1e9);
  cuts[to.line].push({ line: -1, s: to.s });

  const nodes: V[] = [];
  const id = (p: V) => { const k = nodes.findIndex(q => dist(q, p) < 0.6); if (k >= 0) return k; nodes.push(p); return nodes.length - 1; };
  const adj: Map<number, number>[] = [];
  const link = (a: number, b: number) => {
    if (a === b) return;
    const d = dist(nodes[a], nodes[b]);
    (adj[a] ??= new Map()).set(b, Math.min(d, adj[a].get(b) ?? Infinity));
    (adj[b] ??= new Map()).set(a, Math.min(d, adj[b].get(a) ?? Infinity));
  };
  lines.forEach((l, i) => {
    const ss = [...new Set(cuts[i].map(c => Math.round(c.s * 100) / 100))].sort((a, b) => a - b);
    for (let k = 1; k < ss.length; k++) link(id(l.path.at(ss[k - 1]).p), id(l.path.at(ss[k]).p));
  });
  for (const [a, b] of extra) link(id(a), id(b));
  const src = id(from), dst = id(lines[to.line].path.at(to.s).p);
  const D = nodes.map(() => Infinity), prev = nodes.map(() => -1), done = nodes.map(() => false);
  D[src] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < nodes.length; i++) if (!done[i] && D[i] < Infinity && (u < 0 || D[i] < D[u])) u = i;
    if (u < 0 || u === dst) break;
    done[u] = true;
    adj[u]?.forEach((w, n) => { if (D[u] + w < D[n]) { D[n] = D[u] + w; prev[n] = u; } });
  }
  if (D[dst] === Infinity) return null;
  const out: V[] = [];
  for (let k = dst; k >= 0; k = prev[k]) out.push(nodes[k]);
  return out.reverse();
}

export function planSortie(field: Field, start?: SortieStart, jet = JET): Sortie | null {
  const { runways, taxis, aprons, holds } = field;
  if (!runways.length) return null;

  // Line-up candidates: each hold point, continuing along its taxiway to the runway.
  interface Cand { hold: Hold | null; hp: V; lineup: V[]; o: V; dir: V; avail: number; rw: Runway }
  const cands: Cand[] = [];
  for (const h of holds) {
    const tw = taxis[h.taxi], rw = runways[h.runway], P = tw.path;
    const sgn = dot(h.f, P.at(h.s).t) > 0 ? 1 : -1;
    let sJ = h.s, dJ = Infinity;
    for (let s = h.s; s >= 0 && s <= P.length; s += sgn * 2) {
      const d = runwayDist(rw, P.at(s).p).d;
      if (d < dJ) { dJ = d; sJ = s; } else if (d > dJ + 5) break;
    }
    const sHold = h.s - sgn * (jet.d / 2 + 4);
    if (sHold < 0 || sHold > P.length) continue;
    const q = runwayDist(rw, P.at(sJ).p);
    const sOn = Math.max(0, Math.min(rw.length, q.s));
    const J = addS(rw.a, rw.dir, sOn);
    for (const dirSign of [1, -1]) {
      const avail = dirSign > 0 ? rw.length - sOn : sOn;
      const dir = dirSign > 0 ? rw.dir : neg(rw.dir);
      const o = addS(J, dir, Math.min(60, avail * 0.1));
      cands.push({ hold: { ...h, s: sHold }, hp: P.at(sHold).p, lineup: [...P.slice(sHold, sJ), J, o], o, dir, avail: avail - 60, rw });
    }
  }
  if (!cands.length) {
    // No taxiway reaches the runway: hold beside the nearer end and roll the full length.
    const rw = runways[0];
    const ref = start?.p ?? (aprons.find(a => a.stands.length)?.stands[0].c ?? rw.a);
    const atA = dist(ref, rw.a) <= dist(ref, rw.b);
    const end = atA ? rw.a : rw.b, dir = atA ? rw.dir : neg(rw.dir);
    const side = runwayDist(rw, ref).lat >= 0 ? 1 : -1;
    const J = addS(end, dir, 40);
    const hp = addS(J, right(rw.dir), side * HOLD_DIST);
    cands.push({ hold: null, hp, lineup: [hp, J, addS(J, dir, 60)], o: addS(J, dir, 60), dir, avail: rw.length - 100, rw });
  }
  const best = cands.reduce((a, b) => (b.avail > a.avail ? b : a));

  // Where the jet starts: a hangar door when given, else the stand closest to the hold point.
  let tow: V[], towReverse: boolean, apronIdx = -1, standIdx = -1;
  const lines: Line[] = taxis.map(t => ({ pts: t.path.pts, path: t.path, reach: t.width + 12 }));
  const links: [V, V][] = [];
  aprons.forEach(a => { if (a.lane) lines.push({ pts: a.lane, path: new Path(a.lane), reach: 160 }); });
  if (start) {
    const door = start.p;
    tow = [addS(door, start.out, -(jet.d / 2 + 3)), door, addS(door, start.out, 28)];
    towReverse = false;
  } else {
    let bd = Infinity;
    aprons.forEach((a, ai) => a.stands.forEach((st, si) => { const d = dist(st.c, best.hp); if (d < bd) { bd = d; apronIdx = ai; standIdx = si; } }));
    if (apronIdx < 0) {
      // Nothing to leave from: start on the nearest taxiway point to the hold.
      const p = best.hp;
      tow = [addS(p, neg(best.dir), 1), p];
      towReverse = false;
    } else {
      const ap = aprons[apronIdx], st = ap.stands[standIdx];
      const toHold = dot(sub(best.hp, st.entry), ap.laneDir) >= 0 ? ap.laneDir : neg(ap.laneDir);
      // Pushback: tail first out to the taxilane, swinging so the nose ends up facing the way out.
      tow = fillet([st.c, st.entry, addS(st.entry, toHold, -(jet.d * 0.9))], 12, 8);
      towReverse = true;
    }
  }
  const towEnd = tow[tow.length - 1];
  let taxiPts: V[] | null = null;
  if (best.hold && lines.length) taxiPts = route(lines, links, towEnd, { line: best.hold.taxi, s: best.hold.s });
  const taxi = fillet(taxiPts && taxiPts.length > 1 ? taxiPts : [towEnd, best.hp], 22, 8);
  const lineup = fillet(best.lineup, 30, 10);
  const rollLen = Math.max(300, Math.min(1000, best.avail - 80));
  return {
    tow: new Path(tow), towReverse, taxi: new Path(taxi), lineup: new Path(lineup),
    roll: { o: best.o, dir: best.dir, length: rollLen }, apron: apronIdx, stand: standIdx,
  };
}

/** Seconds per phase. Ground phases are time-lapsed; the roll and climb keep their physics at one fixed speed-up. */
export const PHASES = { tow: 5, release: 1, taxi: 9, hold: 1.5, lineup: 3, roll: 14, climb: 6.5 };
export const LOOP = Object.values(PHASES).reduce((a, b) => a + b, 0);
export const V_ROTATE = 75;
export const CLIMB_DEG = 8;

export interface Pose { x: number; y: number; alt: number; hx: number; hy: number; pitch: number; opacity: number; tug: { x: number; y: number; hx: number; hy: number } | null }

/** Trapezoid velocity profile: speed up over the first `a`, cruise, slow down over the last `a`. */
export function trapezoid(x: number, a = 0.2): number {
  const t = Math.max(0, Math.min(1, x)), vm = 1 / (1 - a);
  if (t < a) return (0.5 * vm * t * t) / a;
  if (t < 1 - a) return 0.5 * vm * a + vm * (t - a);
  return 1 - (0.5 * vm * (1 - t) * (1 - t)) / a;
}
const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

export function sortiePose(S: Sortie, time: number, jet = JET): Pose {
  let t = ((time % LOOP) + LOOP) % LOOP;
  const ph = PHASES;
  const nose = (p: V, h: V) => addS(p, h, jet.d / 2 + 2.6);
  const towPose = (k: number) => {
    const { p, t: tg } = S.tow.at(S.tow.length * k);
    return { p, h: S.towReverse ? neg(tg) : tg };
  };
  const end = towPose(1);
  const tugAt = (p: V, h: V) => { const n = nose(p, h); return { x: n.x, y: n.y, hx: -h.x, hy: -h.y }; };
  const parkedTug = tugAt(end.p, end.h);
  const pose = (p: V, h: V, extra: Partial<Pose> = {}): Pose => ({ x: p.x, y: p.y, alt: 0, hx: h.x, hy: h.y, pitch: 0, opacity: 1, tug: parkedTug, ...extra });

  if (t < ph.tow) { const q = towPose(smooth(t / ph.tow)); return pose(q.p, q.h, { tug: tugAt(q.p, q.h) }); }
  t -= ph.tow;
  if (t < ph.release) return pose(end.p, end.h);
  t -= ph.release;
  if (t < ph.taxi) { const q = S.taxi.at(S.taxi.length * trapezoid(t / ph.taxi, 0.18)); return pose(q.p, q.t); }
  t -= ph.taxi;
  if (t < ph.hold) { const q = S.taxi.at(S.taxi.length); return pose(q.p, q.t); }
  t -= ph.hold;
  if (t < ph.lineup) { const q = S.lineup.at(S.lineup.length * trapezoid(t / ph.lineup, 0.3)); return pose(q.p, q.t, { tug: null }); }
  t -= ph.lineup;
  // Roll: constant acceleration to V_ROTATE over the roll length, played at a fixed speed-up.
  const L = S.roll.length, a = (V_ROTATE * V_ROTATE) / (2 * L), real = (2 * L) / V_ROTATE, k = real / ph.roll;
  if (t < ph.roll) {
    const tr = t * k, s = 0.5 * a * tr * tr;
    const pitch = ((10 * Math.PI) / 180) * smooth((s - 0.82 * L) / (0.18 * L));
    const p = addS(S.roll.o, S.roll.dir, s);
    return pose(p, S.roll.dir, { pitch, alt: (jet.d / 2) * Math.sin(pitch) * 0.55, tug: null });
  }
  t -= ph.roll;
  const tc = Math.min(t, ph.climb) * k, d = V_ROTATE * tc + 0.9 * tc * tc;
  const alt = (Math.tan((CLIMB_DEG * Math.PI) / 180) * d * d) / (d + 160);
  const pitch = ((10 + 1.5 * smooth(tc / 6)) * Math.PI) / 180;
  const p = addS(S.roll.o, S.roll.dir, L + d);
  return pose(p, S.roll.dir, { pitch, alt: alt + (jet.d / 2) * Math.sin(pitch) * 0.55, opacity: 1 - smooth((t - (ph.climb - 2.5)) / 2.3), tug: null });
}
