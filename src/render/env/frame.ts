import * as THREE from 'three';
import { create } from 'zustand';
import type { Building, Vec2 } from '../../core/types';
import { toSite } from '../../core/site';
import { compassToSite } from '../../env/geo';

// Shared helpers for the environment layer: compass frame, local clock, tiny canvas sprites and map state.

export const noRaycast = () => {};

/** Unit vector (site coords) pointing towards a compass bearing (deg clockwise from true north). */
export function bearingToSite(bearingDeg: number, northDeg: number): Vec2 {
  const t = (bearingDeg * Math.PI) / 180;
  return compassToSite(Math.sin(t), Math.cos(t), northDeg);
}

/** Outward unit normal (site coords) of the hall wall an opening sits on, plus its midpoint on the site. */
export function openingFrame(b: Building, a: Vec2, c: Vec2): { mid: Vec2; out: Vec2; side: 'n' | 's' | 'e' | 'w' } | null {
  const { width: w, depth: d } = b.doc.hall;
  const tol = 0.4;
  const on = (f: (v: Vec2) => number) => Math.abs(f(a)) < tol && Math.abs(f(c)) < tol;
  let side: 'n' | 's' | 'e' | 'w' | null = null, local: Vec2 = { x: 0, y: 0 };
  if (on(v => v.y)) { side = 'n'; local = { x: 0, y: -1 }; }
  else if (on(v => v.y - d)) { side = 's'; local = { x: 0, y: 1 }; }
  else if (on(v => v.x)) { side = 'w'; local = { x: -1, y: 0 }; }
  else if (on(v => v.x - w)) { side = 'e'; local = { x: 1, y: 0 }; }
  if (!side) return null;
  const m = toSite(b, { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 });
  const o = toSite(b, { x: (a.x + c.x) / 2 + local.x, y: (a.y + c.y) / 2 + local.y });
  return { mid: m, out: { x: o.x - m.x, y: o.y - m.y }, side };
}

/** The four facades of a building: site endpoints and outward normal. */
export function facades(b: Building) {
  const { width: w, depth: d } = b.doc.hall;
  const sides: { key: 'n' | 's' | 'e' | 'w'; a: Vec2; b: Vec2; n: Vec2 }[] = [
    { key: 'n', a: { x: 0, y: 0 }, b: { x: w, y: 0 }, n: { x: 0, y: -1 } },
    { key: 'e', a: { x: w, y: 0 }, b: { x: w, y: d }, n: { x: 1, y: 0 } },
    { key: 's', a: { x: w, y: d }, b: { x: 0, y: d }, n: { x: 0, y: 1 } },
    { key: 'w', a: { x: 0, y: d }, b: { x: 0, y: 0 }, n: { x: -1, y: 0 } },
  ];
  return sides.map(s => {
    const a = toSite(b, s.a), c = toSite(b, s.b), o = toSite(b, { x: s.a.x + s.n.x, y: s.a.y + s.n.y });
    return { key: s.key, a, b: c, out: { x: o.x - a.x, y: o.y - a.y } };
  });
}

// ---- local clock ----

/** Minutes the place's local clock is ahead of UTC at this instant (IANA zone, else solar offset from longitude). */
export function tzOffsetMin(t: number, timeZone?: string, lon = 0): number {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(new Date(t));
      const g = (k: string) => Number(parts.find(p => p.type === k)?.value ?? 0);
      const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second'));
      return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60000);
    } catch { /* unknown zone: fall through */ }
  }
  return Math.round(lon / 15) * 60;
}

/** UTC instant of local midnight for the local day containing t. */
export function localMidnight(t: number, timeZone?: string, lon = 0): number {
  const off = tzOffsetMin(t, timeZone, lon) * 60000;
  return Math.floor((t + off) / 864e5) * 864e5 - off;
}

export function fmtClock(t: number, timeZone?: string, lon = 0): string {
  const d = new Date(t + tzOffsetMin(t, timeZone, lon) * 60000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

export function localMonth(t: number, timeZone?: string, lon = 0): number {
  return new Date(t + tzOffsetMin(t, timeZone, lon) * 60000).getUTCMonth();
}

/** Same local clock time and day of month, moved to another month of the same year. */
export function withMonth(t: number, month: number, timeZone?: string, lon = 0): number {
  const off = tzOffsetMin(t, timeZone, lon) * 60000;
  const d = new Date(t + off);
  const day = Math.min(d.getUTCDate(), 28);
  const local = Date.UTC(d.getUTCFullYear(), month, day, d.getUTCHours(), d.getUTCMinutes());
  return local - tzOffsetMin(local - off, timeZone, lon) * 60000;
}

// ---- canvas sprites ----

const texCache = new Map<string, THREE.CanvasTexture>();
export function spriteTex(key: string, size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void) {
  const hit = texCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(key, t);
  return t;
}

export const glowTex = () => spriteTex('env-glow', 128, (ctx, s) => {
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
});

/** Vertical fade: opaque at the bottom, clear at the top (facade glow). */
export const fadeTex = () => spriteTex('env-fade', 64, (ctx, s) => {
  const g = ctx.createLinearGradient(0, s, 0, 0);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
});

export type Glyph = 'check' | 'half' | 'cross' | 'sun';
/** Round categorical badge: coloured disc, white ring, white glyph. */
export const badgeTex = (color: string, glyph: Glyph) => spriteTex(`env-badge-${color}-${glyph}`, 96, (ctx, s) => {
  const c = s / 2;
  ctx.beginPath(); ctx.arc(c, c, s * 0.46, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.beginPath(); ctx.arc(c, c, s * 0.39, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = '#ffffff'; ctx.fillStyle = '#ffffff';
  ctx.lineWidth = s * 0.08; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath();
  if (glyph === 'check') { ctx.moveTo(c - s * 0.16, c + s * 0.01); ctx.lineTo(c - s * 0.04, c + s * 0.13); ctx.lineTo(c + s * 0.18, c - s * 0.12); ctx.stroke(); }
  else if (glyph === 'cross') { const r = s * 0.13; ctx.moveTo(c - r, c - r); ctx.lineTo(c + r, c + r); ctx.moveTo(c + r, c - r); ctx.lineTo(c - r, c + r); ctx.stroke(); }
  else if (glyph === 'half') { ctx.lineWidth = s * 0.06; ctx.arc(c, c, s * 0.17, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.arc(c, c, s * 0.17, Math.PI / 2, Math.PI * 1.5); ctx.fill(); }
  else {
    ctx.arc(c, c, s * 0.1, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = s * 0.05;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.moveTo(c + Math.cos(a) * s * 0.16, c + Math.sin(a) * s * 0.16);
      ctx.lineTo(c + Math.cos(a) * s * 0.24, c + Math.sin(a) * s * 0.24);
    }
    ctx.stroke();
  }
});

/** Compass letter on a soft white disc. */
export const letterTex = (ch: string) => spriteTex(`env-letter-${ch}`, 64, (ctx, s) => {
  ctx.beginPath(); ctx.arc(s / 2, s / 2, s * 0.44, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fill();
  ctx.fillStyle = ch === 'N' ? '#e11d48' : '#0f172a';
  ctx.font = `700 ${Math.round(s * 0.5)}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(ch, s / 2, s / 2 + s * 0.03);
});

// ---- map state shared between the canvas layer and the DOM credit ----

export const useMapState = create<{ tiles: number; set: (n: number) => void }>(set => ({ tiles: 0, set: n => set({ tiles: n }) }));

export const OSM_CREDIT_TEXT = '© OpenStreetMap contributors © CARTO';
