import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { nanoid } from 'nanoid';
import { Film, Play, Plus, Trash2 } from 'lucide-react';
import { useStore } from '../core/store';
import { LENSES } from '../render/look/lensStore';
import { captureMoment, playStory, showMoment, useTourState, type StoryMoment, type StoryStop } from '../render/Tour';
import styles from './StoryPanel.module.css';
import CloseButton, { useEscClose } from './CloseButton';

// A story is an ordered list of saved moments for a design review. Stories stay on this device, one per project.

interface StoryState { open: boolean; projectId: string; stops: StoryStop[] }

const keyFor = (projectId: string) => `sveaflow:story:${projectId}`;

const isStop = (s: unknown): s is StoryStop => {
  const v = s as Partial<StoryStop> | null;
  return !!v && typeof v.id === 'string' && typeof v.view === 'string' && typeof v.caption === 'string'
    && Array.isArray(v.pose?.position) && Array.isArray(v.pose?.target) && !!v.flow && !!v.sim && !!v.env;
};

function readStops(projectId: string): StoryStop[] {
  try {
    const raw = localStorage.getItem(keyFor(projectId));
    const stops = raw ? (JSON.parse(raw) as { stops?: unknown }).stops : null;
    return Array.isArray(stops) ? stops.filter(isStop) : [];
  } catch {
    return [];
  }
}

export const useStory = create<StoryState>(() => {
  const projectId = useStore.getState().project.id;
  return { open: false, projectId, stops: readStops(projectId) };
});

useStore.subscribe((s, prev) => {
  if (s.project.id !== prev.project.id) useStory.setState({ projectId: s.project.id, stops: readStops(s.project.id) });
});

function setStops(stops: StoryStop[]) {
  const { projectId } = useStory.getState();
  useStory.setState({ stops });
  try {
    if (stops.length) localStorage.setItem(keyFor(projectId), JSON.stringify({ stops }));
    else localStorage.removeItem(keyFor(projectId));
  } catch {
    // Storage full or blocked: the story still works until the page closes.
  }
}

/** Open the story editor (closes any other right-hand panel). */
export function openStory() {
  useStore.getState().set({ panel: 'none' });
  useStory.setState({ open: true });
}
export const closeStory = () => useStory.setState({ open: false });

/** A small picture of the stage as it is drawn now (the canvas keeps its drawing buffer). */
function snapshot(): string {
  const src = document.querySelector<HTMLCanvasElement>('.stage canvas');
  if (!src?.width || !src.height) return '';
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = Math.round((160 * src.height) / src.width);
  const g = c.getContext('2d');
  if (!g) return '';
  try {
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  } catch {
    return '';
  }
}

