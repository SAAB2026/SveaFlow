import { useEffect } from 'react';
import { useStore } from '../core/store';
import { decodeShare } from './persist';
import { useAutosave } from './useAutosave';

type View = 'world' | 'site' | 'plan' | 'orbit' | 'walk';

/**
 * Opens a layout handed over in a share link (#p=...), then drops the hash so the link opens once.
 * Without a link the project worked on last comes back (a share link wins over it), and the open project keeps being saved.
 */
export function useShareLink() {
  useEffect(() => {
    const m = /^#p=([^&]+)(?:&v=(world|site|plan|orbit|walk))?$/.exec(location.hash);
    if (!m) return;
    const st = useStore.getState();
    const p = decodeShare(m[1]);
    const toast = (msg: string) => {
      st.set({ toast: msg });
      setTimeout(() => useStore.getState().set({ toast: null }), 2000);
    };
    if (p) {
      st.load(p);
      const view = (m[2] as View | undefined) ?? (p.buildings.length > 1 ? 'site' : 'orbit');
      st.set({ started: true, view, ...(view === 'site' || view === 'world' ? {} : { intro: Date.now() }) });
      toast('Shared layout opened');
    } else toast('That share link could not be opened');
    history.replaceState(null, '', location.pathname + location.search);
  }, []);
  useAutosave();
}
