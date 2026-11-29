import { useEffect } from 'react';
import { useStore } from '../core/store';

/** Every toast leaves on its own, longer ones a little later, whoever raised it. */
export function useToastLife() {
  useEffect(() => {
    let timer = 0;
    const unsub = useStore.subscribe((s, prev) => {
      if (s.toast === prev.toast) return;
      window.clearTimeout(timer);
      const msg = s.toast;
      if (!msg) return;
      timer = window.setTimeout(() => { if (useStore.getState().toast === msg) useStore.getState().set({ toast: null }); }, Math.max(2600, msg.length * 60));
    });
    return () => { unsub(); window.clearTimeout(timer); };
  }, []);
}
