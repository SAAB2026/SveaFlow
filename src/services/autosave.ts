import { create } from 'zustand';
import { get, set } from 'idb-keyval';
import { useStore } from '../core/store';
import type { Project, ViewMode } from '../core/types';
import { parseProject } from './persist';
import { repository, type ProjectRepository } from './repository';

// The open project is kept in this browser while it is worked on, so a reload, a closed tab or a crash comes back to it.
// A project nobody has edited yet (the sample at start, an example just opened) is not stored: it can be opened again,
// and storing it would push the last real work out of the way.

/** Where this browser left off: the project last worked on and the view it was seen in. */
export interface Session { id: string; view: ViewMode }

export interface AutosaveStorage {
  repo: ProjectRepository;
  readSession(): Promise<Session | undefined>;
  writeSession(s: Session): Promise<void>;
}

const SESSION = 'sveaflow:session';
const local: AutosaveStorage = { repo: repository, readSession: () => get<Session>(SESSION), writeSession: s => set(SESSION, s) };

/** The project the app opened with, before a share link, the start screen or anything else replaced it. */
const BOOT = useStore.getState().project;

/** Quiet time after the last change before it is written. */
export const SAVE_DELAY = 600;
/** Projects kept in the browser; older ones are dropped. */
const KEEP = 6;

/** The project brought back when the app opened, for the start screen's way back into it. */
export const useSaved = create<{ restored: { id: string; name: string; view: ViewMode } | null }>(() => ({ restored: null }));

let failed = false;
let pending: (() => Promise<void>) | null = null;
let writing: Promise<void> | null = null;

/** Recent edits are not safely stored yet: the last write failed, or one is waiting or running. */
export const unsavedWork = () => failed || !!pending || !!writing;

/** Write a waiting change now (the page is being hidden or closed). */
export function flushSave() {
  const run = pending;
  pending = null;
  return run ? run() : writing ?? Promise.resolve();
}

const landingView = (v: ViewMode | undefined, p: Project): ViewMode =>
  v === 'plan' || v === 'orbit' || v === 'site' ? v : v === 'walk' ? 'orbit' : p.buildings.length > 1 ? 'site' : 'orbit';

/** Leave the start screen into `view`: 3D opens with the plan-to-hall lift, the plan framed on the hall, the site as it is. */
export const enterView = (view: ViewMode) => ({
  started: true, view,
  ...(view === 'orbit' ? { intro: Date.now() } : view === 'plan' ? { focus: { kind: 'hall' as const, t: Date.now() } } : {}),
});

/** A reload (or a return through the browser's history) rather than a fresh visit. */
const isReload = () => {
  const nav = typeof performance !== 'undefined' ? performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined : undefined;
  return nav?.type === 'reload' || nav?.type === 'back_forward';
};

/** The project this browser saved last, checked like an opened file. */
export async function readLast(storage: AutosaveStorage = local): Promise<{ project: Project; view?: ViewMode } | null> {
  const session = await storage.readSession();
  const id = session?.id ?? (await storage.repo.list())[0]?.id;
  const raw = id ? await storage.repo.load(id) : null;
  if (!raw) return null;
  return { project: parseProject(JSON.stringify(raw)), view: session?.id === raw.id ? session.view : undefined };
}

interface Options { storage?: AutosaveStorage; reload?: boolean; boot?: Project }

/**
 * Brings back the last project (unless the app moved on from `boot` by the time it is read) and keeps saving the open one.
 * After a reload it opens straight into that project; on a fresh visit it waits behind the start screen.
 * Returns a stop function.
 */
export function startAutosave({ storage = local, reload = isReload(), boot = BOOT }: Options = {}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pruned = false;

  readLast(storage).then(last => {
    const st = useStore.getState();
    if (!last || stopped || st.project !== boot || st.past.length || st.future.length) return;
    const view = landingView(last.view, last.project);
    st.load(last.project);
    useSaved.setState({ restored: { id: last.project.id, name: last.project.name, view } });
    if (reload) st.set(enterView(view));
  }).catch(() => { /* nothing usable stored */ });

  const save = async () => {
    const s = useStore.getState();
    const p = s.gestureBase ?? s.project;
    const job = (async () => {
      await storage.repo.save(p);
      await storage.writeSession({ id: p.id, view: s.view });
      if (!pruned) {
        pruned = true;
        const old = (await storage.repo.list()).filter(m => m.id !== p.id).slice(KEEP - 1);
        await Promise.all(old.map(m => storage.repo.remove(m.id)));
      }
    })();
    writing = job;
    try { await job; failed = false; } catch { failed = true; } finally { if (writing === job) writing = null; }
  };

  const unsub = useStore.subscribe((s, prev) => {
    if (s.project === prev.project && s.view === prev.view && s.gestureBase === prev.gestureBase) return;
    if (!s.past.length && !s.future.length) return;
    clearTimeout(timer);
    pending = save;
    if (!s.gestureBase) timer = setTimeout(() => void flushSave(), SAVE_DELAY);
  });

  const onHide = () => { if (document.visibilityState === 'hidden') void flushSave(); };
  const onLeave = () => { clearTimeout(timer); void flushSave(); };
  if (typeof window !== 'undefined') {
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
  }
  return () => {
    stopped = true;
    clearTimeout(timer);
    unsub();
    if (typeof window !== 'undefined') {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
    }
  };
}
