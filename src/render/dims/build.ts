import type { Item, Opening, Project, Vec2, Zone } from '../../core/types';
import { polygonArea, rad, toPlan } from '../../core/geometry';
import { corridorWidth, nearestGaps } from '../../analysis/checks';

// CAD-style dimensions from the live model. Pure: plan coordinates in, line/arrow/text lists out.
// Sizes are in screen pixels and scaled by mpp (plan metres per pixel) so the drawing stays crisp at any zoom.

export type Tone = 0 | 1 | 2; // ink, accent (selection), warn
export type Rect = { x0: number; y0: number; x1: number; y1: number };
export interface DimText { x: number; y: number; angle: number; text: string; tone: Tone }
export interface DimsOut {
  lines: number[];      // x0, y0, x1, y1 per segment
  lineTone: Tone[];
  tris: number[];       // x, y per vertex, 3 vertices per arrowhead
  triTone: Tone[];
  texts: DimText[];
}

export const PX = { font: 10, tier: 22, ext: 3, over: 4, arrowL: 7, arrowW: 2.3, tick: 4, textGap: 3, sel: 18, inner: 12 };

interface Spec {
  a: Vec2; b: Vec2;           // dimension line ends
  fa?: Vec2; fb?: Vec2;       // measured feature points: extension lines run from these to the line
  ticks?: boolean;            // witness ticks across the ends instead of extension lines
  text: string;
  side: Vec2;                 // where the text prefers to sit
  tone: Tone;
  prio: number;               // higher claims its text spot first
}

export const mm = (m: number) => String(Math.round(m * 1000)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

let ctx: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();
export function textPx(s: string) {
  let v = widths.get(s);
  if (v === undefined) {
    if (ctx === undefined) ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    if (ctx) { ctx.font = `400 ${PX.font}px Roboto, Inter, ui-sans-serif, system-ui, sans-serif`; v = ctx.measureText(s).width; }
    else v = s.length * PX.font * 0.56;
    widths.set(s, v);
  }
  return v;
}

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2, k = 1): Vec2 => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const len = (v: Vec2) => Math.hypot(v.x, v.y);
const unit = (v: Vec2): Vec2 => { const l = len(v) || 1; return { x: v.x / l, y: v.y / l }; };
const hits = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Which perimeter side an opening sits on, or null for an inside wall. */
function sideOf(o: Opening, W: number, D: number, tol: number): 'n' | 'e' | 's' | 'w' | null {
  const mx = (o.a.x + o.b.x) / 2, my = (o.a.y + o.b.y) / 2;
  const horiz = Math.abs(o.b.x - o.a.x) >= Math.abs(o.b.y - o.a.y);
  if (horiz && Math.abs(my) < tol) return 'n';
  if (horiz && Math.abs(my - D) < tol) return 's';
  if (!horiz && Math.abs(mx) < tol) return 'w';
  if (!horiz && Math.abs(mx - W) < tol) return 'e';
  return null;
}

/** Breakpoints along one wall: corners plus every opening edge, merged within a millimetre. */
function chain(spans: [number, number][], total: number) {
  const pts = [0, total];
  for (const [s0, s1] of spans) pts.push(Math.max(0, Math.min(total, s0)), Math.max(0, Math.min(total, s1)));
  pts.sort((a, b) => a - b);
  const out: number[] = [];
  for (const p of pts) if (!out.length || p - out[out.length - 1] > 1e-3) out.push(p);
  return out.map((p, i) => {
    const m = i + 1 < out.length ? (p + out[i + 1]) / 2 : NaN;
    return { p, door: spans.some(([s0, s1]) => m > s0 && m < s1) };
  });
}

