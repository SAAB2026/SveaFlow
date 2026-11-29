import { useEffect, useRef, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { useStore } from '../core/store';
import { commitLocation, formatLatLon, siteLocation, usePlace } from '../ui/PlacePanel';
import s from './Earth.module.css';

// World level: an orthographic globe on a 2D canvas. Land outlines come from Natural Earth (public domain),
// fetched only when this view first opens. Day and night follow the real sun.

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

type Vec = [number, number, number];
const toVec = (lat: number, lon: number): Vec => {
  const p = lat * DEG, l = lon * DEG, c = Math.cos(p);
  return [c * Math.cos(l), c * Math.sin(l), Math.sin(p)];
};

// ---- Data ----
let landPromise: Promise<Float32Array[]> | null = null;
function loadLand(): Promise<Float32Array[]> {
  landPromise ??= fetch(`${import.meta.env.BASE_URL}geo/land-110m.json`)
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((d: { scale: number; rings: number[][] }) => d.rings.map(flat => {
      const n = flat.length / 2, out = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const v = toVec(flat[2 * i + 1] / d.scale, flat[2 * i] / d.scale);
        out[3 * i] = v[0]; out[3 * i + 1] = v[1]; out[3 * i + 2] = v[2];
      }
      return out;
    }))
    .catch(() => { landPromise = null; return []; });
  return landPromise;
}

let graticule: Float32Array[] | null = null;
function getGraticule() {
  if (graticule) return graticule;
  const lines: Float32Array[] = [];
  const line = (pts: [number, number][]) => {
    const a = new Float32Array(pts.length * 3);
    pts.forEach(([lat, lon], i) => a.set(toVec(lat, lon), 3 * i));
    lines.push(a);
  };
  for (let lat = -75; lat <= 75; lat += 15) line(Array.from({ length: 121 }, (_, i) => [lat, -180 + i * 3] as [number, number]));
  for (let lon = -180; lon < 180; lon += 15) line(Array.from({ length: 57 }, (_, i) => [-84 + i * 3, lon] as [number, number]));
  return (graticule = lines);
}

const STARS = Array.from({ length: 160 }, (_, i) => {
  const r = (k: number) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
  return [r(1), r(2), 0.25 + r(3) * 0.75, r(4) < 0.12 ? 1.6 : 1] as const;
});

