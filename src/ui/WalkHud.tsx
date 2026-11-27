import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowUpRight } from 'lucide-react';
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
  const pill: CSSProperties = {
    background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 999,
    boxShadow: '0 6px 24px rgba(15,23,42,.08)', color: 'var(--ink)',
  };

  return (
    <div style={{ position: 'absolute', left: 'var(--sidebar-w, 280px)', right: 0, margin: '0 auto', width: 'fit-content', maxWidth: 'calc(100% - var(--sidebar-w, 280px) - 32px)', bottom: 16, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, pointerEvents: 'none', zIndex: 20 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center', pointerEvents: 'auto', maxWidth: '100%' }}>
        {near.map(({ it }) => (
          <button key={it.id} title={`Walk to ${it.label}`} aria-label={`Walk to ${it.label}, ${it.name}`}
            onClick={() => window.dispatchEvent(new CustomEvent(WALK_TO_EVENT, { detail: { id: it.id } }))}
            style={{ ...pill, font: 'inherit', fontSize: 12, fontWeight: 600, padding: '4px 10px', color: 'var(--ink)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: 180 }}>
            <ArrowUpRight size={12} aria-hidden style={{ color: 'var(--accent)', flex: 'none' }} />
            <span style={{ flex: 'none' }}>{it.label}</span>
            <span style={{ color: 'var(--muted)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>· {it.name}</span>
          </button>
        ))}
      </div>
      <div style={{ ...pill, padding: '5px 14px', fontSize: 12, color: 'var(--muted)' }}>WASD · drag to look · Esc</div>
    </div>
  );
}
