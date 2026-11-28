import type { ComponentType } from 'react';
import { Eraser, Fence, Footprints, Grid2x2, Road, SquareParking } from 'lucide-react';
import { useStore } from '../core/store';
import { pickDrawTool, useSiteDraw, type DrawTool } from '../render/site/SiteDraw';
import styles from './SiteTools.module.css';

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean; strokeWidth?: number }>;

const TOOLS: { id: DrawTool; label: string; Icon: Icon }[] = [
  { id: 'road', label: 'Road', Icon: Road },
  { id: 'walkway', label: 'Walkway', Icon: Footprints },
  { id: 'parking', label: 'Parking', Icon: SquareParking },
  { id: 'yard', label: 'Yard', Icon: Grid2x2 },
  { id: 'fence', label: 'Fence', Icon: Fence },
  { id: 'erase', label: 'Erase', Icon: Eraser },
];

function hintFor(tool: DrawTool, busy: boolean): string {
  if (tool === 'erase') return 'Click to remove';
  if (tool === 'parking' || tool === 'yard') return 'Drag to draw';
  return busy ? 'Double-click to finish' : 'Click to start';
}

/** Tool strip for shaping the compound: draw roads, walkways, fences, parking and yards, or erase. Site view only. */
export default function SiteTools() {
  const view = useStore(s => s.view);
  const tool = useSiteDraw(s => s.tool);
  const busy = useSiteDraw(s => s.busy);
  if (view !== 'site') return null;

  return (
    <div className={styles.strip} role="toolbar" aria-label="Site tools" aria-orientation="vertical" data-chrome>
      {TOOLS.map(({ id, label, Icon }) => {
        const on = tool === id;
        return (
          <div key={id} className={styles.slot}>
            {id === 'erase' && <span className={styles.sep} aria-hidden />}
            <button
              type="button"
              className={styles.tile}
              aria-pressed={on}
              aria-label={label}
              onClick={() => pickDrawTool(on ? null : id)}
            >
              <Icon size={18} aria-hidden strokeWidth={1.9} />
            </button>
            {on ? (
              <span className={styles.hint} role="status">
                <b>{label}</b>
                {hintFor(id, busy)}
                <kbd className="kbd">Esc</kbd>
              </span>
            ) : (
              <span className={styles.tip} aria-hidden>{label}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
