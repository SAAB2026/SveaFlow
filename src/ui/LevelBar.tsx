import { useEffect } from 'react';
import { Layers } from 'lucide-react';
import { useStore } from '../core/store';
import { activeDeck, elevationFor, levelCount } from '../core/levels';
import { getCameraPose } from '../render/scene/pose';
import { useElevation } from '../render/scene/elevation';
import css from './LevelBar.module.css';

/** Keys typed into a field, a dialog or the sidebar belong there. */
const elsewhere = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest?.('[role="dialog"], aside'));
};

/** Make deck `k` the one shown and edited; in 3D the camera rises or sinks with it. */
function goTo(k: number) {
  const st = useStore.getState();
  const hall = st.project.hall;
  const from = activeDeck(st), to = Math.min(levelCount(hall) - 1, Math.max(0, k));
  if (to === from) return;
  const dy = elevationFor(to, hall) - elevationFor(from, hall);
  if (st.view === 'orbit' && useElevation.getState().look === 'persp') {
    const { position: p, target: t } = getCameraPose();
    st.set({ activeLevel: to, focus: { kind: 'pose', pose: { position: [p[0], p[1] + dy, p[2]], target: [t[0], t[1] + dy, t[2]] }, t: Date.now() } });
  } else st.set({ activeLevel: to });
}

/** Deck switcher for multi-deck buildings, top deck first. Page Up and Page Down step between decks. */
export default function LevelBar() {
  const started = useStore(s => s.started);
  const view = useStore(s => s.view);
  const count = useStore(s => levelCount(s.project.hall));
  const deck = useStore(activeDeck);
  const building = useStore(s => `${s.project.id}|${s.project.activeBuildingId}`);
  const visible = started && count > 1 && (view === 'plan' || view === 'orbit');

  // Each building opens on its top deck, the whole stack in view.
  useEffect(() => { useStore.getState().set({ activeLevel: null }); }, [building]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'PageUp' && e.key !== 'PageDown') || e.ctrlKey || e.metaKey || e.altKey || elsewhere(e.target)) return;
      e.preventDefault();
      goTo(activeDeck(useStore.getState()) + (e.key === 'PageUp' ? 1 : -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible]);

  if (!visible) return null;
  const decks = Array.from({ length: count }, (_, i) => count - 1 - i);
  return (
    <div className={css.root} role="group" aria-label="Decks" title="Decks (PgUp / PgDn)" data-chrome>
      <Layers size={15} className={css.icon} aria-hidden />
      {decks.map(k => (
        <button key={k} type="button" className={css.deck} aria-pressed={k === deck} aria-label={`Deck ${k + 1}`} onClick={() => goTo(k)}>
          {k + 1}
        </button>
      ))}
    </div>
  );
}
