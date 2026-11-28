import { useEffect } from 'react';
import { useStore } from '../core/store';
import { decodeShare, openProjectFile, parseProject, serialize } from './persist';
import { repository, getLastId, setLastId } from './repository';

export function useAutosave() {
  useEffect(() => {
    const st = useStore;
    let dirty = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let toastTimer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;

    const toast = (m: string) => {
      st.getState().set({ toast: m });
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => st.getState().set({ toast: null }), 2000);
    };
    const save = async () => {
      const p = st.getState().project;
      try { await repository.save(p); await setLastId(p.id); } catch { /* storage unavailable */ }
    };

    let last = st.getState().project;
    const unsub = st.subscribe(s => {
      if (s.project === last) return;
      last = s.project;
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => { dirty = false; void save(); }, 800);
    });

    (async () => {
      const m = /^#p=([^&]+)(?:&v=(world|site|plan|orbit|walk))?$/.exec(location.hash);
      if (m) {
        const p = decodeShare(m[1]);
        if (p && alive) {
          st.getState().load(p);
          const view = (m[2] as 'world' | 'site' | 'plan' | 'orbit' | 'walk' | undefined) ?? (p.buildings.length > 1 ? 'site' : 'orbit');
          st.getState().set({ started: true, view, ...(view === 'site' || view === 'world' ? {} : { intro: Date.now() }) });
          toast('Shared layout opened');
        } else if (alive) toast('That share link could not be opened');
        history.replaceState(null, '', location.pathname + location.search);
      } else {
        try {
          const id = await getLastId();
          const saved = id ? await repository.load(id) : null;
          // Layouts saved by earlier versions pass through the same validation and migration as opened files.
          let p = null;
          try { p = saved ? parseProject(serialize(saved)) : null; } catch { p = null; }
          if (p && alive) {
            // A returning user goes straight back to their own layout instead of the start screen.
            st.getState().load(p);
            st.getState().set({ started: true, intro: Date.now() });
            toast('Welcome back');
          }
        } catch { /* ignore */ }
      }
    })();

    const onKey = async (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        await save();
        toast('Saved');
      } else if (k === 'o') {
        e.preventDefault();
        try {
          const p = await openProjectFile();
          st.getState().load(p);
          st.getState().set({ started: true, intro: Date.now() });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (msg && msg !== 'No file chosen.') toast(msg);
        }
      }
    };
    window.addEventListener('keydown', onKey);

    return () => {
      alive = false;
      unsub();
      window.removeEventListener('keydown', onKey);
      clearTimeout(timer);
      clearTimeout(toastTimer);
      if (dirty) void save();
    };
  }, []);
}
