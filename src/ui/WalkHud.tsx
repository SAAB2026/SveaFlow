import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useStore } from '../core/store';
import { WALK_TO_EVENT, distToItem, walkState } from '../render/WalkMode';

export default function WalkHud() {
  const view = useStore(s => s.view);
  const items = useStore(s => s.project.items);
  const [pose, setPose] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (view !== 'walk') return;
    const id = setInterval(() => setPose(p => (Math.abs(p.x - walkState.x) + Math.abs(p.y - walkState.y) < 0.02 ? p : { x: walkState.x, y: walkState.y })), 120);
    return () => clearInterval(id);
  }, [view]);

  const near = useMemo(
    () => items.map(it => ({ it, d: distToItem(pose, it) })).sort((a, b) => a.d - b.d).slice(0, 6),
    [items, pose],
  );
  if (view !== 'walk') return null;
  const n = near[0];
  const glass: CSSProperties = {
    background: 'var(--panel)', backdropFilter: 'blur(14px)', border: '1px solid var(--line)',
    borderRadius: 'var(--radius)', boxShadow: '0 6px 24px rgba(15,23,42,.12)',
  };

  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 44, display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 20 }}>
      <div style={{ ...glass, padding: '10px 14px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, maxWidth: 'min(640px, 92vw)', fontSize: 13, color: 'var(--ink)' }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
          <span>WASD to walk · drag to look · Esc to exit</span>
          {n && <span style={{ color: 'var(--muted)' }}>Nearest: <b style={{ color: 'var(--ink)' }}>{n.it.label} {n.it.name}</b> · {n.d.toFixed(1)} m</span>}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center', pointerEvents: 'auto' }}>
          <span style={{ color: 'var(--muted)', alignSelf: 'center' }}>Operator view</span>
          {near.map(({ it }) => (
            <button key={it.id} title={it.name}
              onClick={() => window.dispatchEvent(new CustomEvent(WALK_TO_EVENT, { detail: { id: it.id } }))}
              style={{ font: 'inherit', fontWeight: 600, padding: '3px 10px', borderRadius: 999, border: '1px solid var(--line)', background: 'rgba(11,95,255,.08)', color: 'var(--accent)', cursor: 'pointer' }}>
              {it.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
