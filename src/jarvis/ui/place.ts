import { useEffect, useRef, useState } from 'react';

// Where the pilot's cam sits: the bottom-right column of the stage, above the Day toggle. Anything already on
// screen there (the day reel, the map credit, a long side panel) pushes it up, shrinks it, folds it to the
// round avatar, or as a last resort moves the avatar left of the panel in the way.

export interface Box { l: number; t: number; r: number; b: number }
export interface Spot { right: number; bottom: number; size: number; avatar: boolean }

export const EDGE = 16;
export const BASE = 64;
export const AVATAR = 56;
const GAP = 10;
/** The avatar's speaking ring and key badge reach past its circle: keep it further from what sits below. */
const AVATAR_GAP = 18;
const MIN_CARD = 150;
/** Room kept free left of the cam for the speech bubble. It grows upward from BUBBLE_AT of the card's height,
 *  or AVATAR_BUBBLE px above the avatar's bottom (same as the CSS). */
const BUBBLE_W = 280;
const BUBBLE_H = 170;
const BUBBLE_AT = 0.4;
const AVATAR_BUBBLE = 8;

/** Cam size for the window: about 180 px at 1280x720, 220 px at 1440x900. */
export function camSize(vw: number, vh: number): number {
  return Math.max(MIN_CARD, Math.min(240, Math.round(Math.min(vh * 0.25, vw * 0.153))));
}

/** On-screen chrome the cam must not cover. Pass-through wrappers are opened up so only their visible parts count. */
function obstacles(): Box[] {
  const app = document.querySelector('.app');
  if (!app) return [];
  const vw = window.innerWidth, vh = window.innerHeight;
  const out: Box[] = [];
  const visit = (el: Element, depth: number) => {
    if (el.matches('.stage, .nav-scrim, .toast, [data-pilot]')) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
    const r = el.getBoundingClientRect();
    const empty = r.width <= 0 || r.height <= 0;
    if ((empty || cs.pointerEvents === 'none') && el.children.length && depth < 4) {
      for (const c of Array.from(el.children)) visit(c, depth + 1);
      return;
    }
    if (empty || r.width * r.height > vw * vh * 0.4) return;
    out.push({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  };
  for (const c of Array.from(app.children)) visit(c, 0);
  return out;
}

/**
 * Fit a cam of `size` at `right`: lift it above anything below it (or below its bubble), treat anything above it
 * as a ceiling, shrink down to `min`. Returns the spot, or the panel that blocked it.
 */
function fit(vw: number, vh: number, obs: Box[], right: number, size: number, min: number, bubble: boolean): { spot: Spot | null; blocker: Box | null } {
  let bottom = BASE, ceil = EDGE, s = size, blocker: Box | null = null;
  const gap = size === AVATAR ? AVATAR_GAP : GAP;
  for (let i = 0; i < 8; i++) {
    const r = vw - right, l = r - s, b = vh - bottom, t = b - s;
    const bb = b - (size === AVATAR ? AVATAR_BUBBLE : s * BUBBLE_AT), bt = bb - BUBBLE_H, bl = l - GAP - BUBBLE_W;
    let lifted = false;
    for (const o of obs) {
      const onCam = o.l < r + GAP && o.r > l - GAP && o.t < b + gap && o.b > t - GAP;
      const onBubble = bubble && o.l < l && o.r > bl - GAP && o.t < bb + GAP && o.b > bt - GAP;
      if (!onCam && !onBubble) continue;
      // A control centred level with the cam (the Day toggle on a phone) counts as below: lift over it.
      const below = onCam ? (o.t + o.b) / 2 >= (t + b) / 2 : (o.t + o.b) / 2 >= (bt + bb) / 2;
      if (below) {
        const nb = Math.ceil(vh - o.t + gap);
        if (nb > bottom) { bottom = nb; lifted = true; }
      } else if (onCam && o.b + GAP > ceil) {
        ceil = o.b + GAP;
        blocker = o;
      }
    }
    s = Math.min(s, vh - bottom - ceil);
    if (!lifted) break;
  }
  return { spot: s >= min ? { right, bottom, size: Math.floor(s), avatar: size === AVATAR } : null, blocker };
}

function solve(vw: number, vh: number, want: number, avatar: boolean, bubble: boolean, obs: Box[]): Spot {
  if (!avatar) {
    const card = fit(vw, vh, obs, EDGE, want, Math.min(want, MIN_CARD), bubble);
    if (card.spot) return card.spot;
  }
  const corner = fit(vw, vh, obs, EDGE, AVATAR, AVATAR, bubble);
  if (corner.spot) return corner.spot;
  if (corner.blocker) {
    const beside = fit(vw, vh, obs, Math.ceil(vw - corner.blocker.l + GAP), AVATAR, AVATAR, bubble);
    if (beside.spot) return beside.spot;
  }
  return { right: EDGE, bottom: BASE, size: AVATAR, avatar: true };
}

const same = (a: Spot, b: Spot) => a.right === b.right && a.bottom === b.bottom && a.size === b.size && a.avatar === b.avatar;

/** The cam's spot, re-checked a few times a second and on resize. `avatar` asks for the round avatar; `bubble`
 *  keeps room for the speech bubble beside it. */
export function useSpot(avatar: boolean, bubble: boolean): Spot {
  const initial = () => {
    const want = camSize(window.innerWidth, window.innerHeight);
    return { right: EDGE, bottom: BASE, size: avatar ? AVATAR : want, avatar };
  };
  const [spot, setSpot] = useState<Spot>(initial);
  const want = useRef({ avatar, bubble });
  want.current = { avatar, bubble };
  useEffect(() => {
    const tick = () => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const next = solve(vw, vh, camSize(vw, vh), want.current.avatar, want.current.bubble, obstacles());
      setSpot(prev => (same(prev, next) ? prev : next));
    };
    tick();
    const id = window.setInterval(tick, 250);
    window.addEventListener('resize', tick);
    return () => { window.clearInterval(id); window.removeEventListener('resize', tick); };
  }, [avatar, bubble]);
  return spot;
}