function hallSpecs(p: Project, mpp: number, withChains: boolean): Spec[] {
  const { width: W, depth: D } = p.hall;
  const t = p.hall.walls.reduce((m, w) => Math.max(m, w.thickness), 0.2);
  const face = t / 2;
  const tier = PX.tier * mpp;
  const out: Spec[] = [];
  const spans: Record<'n' | 'e' | 's' | 'w', [number, number][]> = { n: [], e: [], s: [], w: [] };
  const inner: Opening[] = [];
  for (const o of withChains ? p.hall.openings : []) {
    const s = sideOf(o, W, D, Math.max(0.35, face + 0.05));
    if (!s) { inner.push(o); continue; }
    const along = s === 'n' || s === 's' ? [o.a.x, o.b.x] : [o.a.y, o.b.y];
    spans[s].push([Math.min(along[0], along[1]), Math.max(along[0], along[1])]);
  }
  // Each side: [axis length, point on the side for a coordinate, outward normal].
  const sides = {
    n: { L: W, at: (u: number, off: number): Vec2 => ({ x: u, y: -off }), n: { x: 0, y: -1 } },
    s: { L: W, at: (u: number, off: number): Vec2 => ({ x: u, y: D + off }), n: { x: 0, y: 1 } },
    w: { L: D, at: (u: number, off: number): Vec2 => ({ x: -off, y: u }), n: { x: -1, y: 0 } },
    e: { L: D, at: (u: number, off: number): Vec2 => ({ x: W + off, y: u }), n: { x: 1, y: 0 } },
  };
  for (const k of ['n', 's', 'w', 'e'] as const) {
    const sd = sides[k];
    const hasChain = spans[k].length > 0;
    if (hasChain) {
      const pts = chain(spans[k], sd.L);
      for (let i = 0; i + 1 < pts.length; i++) {
        const u0 = pts[i].p, u1 = pts[i + 1].p;
        out.push({
          a: sd.at(u0, face + tier), b: sd.at(u1, face + tier), fa: sd.at(u0, face), fb: sd.at(u1, face),
          text: mm(u1 - u0), side: sd.n, tone: pts[i].door ? 1 : 0, prio: pts[i].door ? 2 : 1,
        });
      }
    }
    // Overall size outermost on the north and west sides, like a drawing title block reads.
    if (k === 'n' || k === 'w') {
      const off = face + tier * (hasChain ? 2 : 1);
      out.push({ a: sd.at(0, off), b: sd.at(sd.L, off), fa: sd.at(0, face), fb: sd.at(sd.L, face), text: mm(sd.L), side: sd.n, tone: 0, prio: 3 });
    }
  }
  for (const o of inner) {
    const d = unit(sub(o.b, o.a));
    let n = { x: -d.y, y: d.x };
    if (n.y > 1e-6 || (Math.abs(n.y) < 1e-6 && n.x > 0)) n = { x: -n.x, y: -n.y }; // text towards north / west
    const off = PX.inner * mpp;
    out.push({ a: add(o.a, n, off), b: add(o.b, n, off), fa: o.a, fb: o.b, text: mm(len(sub(o.b, o.a))), side: n, tone: 1, prio: 2 });
  }
  return out;
}

/** Free width across the largest corridor at its narrowest point. */
function corridorSpec(p: Project): Spec | null {
  let main: Zone | null = null, best = 0;
  for (const z of p.zones) {
    if (z.kind !== 'corridor' || z.polygon.length < 3) continue;
    const a = polygonArea(z.polygon);
    if (a > best) { best = a; main = z; }
  }
  if (!main) return null;
  const w = corridorWidth(p, main);
  if (w.min <= 1e-3) return null;
  let ax = { x: 1, y: 0 }, top = -1;
  for (let i = 0; i < main.polygon.length; i++) {
    const e = sub(main.polygon[(i + 1) % main.polygon.length], main.polygon[i]);
    if (len(e) > top + 1e-9) { top = len(e); ax = unit(e); }
  }
  const c = { x: -ax.y, y: ax.x };
  // Nothing narrows it: measure at the middle rather than at the first sample by the end wall.
  const across = main.polygon.map(q => q.x * c.x + q.y * c.y);
  const free = w.min >= Math.max(...across) - Math.min(...across) - 1e-3;
  const mid = main.polygon.reduce((s, q) => add(s, q, 1 / main!.polygon.length), { x: 0, y: 0 });
  const at = free ? add(add(mid, c, -(mid.x * c.x + mid.y * c.y)), c, (Math.max(...across) + Math.min(...across)) / 2) : w.at;
  return {
    a: add(at, c, -w.min / 2), b: add(at, c, w.min / 2), ticks: true,
    text: `${mm(w.min)} clear`, side: ax, tone: w.ok ? 0 : 2, prio: 4,
  };
}

/** Selected item: W and D along two edges (south and west first, away from the name tag), then the gaps around it. */
function itemSpecs(p: Project, it: Item, mpp: number): Spec[] {
  const t = rad(it.rotation);
  const u = { x: Math.cos(t), y: -Math.sin(t) };   // local +x in plan
  const v = { x: Math.sin(t), y: Math.cos(t) };    // local +y in plan
  const score = (n: Vec2) => n.y - n.x * 0.5;
  const hw = it.size.w / 2, hd = it.size.d / 2;
  const off = PX.sel * mpp;
  const out: Spec[] = [];
  const sv = score(v) >= score({ x: -v.x, y: -v.y }) ? 1 : -1;
  const nW = { x: v.x * sv, y: v.y * sv };
  const w0 = toPlan(it, -hw, hd * sv), w1 = toPlan(it, hw, hd * sv);
  out.push({ a: add(w0, nW, off), b: add(w1, nW, off), fa: w0, fb: w1, text: mm(it.size.w), side: nW, tone: 1, prio: 7 });
  const su = score(u) >= score({ x: -u.x, y: -u.y }) ? 1 : -1;
  const nD = { x: u.x * su, y: u.y * su };
  const d0 = toPlan(it, hw * su, -hd), d1 = toPlan(it, hw * su, hd);
  out.push({ a: add(d0, nD, off), b: add(d1, nD, off), fa: d0, fb: d1, text: mm(it.size.d), side: nD, tone: 1, prio: 7 });
  for (const g of nearestGaps(p, it.id)) {
    if (g.distance < 5e-4) continue;
    const d = unit(sub(g.to, g.from));
    out.push({ a: g.from, b: g.to, ticks: true, text: mm(g.distance), side: { x: d.y, y: -d.x }, tone: 1, prio: 6 });
  }
  return out;
}

