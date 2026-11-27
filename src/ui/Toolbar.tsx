import { MousePointer2, Ruler, PenTool, MessageSquare, Magnet } from 'lucide-react';
import type { ComponentType } from 'react';
import { useStore } from '../core/store';
import type { Tool } from '../core/types';

const tools: { id: Tool; label: string; key: string; Icon: ComponentType<{ size?: number }> }[] = [
  { id: 'select', label: 'Select', key: 'V', Icon: MousePointer2 },
  { id: 'measure', label: 'Measure', key: 'M', Icon: Ruler },
  { id: 'area', label: 'Area', key: 'A', Icon: PenTool },
  { id: 'comment', label: 'Comment', key: 'C', Icon: MessageSquare },
];

export default function Toolbar() {
  const tool = useStore(s => s.tool);
  const snap = useStore(s => s.snap);
  const set = useStore(s => s.set);
  return (
    <nav className="toolbar panel" aria-label="Tools">
      {tools.map(({ id, label, key, Icon }) => (
        <button key={id} className={`icon-btn${tool === id ? ' active' : ''}`} title={`${label} (${key})`} aria-label={`${label} (${key})`} aria-pressed={tool === id} onClick={() => set({ tool: id })}><Icon size={16} /></button>
      ))}
      <span className="divider" />
      <button className={`icon-btn${snap ? ' active' : ''}`} title="Snap to grid and walls (S)" aria-label="Snap to grid and walls" aria-pressed={snap} onClick={() => set({ snap: !snap })}><Magnet size={16} /></button>
    </nav>
  );
}
