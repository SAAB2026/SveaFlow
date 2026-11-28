import { useEffect, useState } from 'react';
import { useStore as useZustand } from 'zustand';
import { RectangleGoggles } from 'lucide-react';
import { useStore } from '../core/store';
import { xrStore } from '../render/xr/xrStore';
import css from './VRButton.module.css';

/** True once the browser reports a headset that can run an immersive VR session. */
function useVRSupported() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    const xr = typeof navigator === 'undefined' ? undefined : navigator.xr;
    if (!xr) return;
    let alive = true;
    const check = () => {
      xr.isSessionSupported('immersive-vr').then(v => { if (alive) setOk(v); }, () => { if (alive) setOk(false); });
    };
    check();
    xr.addEventListener('devicechange', check);
    return () => { alive = false; xr.removeEventListener('devicechange', check); };
  }, []);
  return ok;
}

export default function VRButton() {
  const supported = useVRSupported();
  const started = useStore(s => s.started);
  const view = useStore(s => s.view);
  const inVR = useZustand(xrStore, s => s.session != null);

  if (!supported || !started || (view === 'world' && !inVR)) return null;

  const toggle = () => {
    const session = xrStore.getState().session;
    if (session) { session.end().catch(() => {}); return; }
    // Must run inside the click: browsers only open a headset session from a user gesture.
    xrStore.enterVR().catch(() => useStore.getState().set({ toast: 'Could not start VR' }));
  };

  return (
    <button
      className={css.btn}
      aria-pressed={inVR}
      data-solo={view === 'walk' ? '' : undefined}
      onClick={toggle}
      title="Walk in VR"
      data-chrome
    >
      <RectangleGoggles size={16} aria-hidden />
      VR
    </button>
  );
}