/** Text frame for a line direction: readable from the bottom or the right, like a drawing. */
function frame(dir: Vec2) {
  let phi = Math.atan2(-dir.y, dir.x);
  if (phi > Math.PI / 2 + 1e-6) phi -= Math.PI;
  else if (phi <= -Math.PI / 2 + 1e-6) phi += Math.PI;
  const r = { x: Math.cos(phi), y: -Math.sin(phi) };   // reading direction in plan
  const up = { x: -Math.sin(phi), y: -Math.cos(phi) }; // glyph up in plan
  return { phi, r, up };
}

export interface BuildOpts { mpp: number; selected: Item | null; chains: boolean; corridor: boolean; obstacles: Rect[] }

export function buildDims(p: Project, o: BuildOpts): DimsOut {
  const { mpp } = o;
  const specs = hallSpecs(p, mpp, o.chains);
  if (o.corridor) { const c = corridorSpec(p); if (c) specs.push(c); }
  if (o.selected) specs.push(...itemSpecs(p, o.selected, mpp));
  specs.sort((a, b) => b.prio - a.prio);

  const out: DimsOut = { lines: [], lineTone: [], tris: [], triTone: [], texts: [] };
  const line = (a: Vec2, b: Vec2, tone: Tone) => { out.lines.push(a.x, a.y, b.x, b.y); out.lineTone.push(tone); };
  const arrow = (tip: Vec2, back: Vec2, tone: Tone) => {
    const d = unit(sub(back, tip)), n = { x: -d.y, y: d.x };
    const base = add(tip, d, PX.arrowL * mpp), w = PX.arrowW * mpp;
    const l = add(base, n, w), r = add(base, n, -w);
    out.tris.push(tip.x, tip.y, l.x, l.y, r.x, r.y);
    out.triTone.push(tone);
  };
  const placed: Rect[] = [];
  const th = PX.font * 1.2 * mpp, pad = 1.5 * mpp;

  for (const s of specs) {
    const v = sub(s.b, s.a), L = len(v);
    if (L < 1e-4) continue;
    const d = unit(v);
    const lenPx = L / mpp;
    const inside = lenPx >= PX.arrowL * 2 + 6;
    // Line, extended past the ends when the arrows sit outside a short span.
    const reach = inside ? 0 : (PX.arrowL + 4) * mpp;
    line(add(s.a, d, -reach), add(s.b, d, reach), s.tone);
    if (inside) { arrow(s.a, s.b, s.tone); arrow(s.b, s.a, s.tone); }
    else { arrow(s.a, add(s.a, d, -1), s.tone); arrow(s.b, add(s.b, d, 1), s.tone); }
    if (s.ticks) {
      const n = { x: -d.y * PX.tick * mpp, y: d.x * PX.tick * mpp };
      line(add(s.a, n), add(s.a, n, -1), s.tone);
      line(add(s.b, n), add(s.b, n, -1), s.tone);
    }
    for (const [f, e] of [[s.fa, s.a], [s.fb, s.b]] as const) {
      if (!f) continue;
      const g = sub(e, f), gl = len(g);
      if (gl < PX.ext * mpp) continue;
      const gd = unit(g);
      line(add(f, gd, PX.ext * mpp), add(e, gd, PX.over * mpp), s.tone);
    }

    // Text: beside the middle, then the other side, then along the line, then past either end.
    const { phi, r, up } = frame(d);
    const tw = textPx(s.text) * mpp;
    const hx = Math.abs(r.x) * tw / 2 + Math.abs(up.x) * th / 2 + pad;
    const hy = Math.abs(r.y) * tw / 2 + Math.abs(up.y) * th / 2 + pad;
    const nrm = { x: -d.y, y: d.x };
    const sgn = nrm.x * s.side.x + nrm.y * s.side.y >= 0 ? 1 : -1;
    const n1 = { x: nrm.x * sgn, y: nrm.y * sgn }, n2 = { x: -n1.x, y: -n1.y };
    const offText = PX.textGap * mpp + th / 2;
    const mid = add(s.a, v, 0.5);
    const cands: Vec2[] = [add(mid, n1, offText), add(mid, n2, offText)];
    if (lenPx > textPx(s.text) * 2.4) for (const k of [0.25, 0.75]) cands.push(add(add(s.a, v, k), n1, offText), add(add(s.a, v, k), n2, offText));
    const beyond = reach + PX.arrowL * mpp + 3 * mpp + tw / 2;
    cands.push(add(s.b, d, beyond), add(s.a, d, -beyond), add(mid, n1, offText + th * 1.1));
    for (const c of cands) {
      const box = { x0: c.x - hx, y0: c.y - hy, x1: c.x + hx, y1: c.y + hy };
      if (o.obstacles.some(q => hits(box, q)) || placed.some(q => hits(box, q))) continue;
      placed.push(box);
      out.texts.push({ x: c.x, y: c.y, angle: phi, text: s.text, tone: s.tone });
      break;
    }
  }
  return out;
}