// ---- Sun ----
/** Subsolar point (lat, lon in degrees) from the date: declination and equation of time approximations. */
function subsolar(date: Date): [number, number] {
  const n = (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000;
  const decl = -23.44 * Math.cos((TAU / 365) * (n + 10));
  const b = (TAU * (n - 81)) / 364;
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const lon = (12 - utcH - eot / 60) * 15;
  return [decl, ((lon % 360) + 540) % 360 - 180];
}

// ---- Theme ----
const PALETTE = {
  light: { oceanHi: '#86baf2', oceanMid: '#3f80dc', oceanLo: '#1c4a9e', landHi: '#fbfcf8', landLo: '#d3dcc8', grid: 'rgba(255,255,255,0.18)', glow: '96,160,255', glowA: 0.5, night: 0.4, rim: 'rgba(255,255,255,0.6)', label: '#fff', stars: false },
  dark: { oceanHi: '#3168b4', oceanMid: '#173b78', oceanLo: '#0a1c42', landHi: '#93a7c4', landLo: '#405271', grid: 'rgba(170,200,255,0.10)', glow: '80,140,255', glowA: 0.55, night: 0.55, rim: 'rgba(150,190,255,0.45)', label: '#fff', stars: true },
};

// ---- View ----
interface ViewState { lon: number; lat: number; zoom: number }
let remembered: ViewState | null = null;
const clampLat = (v: number) => Math.max(-85, Math.min(85, v));
const wrapLon = (v: number) => ((v % 360) + 540) % 360 - 180;
const wrapAng = (a: number) => { a = (a + Math.PI) % TAU; return (a < 0 ? a + TAU : a) - Math.PI; };
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const reduceMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Basis { e: Vec; n: Vec; c: Vec }
function basis(v: ViewState): Basis {
  const p = v.lat * DEG, l = v.lon * DEG, sp = Math.sin(p), cp = Math.cos(p), sl = Math.sin(l), cl = Math.cos(l);
  return { c: [cp * cl, cp * sl, sp], e: [-sl, cl, 0], n: [-sp * cl, -sp * sl, cp] };
}
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface Fly { from: ViewState; to: ViewState; t0: number; dur: number; bump: number; done?: () => void }

export default function Earth() {
  const view = useStore(st => st.view);
  return view === 'world' ? <Globe /> : null;
}

function Globe() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const [chip, setChip] = useState<{ lat: number; lon: number } | null>(null);
  const chipLive = useRef(chip);
  chipLive.current = chip;
  const [leaving, setLeaving] = useState(false);
  const api = useRef<{ fly: (to: Partial<ViewState> & { lat: number; lon: number }, dur?: number, done?: () => void) => void; view: () => ViewState; forget: () => void } | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current!, base = baseRef.current!, top = topRef.current!;
    const bctx = base.getContext('2d')!, tctx = top.getContext('2d')!;
    const night = document.createElement('canvas');
    const NN = 160;
    night.width = night.height = NN;
    const nctx = night.getContext('2d')!;
    const nimg = nctx.createImageData(NN, NN);

    const home = siteLocation();
    const v: ViewState = remembered ? { ...remembered } : { lon: home.lon - 70, lat: clampLat(home.lat * 0.4), zoom: 0.82 };
    let vx = 0, vy = 0; // inertia, degrees per ms
    let fly: Fly | null = null;
    let dirty = true;
    let land: Float32Array[] = [];
    let W = 1, H = 1, dpr = 1, cx = 0, cy = 0, R0 = 100;
    let card = { l: 0, r: 0, b: 0 }; // place card box, so pin chrome never hides under it
    let sun: Vec = toVec(...subsolar(new Date()));
    let sunAt = Date.now();
    let theme = useStore.getState().theme;
    let raf = 0;
    let alive = true;
    let forget = false;
    const mountedAt = performance.now();
    let dragging = false, lx = 0, ly = 0, lt = 0;

    loadLand().then(l => { if (alive) { land = l; dirty = true; } });

    const layout = () => {
      const r = wrap.getBoundingClientRect();
      W = Math.max(1, r.width); H = Math.max(1, r.height);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      for (const c of [base, top]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      const panel = document.getElementById('place-panel');
      const pr = panel?.getBoundingClientRect();
      // On phones the card is a bottom sheet: keep the globe above it instead of below.
      const sheet = !!pr && pr.top - r.top > H / 2;
      card = pr && !sheet ? { l: pr.left - r.left - 8, r: pr.right - r.left + 8, b: pr.bottom - r.top + 8 } : { l: 0, r: 0, b: 0 };
      let topPad = pr && !sheet ? pr.bottom - r.top + 18 : 70;
      const botPad = pr && sheet ? Math.max(78, r.bottom - pr.top + 12) : 78;
      if (H - topPad - botPad < H * 0.5) topPad = Math.max(16, H * 0.5 - botPad);
      const avail = Math.max(120, H - topPad - botPad);
      R0 = Math.max(70, Math.min(W - 56, avail) / 2 * 0.95);
      cx = W / 2; cy = topPad + avail / 2;
      dirty = true;
    };
    const ro = new ResizeObserver(layout);
    ro.observe(wrap);
    // The place card can mount after the globe; watch for it so the globe and pin chrome stay clear of it.
    let panel = document.getElementById('place-panel');
    if (panel) ro.observe(panel);
    const watchPanel = () => {
      const pe = document.getElementById('place-panel');
      if (pe === panel) return;
      if (panel) ro.unobserve(panel);
      if (pe) ro.observe(pe);
      panel = pe;
      layout();
    };
    layout();

    const radius = () => R0 * v.zoom;

    const fn = {
      fly: (to: Partial<ViewState> & { lat: number; lon: number }, dur = 1400, done?: () => void) => {
        vx = vy = 0;
        const target: ViewState = { lon: to.lon, lat: clampLat(to.lat), zoom: to.zoom ?? Math.max(1.1, Math.min(v.zoom, 3)) };
        if (reduceMotion()) { Object.assign(v, target); dirty = true; done?.(); return; }
        const dist = Math.acos(Math.max(-1, Math.min(1, dot(toVec(v.lat, v.lon), toVec(target.lat, target.lon))))) / DEG;
        fly = { from: { ...v }, to: target, t0: performance.now(), dur, bump: Math.min(1, dist / 100) * 0.3, done };
      },
      view: () => ({ ...v }),
      forget: () => { forget = true; },
    };
    api.current = fn;

    // Intro: spin in toward the site, or resume where the user left the globe.
    if (!remembered) fn.fly({ lat: home.lat, lon: home.lon, zoom: 1 }, 1700);

    const unsubFly = usePlace.subscribe((st, prev) => {
      if (st.fly && st.fly !== prev.fly) fn.fly({ lat: st.fly.lat, lon: st.fly.lon, zoom: st.fly.zoom ?? Math.max(1.6, v.zoom) });
    });

    // ---- Drawing ----
    const drawBase = () => {
      const pal = PALETTE[theme === 'dark' ? 'dark' : 'light'];
      const R = radius();
      const B = basis(v);
      const ctx = bctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      if (pal.stars) {
        ctx.fillStyle = '#fff';
        for (const [x, y, a, sz] of STARS) { ctx.globalAlpha = a * 0.55; ctx.fillRect(x * W, y * H, sz, sz); }
        ctx.globalAlpha = 1;
      }

      // Atmosphere glow ring
      const g = ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.2);
      g.addColorStop(0, `rgba(${pal.glow},${pal.glowA})`);
      g.addColorStop(0.3, `rgba(${pal.glow},${pal.glowA * 0.35})`);
      g.addColorStop(1, `rgba(${pal.glow},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.2, 0, TAU); ctx.fill();

      // A fixed key light from the upper left gives the sphere its form; the real sun drives day and night.
      const se = dot(sun, B.e), sn = dot(sun, B.n), sc = dot(sun, B.c);
      const hx = cx - R * 0.32, hy = cy - R * 0.38;
      const shade = (hi: string, mid: string, lo: string) => {
        const gr = ctx.createRadialGradient(hx, hy, R * 0.05, cx, cy, R);
        gr.addColorStop(0, hi); gr.addColorStop(0.55, mid); gr.addColorStop(1, lo);
        return gr;
      };

      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
      ctx.fillStyle = shade(pal.oceanHi, pal.oceanMid, pal.oceanLo);
      ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);

      // Sun glint on the water
      if (sc > 0) {
        const gl = ctx.createRadialGradient(cx + R * se, cy - R * sn, 0, cx + R * se, cy - R * sn, R * 0.55);
        gl.addColorStop(0, 'rgba(255,255,255,0.22)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gl; ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
      }

      // Graticule
      ctx.beginPath();
      for (const a of getGraticule()) {
        let pen = false;
        for (let i = 0; i < a.length; i += 3) {
          const p: Vec = [a[i], a[i + 1], a[i + 2]];
          const z = dot(p, B.c);
          if (z <= 0) { pen = false; continue; }
          const x = cx + R * dot(p, B.e), y = cy - R * dot(p, B.n);
          if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
        }
      }
      ctx.strokeStyle = pal.grid; ctx.lineWidth = 0.8; ctx.stroke();

      // Land: hidden stretches of each ring are folded onto the horizon along the limb.
      if (land.length) {
        const [e0, e1, e2] = B.e, [n0, n1, n2] = B.n, [c0, c1, c2] = B.c;
        ctx.beginPath();
        for (const a of land) {
          const n = a.length / 3;
          let any = false;
          for (let i = 0; i < n; i++) if (a[3 * i] * c0 + a[3 * i + 1] * c1 + a[3 * i + 2] * c2 > 0) { any = true; break; }
          if (!any) continue;
          let first = true, onLimb = false, lastAng = 0, px = 0, py = 0, pz = 0;
          const pt = (x: number, y: number) => {
            if (first) { ctx.moveTo(cx + R * x, cy - R * y); first = false; } else ctx.lineTo(cx + R * x, cy - R * y);
            onLimb = false;
          };
          const limb = (ang: number) => {
            if (first) { ctx.moveTo(cx + R * Math.cos(ang), cy + R * Math.sin(ang)); first = false; }
            else if (onLimb) { const d = wrapAng(ang - lastAng); if (Math.abs(d) > 0.01) ctx.arc(cx, cy, R, lastAng, lastAng + d, d < 0); }
            else ctx.lineTo(cx + R * Math.cos(ang), cy + R * Math.sin(ang));
            onLimb = true; lastAng = ang;
          };
          for (let k = 0; k <= n; k++) {
            const i = (k % n) * 3;
            const ax = a[i], ay = a[i + 1], az = a[i + 2];
            const x = ax * e0 + ay * e1 + az * e2, y = ax * n0 + ay * n1 + az * n2, z = ax * c0 + ay * c1 + az * c2;
            if (k > 0 && (pz >= 0) !== (z >= 0)) {
              const t = pz / (pz - z);
              limb(Math.atan2(-(py + (y - py) * t), px + (x - px) * t));
            }
            if (k === n) { if (z < 0) limb(Math.atan2(-y, x)); break; }
            if (z >= 0) pt(x, y); else limb(Math.atan2(-y, x));
            px = x; py = y; pz = z;
          }
          ctx.closePath();
        }
        ctx.fillStyle = shade(pal.landHi, pal.landHi, pal.landLo);
        ctx.fill();
      }

      // Night side, soft terminator: a small per-pixel shade map stretched over the disc.
      const d = nimg.data, nightA = pal.night * 255;
      for (let j = 0; j < NN; j++) {
        const y = 1 - ((j + 0.5) / NN) * 2;
        for (let i = 0; i < NN; i++) {
          const x = ((i + 0.5) / NN) * 2 - 1;
          const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
          const lit = x * se + y * sn + z * sc;
          let t = (0.1 - lit) / 0.28;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const o = (j * NN + i) * 4;
          d[o] = 10; d[o + 1] = 24; d[o + 2] = 74; d[o + 3] = t * t * (3 - 2 * t) * nightA;
        }
      }
      nctx.putImageData(nimg, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(night, cx - R, cy - R, 2 * R, 2 * R);

      // Limb darkening for depth
      const lg = ctx.createRadialGradient(cx, cy, R * 0.72, cx, cy, R);
      lg.addColorStop(0, 'rgba(2,12,40,0)'); lg.addColorStop(1, 'rgba(2,12,40,0.26)');
      ctx.fillStyle = lg; ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
      ctx.restore();

      ctx.beginPath(); ctx.arc(cx, cy, R - 0.5, 0, TAU);
      ctx.strokeStyle = pal.rim; ctx.lineWidth = 1; ctx.stroke();
    };

    const project = (lat: number, lon: number, B: Basis, R: number) => {
      const p = toVec(lat, lon);
      return { x: cx + R * dot(p, B.e), y: cy - R * dot(p, B.n), z: dot(p, B.c) };
    };

    const label = (ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, alpha: number) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `600 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.shadowColor = 'rgba(4,12,34,0.75)'; ctx.shadowBlur = 6;
      ctx.fillStyle = '#fff';
      ctx.fillText(text, x, y);
      ctx.restore();
    };

    const drawTop = (now: number) => {
      const ctx = tctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const R = radius(), B = basis(v);
      const st = useStore.getState();
      const loc = st.project.site.location ?? siteLocation();
      const { draft, presets } = usePlace.getState();
      const accent = theme === 'dark' ? '#4d8dff' : '#0b5fff';
      const still = reduceMotion();
      const fade = (z: number) => Math.max(0, Math.min(1, z / 0.12));

      for (const pr of presets) {
        const p = project(pr.lat, pr.lon, B, R);
        if (p.z <= 0) continue;
        ctx.globalAlpha = fade(p.z);
        ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, TAU);
        ctx.fillStyle = '#fff'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = accent; ctx.stroke();
        ctx.globalAlpha = 1;
        if (v.zoom >= 1.5) label(ctx, pr.name, p.x, p.y - 7, 11, fade(p.z) * 0.9);
      }

      if (draft && (Math.abs(draft.lat - loc.lat) > 1e-6 || Math.abs(draft.lon - loc.lon) > 1e-6)) {
        const p = project(draft.lat, draft.lon, B, R);
        if (p.z > 0) {
          ctx.globalAlpha = fade(p.z);
          ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, TAU);
          ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.stroke();
          ctx.lineWidth = 2; ctx.strokeStyle = accent; ctx.stroke();
          ctx.beginPath(); ctx.arc(p.x, p.y, 2.5, 0, TAU); ctx.fillStyle = accent; ctx.fill();
          ctx.globalAlpha = 1;
          if (draft.name !== formatLatLon(draft.lat, draft.lon)) label(ctx, draft.name, p.x, p.y - 12, 12, fade(p.z));
        }
      }

      const sp = project(loc.lat, loc.lon, B, R);
      const pill = pillRef.current;
      const underCard = sp.x > card.l && sp.x < card.r && sp.y - 30 < card.b;
      if (sp.z > 0 && !underCard) {
        const a = fade(sp.z);
        ctx.globalAlpha = a;
        const glow = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, 22);
        glow.addColorStop(0, 'rgba(77,141,255,0.55)'); glow.addColorStop(1, 'rgba(77,141,255,0)');
        ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(sp.x, sp.y, 22, 0, TAU); ctx.fill();
        {
          const ph = still ? 0.45 : (now / 2400) % 1;
          ctx.beginPath(); ctx.arc(sp.x, sp.y, 7 + ph * 24, 0, TAU);
          ctx.lineWidth = 2; ctx.strokeStyle = `rgba(77,141,255,${(1 - ph) * 0.7})`; ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(sp.x, sp.y, 7, 0, TAU); ctx.fillStyle = '#fff'; ctx.fill();
        ctx.beginPath(); ctx.arc(sp.x, sp.y, 4.6, 0, TAU); ctx.fillStyle = accent; ctx.fill();
        ctx.globalAlpha = 1;
        label(ctx, loc.name, sp.x, sp.y - 14, 13, a);
        if (pill) {
          pill.style.transform = `translate(${sp.x}px, ${sp.y + 18}px) translateX(-50%)`;
          pill.style.opacity = String(a);
          pill.style.pointerEvents = a > 0.5 ? 'auto' : 'none';
        }
      } else if (pill) { pill.style.opacity = '0'; pill.style.pointerEvents = 'none'; }

      const c = chipLive.current, chipEl = chipRef.current;
      if (c && chipEl) {
        const p = project(c.lat, c.lon, B, R);
        if (p.z > 0) {
          ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, TAU);
          ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
          ctx.beginPath(); ctx.arc(p.x, p.y, 2, 0, TAU); ctx.fillStyle = '#fff'; ctx.fill();
          chipEl.style.transform = `translate(${p.x}px, ${p.y - 14}px) translate(-50%, -100%)`;
          chipEl.style.visibility = 'visible';
        } else chipEl.style.visibility = 'hidden';
      }
    };

    // ---- Loop ----
    let last = performance.now();
    const frame = () => {
      const now = performance.now(); // rAF timestamps can lag behind performance.now() on slow frames
      const dt = Math.max(0, Math.min(50, now - last));
      last = now;
      if (fly) {
        const t = Math.max(0, Math.min(1, (now - fly.t0) / fly.dur)), k = ease(t);
        const dl = wrapLon(fly.to.lon - fly.from.lon);
        v.lon = wrapLon(fly.from.lon + dl * k);
        v.lat = fly.from.lat + (fly.to.lat - fly.from.lat) * k;
        v.zoom = (fly.from.zoom + (fly.to.zoom - fly.from.zoom) * k) * (1 - fly.bump * Math.sin(Math.PI * t));
        dirty = true;
        if (t >= 1) { const done = fly.done; fly = null; done?.(); }
      } else if (!dragging && (Math.abs(vx) > 1e-4 || Math.abs(vy) > 1e-4)) {
        v.lon = wrapLon(v.lon + vx * dt);
        v.lat = clampLat(v.lat + vy * dt);
        const decay = Math.exp(-dt / 320);
        vx *= decay; vy *= decay;
        dirty = true;
      }
      watchPanel();
      const t = useStore.getState().theme;
      if (t !== theme) { theme = t; dirty = true; }
      if (Date.now() - sunAt > 60000) { sun = toVec(...subsolar(new Date())); sunAt = Date.now(); dirty = true; }
      if (dirty) { drawBase(); dirty = false; }
      drawTop(now);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    // ---- Input ----
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      dragging = true; fly = null; vx = vy = 0;
      lx = e.clientX; ly = e.clientY; lt = performance.now();
      top.setPointerCapture(e.pointerId);
      wrap.dataset.drag = '1';
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const now = performance.now(), dtm = Math.max(1, now - lt);
      const k = 1 / radius() / DEG;
      const dLon = -(e.clientX - lx) * k / Math.max(0.35, Math.cos(v.lat * DEG));
      const dLat = (e.clientY - ly) * k;
      v.lon = wrapLon(v.lon + dLon);
      v.lat = clampLat(v.lat + dLat);
      vx = vx * 0.6 + (dLon / dtm) * 0.4;
      vy = vy * 0.6 + (dLat / dtm) * 0.4;
      lx = e.clientX; ly = e.clientY; lt = now;
      dirty = true;
    };
    const up = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      delete wrap.dataset.drag;
      if (performance.now() - lt > 90) vx = vy = 0;
      if (top.hasPointerCapture(e.pointerId)) top.releasePointerCapture(e.pointerId);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      fly = null;
      v.zoom = Math.max(0.6, Math.min(14, v.zoom * Math.exp(-e.deltaY * 0.0015)));
      dirty = true;
    };
    const dbl = (e: MouseEvent) => {
      const r = top.getBoundingClientRect(), R = radius();
      const x = (e.clientX - r.left - cx) / R, y = (cy - (e.clientY - r.top)) / R;
      const r2 = x * x + y * y;
      if (r2 > 1) return;
      const z = Math.sqrt(1 - r2), B = basis(v);
      const w = [0, 1, 2].map(i => x * B.e[i] + y * B.n[i] + z * B.c[i]);
      vx = vy = 0;
      setChip({ lat: Math.asin(Math.max(-1, Math.min(1, w[2]))) / DEG, lon: Math.atan2(w[1], w[0]) / DEG });
    };
    const key = (e: KeyboardEvent) => {
      const step = 12 / v.zoom;
      const moves: Record<string, [number, number, number]> = {
        ArrowLeft: [-step, 0, 1], ArrowRight: [step, 0, 1], ArrowUp: [0, step, 1], ArrowDown: [0, -step, 1],
        '+': [0, 0, 1.25], '=': [0, 0, 1.25], '-': [0, 0, 0.8],
      };
      const m = moves[e.key];
      if (!m) return;
      e.preventDefault();
      fn.fly({ lon: wrapLon(v.lon + m[0]), lat: v.lat + m[1], zoom: Math.max(0.6, Math.min(14, v.zoom * m[2])) }, 260);
    };
    top.addEventListener('pointerdown', down);
    top.addEventListener('pointermove', move);
    top.addEventListener('pointerup', up);
    top.addEventListener('pointercancel', up);
    top.addEventListener('wheel', wheel, { passive: false });
    top.addEventListener('dblclick', dbl);
    top.addEventListener('keydown', key);

    return () => {
      alive = false;
      // Remember the view for the next visit (a mount that lasted only a moment keeps the previous memory).
      if (forget) remembered = null;
      else if (performance.now() - mountedAt > 400) remembered = fly ? { ...fly.to } : { ...v };
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsubFly();
      top.removeEventListener('pointerdown', down);
      top.removeEventListener('pointermove', move);
      top.removeEventListener('pointerup', up);
      top.removeEventListener('pointercancel', up);
      top.removeEventListener('wheel', wheel);
      top.removeEventListener('dblclick', dbl);
      top.removeEventListener('keydown', key);
      api.current = null;
    };
  }, []);

  useEffect(() => {
    if (!chip) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setChip(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chip]);

  const enter = () => {
    if (leaving) return;
    // A place picked in the card but not applied yet is where the user means to go.
    const draft = usePlace.getState().draft, cur = useStore.getState().project.site.location;
    if (draft && (!cur || draft.lat !== cur.lat || draft.lon !== cur.lon)) commitLocation(draft);
    const loc = useStore.getState().project.site.location ?? siteLocation();
    let gone = false, timer = 0;
    // A stale room or machine focus would pull the camera straight back into a building.
    const go = () => { if (gone) return; gone = true; window.clearTimeout(timer); api.current?.forget(); if (useStore.getState().view === 'world') useStore.getState().set({ view: 'site', focus: null }); };
    if (reduceMotion() || !api.current) { go(); return; }
    setLeaving(true);
    // The fly can be cut short (a drag, a new fly request, a stalled frame loop); leaving must still land on the site.
    timer = window.setTimeout(go, 1000);
    api.current.fly({ lat: loc.lat, lon: loc.lon, zoom: Math.max(6, api.current.view().zoom * 4) }, 650, go);
  };

  const move = () => {
    if (!chip) return;
    const loc = useStore.getState().project.site.location ?? siteLocation();
    commitLocation({ lat: chip.lat, lon: chip.lon, name: formatLatLon(chip.lat, chip.lon), northDeg: loc.northDeg ?? 0 });
    setChip(null);
  };

  return (
    <div ref={wrapRef} className={`${s.wrap} ${leaving ? s.leaving : ''}`}>
      <canvas ref={baseRef} className={s.canvas} aria-hidden />
      <canvas
        ref={topRef}
        className={`${s.canvas} ${s.input}`}
        tabIndex={0}
        role="application"
        aria-label="Globe. Drag to spin, scroll to zoom, double-click to move the site."
      />
      <button ref={pillRef} type="button" className={s.enter} onClick={enter}>
        Enter site <ArrowRight size={16} aria-hidden />
      </button>
      {chip && (
        <div ref={chipRef} className={s.chip} role="dialog" aria-label="Move site">
          <span>Move site here?</span>
          <button type="button" className={s.move} onClick={move} autoFocus>Move</button>
          <button type="button" className={s.cancel} onClick={() => setChip(null)} aria-label="Cancel"><X size={14} aria-hidden /></button>
        </div>
      )}
      <div className={s.credit}>Map data: Natural Earth</div>
    </div>
  );
}
