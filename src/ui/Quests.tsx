import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useStore } from '../core/store';
import s from './Quests.module.css';

const KEY = 'sveaflow.quests.done';
const QUESTS = [
  'Place a machine',
  'Move something',
  'Turn on Flow',
  'Ask for a layout idea',
];

const sfxMods = import.meta.glob('./sfx.ts', { eager: true }) as Record<string, { drop?: () => void }>;
function chime() {
  try { Object.values(sfxMods)[0]?.drop?.(); } catch { /* optional */ }
}

function readDone() { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }

const COLORS = ['#0b5fff', '#16a34a', '#f59e0b', '#e11d48', '#8b5cf6'];
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function burst(canvas: HTMLCanvasElement | null) {
  if (!canvas || reduced()) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width, H = canvas.height;
  const ps = Array.from({ length: 22 }, () => ({
    x: W / 2, y: H / 2, vx: (Math.random() - 0.5) * 7, vy: -Math.random() * 6 - 1,
    c: COLORS[Math.floor(Math.random() * COLORS.length)], r: Math.random() * 2 + 1.5,
  }));
  let f = 0;
  const tick = () => {
    ctx.clearRect(0, 0, W, H);
    f++;
    for (const p of ps) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.28;
      ctx.globalAlpha = Math.max(0, 1 - f / 40); ctx.fillStyle = p.c;
      ctx.fillRect(p.x, p.y, p.r * 1.6, p.r);
    }
    if (f < 40) requestAnimationFrame(tick); else ctx.clearRect(0, 0, W, H);
  };
  requestAnimationFrame(tick);
}

export default function Quests() {
  const started = useStore(st => st.started);
  const assistant = useStore(st => st.modal === 'assistant');
  const [gone, setGone] = useState(readDone);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<boolean[]>([false, false, false, false]);
  const [nice, setNice] = useState(false);
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const doneRef = useRef(done);

  useEffect(() => {
    if (gone || !started) return;
    const posMap = (items: { id: string; position: { x: number; y: number } }[]) =>
      new Map(items.map(i => [i.id, `${i.position.x},${i.position.y}`] as const));
    const init = useStore.getState();
    let prevCount = init.project.items.length;
    let prevPos = posMap(init.project.items);
    let prevProject = init.project;
    const tick = (i: number) => {
      if (doneRef.current[i]) return;
      const next = doneRef.current.slice(); next[i] = true;
      doneRef.current = next;
      setDone(next);
      burst(canvases.current[i]);
      chime();
    };
    if (init.showFlow) tick(2);
    if (init.modal === 'assistant') tick(3);
    return useStore.subscribe(st => {
      if (st.project !== prevProject) {
        const items = st.project.items;
        if (st.project.id === prevProject.id) {
          if (items.length > prevCount) tick(0);
          for (const it of items) {
            const old = prevPos.get(it.id);
            if (old !== undefined && old !== `${it.position.x},${it.position.y}`) { tick(1); break; }
          }
        }
        prevProject = st.project; prevCount = items.length; prevPos = posMap(items);
      }
      if (st.showFlow) tick(2);
      if (st.modal === 'assistant') tick(3);
    });
  }, [gone, started]);

  const count = done.filter(Boolean).length;
  const all = count === QUESTS.length;

  useEffect(() => {
    if (!all) return;
    const t1 = setTimeout(() => setNice(true), 700);
    const t2 = setTimeout(() => {
      try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ }
      setGone(true);
    }, 2700);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [all]);

  if (!started || gone || assistant) return null;

  if (!open) {
    const C = 2 * Math.PI * 14;
    return (
      <button className={s.ring} onClick={() => setOpen(true)} aria-label={`Getting started, ${count} of ${QUESTS.length} done. Expand`}>
        <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="14" fill="none" stroke="var(--line)" strokeWidth="3" />
          <circle cx="20" cy="20" r="14" fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round"
            strokeDasharray={C} strokeDashoffset={C * (1 - count / QUESTS.length)} transform="rotate(-90 20 20)" />
        </svg>
        <span>{count}/{QUESTS.length}</span>
      </button>
    );
  }

  return (
    <aside className={s.card} aria-label="Getting started">
      <header className={s.head}>
        <span className={s.title}>{nice ? 'Nice work' : `Getting started · ${count}/${QUESTS.length}`}</span>
        <button className={s.collapse} onClick={() => setOpen(false)} aria-label="Collapse"><ChevronDown size={16} aria-hidden="true" /></button>
      </header>
      {!nice && (
        <ul className={s.list}>
          {QUESTS.map((q, i) => (
            <li key={q} className={done[i] ? s.done : ''}>
              <span className={s.box}>
                {done[i] && <Check size={12} strokeWidth={3} aria-hidden="true" />}
                <canvas ref={el => { canvases.current[i] = el; }} className={s.confetti} width={120} height={80} aria-hidden="true" />
              </span>
              <span className={s.label}>{q}</span>
              {done[i] && <span className={s.sr}>done</span>}
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
