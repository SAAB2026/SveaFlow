import { useStore } from '../core/store';
import type { Id, ViewMode } from '../core/types';
import { getCameraPose, type CameraPose } from '../render/scene/pose';
import { indexPlaces, placeKey, type Place } from './place';

// Back / forward through places visited: Alt+← / Alt+→ and the mouse's back and forward buttons.
// Every view, building or framing change is recorded, whoever made it, so going back always works.

type Focus = NonNullable<ReturnType<typeof useStore.getState>['focus']>;
export interface Stop {
  view: ViewMode;
  buildingId: Id;
  focus: Omit<Focus, 't'> | null;
  pose?: CameraPose;
}

const CAP = 50;
const back: Stop[] = [];
const forward: Stop[] = [];
let recent: Place[] = [];
let muted = 0;
let pending = false;

/** Where the user is right now. */
export function snapshot(): Stop {
  const s = useStore.getState();
  return stopOf(s.view, s.project.activeBuildingId, s.focus);
}

function stopOf(view: ViewMode, buildingId: Id, focus: Focus | null): Stop {
  let pose: CameraPose | undefined;
  try { pose = getCameraPose(); } catch { pose = undefined; }
  const f = focus ? { kind: focus.kind, id: focus.id, pose: focus.pose } : null;
  return { view, buildingId, focus: f, pose };
}

const near = (a?: CameraPose, b?: CameraPose) =>
  !a || !b || a.position.every((v, i) => Math.abs(v - b.position[i]) < 0.05) && a.target.every((v, i) => Math.abs(v - b.target[i]) < 0.05);

const same = (a: Stop, b: Stop) =>
  a.view === b.view && a.buildingId === b.buildingId && a.focus?.kind === b.focus?.kind && a.focus?.id === b.focus?.id && near(a.pose, b.pose);

/** Push a stop onto the back stack (the current place by default) and clear forward. */
export function record(stop: Stop = snapshot()) {
  const top = back[back.length - 1];
  if (top && same(top, stop)) return;
  back.push(stop);
  if (back.length > CAP) back.shift();
  forward.length = 0;
}

/** Run store changes without them being recorded (previews, restores). */
export function quietly(fn: () => void) {
  muted++;
  try { fn(); } finally { muted--; }
}

/** Fly back to a stop: switch building if needed, then glide the camera to the saved view. */
export function restore(stop: Stop) {
  quietly(() => {
    const s = useStore.getState();
    if (stop.buildingId !== s.project.activeBuildingId && s.project.buildings.some(b => b.id === stop.buildingId)) {
      s.apply({ t: 'enterBuilding', id: stop.buildingId }, 'Open building');
    }
    const t = Date.now();
    const focus: Focus | null = stop.pose
      ? { kind: 'pose', pose: stop.pose, t }
      : stop.focus ? { ...stop.focus, t } : null;
    useStore.getState().set({ view: stop.view, focus, placing: null, hover: null });
  });
}

export const canGoBack = () => back.length > 0;
export const canGoForward = () => forward.length > 0;

export function goBack(): boolean {
  const stop = back.pop();
  if (!stop) return false;
  forward.push(snapshot());
  if (forward.length > CAP) forward.shift();
  restore(stop);
  return true;
}

export function goForward(): boolean {
  const stop = forward.pop();
  if (!stop) return false;
  back.push(snapshot());
  if (back.length > CAP) back.shift();
  restore(stop);
  return true;
}

/** Remember a place for the palette's recent list. */
export function pushRecent(p: Place) {
  const k = placeKey(p);
  recent = [p, ...recent.filter(x => placeKey(x) !== k)].slice(0, CAP);
}

/** Recently visited places that still exist, newest first. */
export function recentPlaces(places: Place[], n = 6): Place[] {
  const live = new Map(places.map(p => [placeKey(p), p]));
  const out: Place[] = [];
  for (const r of recent) {
    const p = live.get(placeKey(r));
    if (p) out.push(p);
    if (out.length >= n) break;
  }
  return out;
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.tagName && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

/** Record navigation made anywhere in the app, and wire the back / forward keys and mouse buttons. */
export function installHistory(): () => void {
  const unsub = useStore.subscribe((s, prev) => {
    if (muted || document.body.dataset.presenting) return;
    const moved = s.view !== prev.view || s.project.activeBuildingId !== prev.project.activeBuildingId
      || (!!s.focus && s.focus.t !== prev.focus?.t && s.focus.kind !== 'pose');
    if (!moved) return;
    if (s.project.activeBuildingId !== prev.project.activeBuildingId || (s.focus?.kind === 'zone' && s.focus.t !== prev.focus?.t)) {
      const places = indexPlaces(s.project);
      const hit = s.focus?.kind === 'zone' && s.focus.t !== prev.focus?.t
        ? places.find(p => p.kind === 'room' && p.id === s.focus?.id)
        : places.find(p => p.kind === 'building' && p.id === s.project.activeBuildingId);
      if (hit) pushRecent(hit);
    }
    // Several changes made together (switch building, then view) count as one step.
    if (pending) return;
    pending = true;
    queueMicrotask(() => { pending = false; });
    record(stopOf(prev.view, prev.project.activeBuildingId, prev.focus));
  });

  const ready = () => {
    const s = useStore.getState();
    return s.started && s.modal === 'none' && !document.body.dataset.presenting && !document.querySelector('[data-jump-open]');
  };
  const onKey = (e: KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    if (isTyping(e.target)) return;
    e.preventDefault(); // never leave the app on Alt+←
    if (!ready()) return;
    if (e.key === 'ArrowLeft') goBack(); else goForward();
  };
  const block = (e: MouseEvent) => { if (e.button === 3 || e.button === 4) e.preventDefault(); };
  const onUp = (e: MouseEvent) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (!ready()) return;
    if (e.button === 3) goBack(); else goForward();
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('mousedown', block);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('auxclick', block);
  return () => {
    unsub();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('mousedown', block);
    window.removeEventListener('mouseup', onUp);
    window.removeEventListener('auxclick', block);
  };
}