const clock = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`;

/** A first caption from what the stop shows; the user can rename it straight away. */
function autoCaption(m: StoryMoment): string {
  const p = useStore.getState().project;
  const place = m.view === 'world' ? p.site.location?.name || 'Location'
    : m.view === 'site' ? 'Site'
    : p.buildings.find(b => b.id === m.building)?.name || 'Hall';
  const parts = [
    place,
    m.view === 'plan' ? 'plan' : m.view === 'walk' ? 'walk' : '',
    m.lens !== 'normal' ? LENSES.find(l => l.id === m.lens)?.name ?? '' : '',
    m.sim.on ? clock(m.sim.t) : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

interface Drag { from: number; over: number; after: boolean }

export default function StoryPanel() {
  const open = useStory(s => s.open);
  const stops = useStory(s => s.stops);
  const panel = useStore(s => s.panel);
  const presenting = useTourState().running;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const focusThumb = useRef<string | null>(null);
  const list = useRef<HTMLOListElement>(null);

  useEscClose(open && !presenting, closeStory);
  // One right-hand panel at a time.
  useEffect(() => { if (panel !== 'none') closeStory(); }, [panel]);

  // A new stop: scroll to it and put the cursor in its caption.
  useEffect(() => {
    if (!fresh) return;
    const input = list.current?.querySelector<HTMLInputElement>(`[data-stop="${fresh}"] input`);
    input?.scrollIntoView({ block: 'nearest' });
    input?.focus();
    input?.select();
  }, [fresh]);

  // Keep keyboard focus on a thumbnail after it moved.
  useLayoutEffect(() => {
    if (!focusThumb.current) return;
    list.current?.querySelector<HTMLButtonElement>(`[data-stop="${focusThumb.current}"] button[draggable]`)?.focus();
    focusThumb.current = null;
  });

  if (!open) return null;

  const add = () => {
    const m = captureMoment();
    const stop: StoryStop = { ...m, id: nanoid(8), caption: autoCaption(m), thumb: snapshot() };
    setStops([...useStory.getState().stops, stop]);
    setCurrent(stop.id);
    setFresh(stop.id);
  };
  const rename = (id: string, caption: string) => setStops(stops.map(s => (s.id === id ? { ...s, caption } : s)));
  const remove = (id: string) => setStops(stops.filter(s => s.id !== id));
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= stops.length) return;
    const next = stops.slice();
    const [s] = next.splice(from, 1);
    next.splice(to, 0, s);
    setStops(next);
  };
  const show = (s: StoryStop) => { setCurrent(s.id); showMoment(s); };

  const onDragOver = (e: DragEvent, i: number) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    if (drag.over !== i || drag.after !== after) setDrag({ ...drag, over: i, after });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    if (!drag) return;
    const to = drag.over + (drag.after ? 1 : 0);
    move(drag.from, to > drag.from ? to - 1 : to);
    setDrag(null);
  };
  /** Where the drop line shows: never next to the stop being dragged, where nothing would change. */
  const marker = (i: number): 'before' | 'after' | null => {
    if (!drag || drag.over !== i) return null;
    const to = drag.over + (drag.after ? 1 : 0);
    if (to === drag.from || to === drag.from + 1) return null;
    return drag.after ? 'after' : 'before';
  };

  const thumbKeys = (e: KeyboardEvent, i: number, id: string) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    focusThumb.current = id;
    move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
  };
  const panelKeys = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (e.target instanceof HTMLInputElement) e.target.blur();
    else closeStory();
  };

  return createPortal(
    <aside className={styles.drawer} aria-label="Story" onKeyDown={panelKeys} inert={presenting}>
      <header className={styles.head}>
        <h2>Story</h2>
        <CloseButton onClick={closeStory} />
      </header>

      {stops.length === 0 ? (
        <p className={styles.empty}>Frame a view, then add it as a stop.</p>
      ) : (
        <ol className={styles.list} ref={list} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(d => d && { ...d, over: -1 }); }}>
          {stops.map((s, i) => {
            const m = marker(i);
            const cls = [styles.row, s.id === fresh && styles.fresh, drag?.from === i && styles.dragging, m && styles[m], s.id === current && styles.current].filter(Boolean).join(' ');
            return (
              <li key={s.id} data-stop={s.id} className={cls} onDragOver={e => onDragOver(e, i)} onDrop={onDrop}>
                <button
                  className={styles.thumb}
                  draggable
                  onClick={() => show(s)}
                  onKeyDown={e => thumbKeys(e, i, s.id)}
                  onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.id); setDrag({ from: i, over: i, after: false }); }}
                  onDragEnd={() => setDrag(null)}
                  aria-label={`Show stop ${i + 1}`}
                  title="Drag to reorder"
                >
                  {s.thumb ? <img src={s.thumb} alt="" draggable={false} /> : <Film size={16} aria-hidden />}
                </button>
                <input
                  value={s.caption}
                  onChange={e => rename(s.id, e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                  placeholder={`Stop ${i + 1}`}
                  aria-label={`Caption for stop ${i + 1}`}
                  maxLength={120}
                  spellCheck={false}
                />
                <button className={`${styles.icon} ${styles.del}`} onClick={() => remove(s.id)} aria-label={`Delete stop ${i + 1}`}><Trash2 size={14} aria-hidden /></button>
              </li>
            );
          })}
        </ol>
      )}

      <footer className={styles.foot}>
        <button className={styles.add} onClick={add}><Plus size={15} aria-hidden /> Add stop</button>
        {stops.length > 0 && <button className={styles.play} onClick={() => playStory(stops)}><Play size={13} fill="currentColor" aria-hidden /> Play</button>}
      </footer>
    </aside>,
    document.querySelector('.app') ?? document.body,
  );
}
