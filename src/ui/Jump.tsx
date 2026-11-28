import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import {
  Box, CirclePlay, Footprints, Globe, Grid2x2, History, Image, LandPlot, LayoutTemplate, Plus, Rotate3d, Search,
  SquareDashed, Timer, Aperture, Command, type LucideIcon,
} from 'lucide-react';
import { useStore } from '../core/store';
import { resolvedBuildings } from '../core/site';
import type { BuildingKind, DocCore, Zone } from '../core/types';
import { indexPlaces, placeKey, rank, KIND_LABEL, type Place } from '../nav/place';
import { goTo } from '../nav/goTo';
import { installHistory, quietly, recentPlaces, restore, snapshot, type Stop } from '../nav/history';
import { KIND_ICON } from './TemplateGallery';
import MiniPlan from './MiniPlan';
import * as sfx from './sfx';
import s from './Jump.module.css';

// Jump: one keyboard-first palette to go anywhere (Ctrl/Cmd+P). Hovering a row previews it; Esc puts the camera back.

const useJump = create<{ open: boolean }>(() => ({ open: false }));
let cancelOpen: (() => void) | null = null;

/** Open the jump palette (for a search button anywhere in the chrome). */
export function openJump() { useJump.setState({ open: true }); }

const ICONS: Record<string, LucideIcon> = {
  site: LandPlot, world: Globe, room: SquareDashed, item: Box, version: History, plan: Grid2x2, orbit: Rotate3d,
  walk: Footprints, sim: Timer, lens: Aperture, present: CirclePlay, add: Plus, presets: LayoutTemplate, import: Image,
};
const iconFor = (key: string): LucideIcon =>
  key.startsWith('building:') ? KIND_ICON[key.slice(9) as BuildingKind] ?? LandPlot : ICONS[key] ?? Command;

const PREVIEW_MS = 250;

export default function Jump() {
  const open = useJump(st => st.open);
  useEffect(() => installHistory(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'p') return;
      e.preventDefault(); // not the browser's print dialog
      e.stopPropagation();
      if (cancelOpen) { cancelOpen(); return; }
      const st = useStore.getState();
      if (st.started && st.modal === 'none') openJump();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return open ? <Palette /> : null;
}

function Palette() {
  const project = useStore(st => st.project);
  const places = useMemo(() => indexPlaces(project), [project]);
  const start = useRef<Stop>(snapshot());
  const returnTo = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  const previewed = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [thumb, setThumb] = useState<Place | null>(null);

  const recent = useMemo(() => recentPlaces(places, 6), [places]);
  const empty = !query.trim();
  const rows = useMemo(() => {
    if (!empty) return rank(query, places, 40);
    if (recent.length) return recent;
    return places.filter(p => p.kind === 'site' || p.kind === 'building' || (p.kind === 'command' && (p.id === 'plan' || p.id === 'orbit' || p.id === 'walk'))).slice(0, 6);
  }, [empty, query, places, recent]);
  const current = rows[Math.min(active, rows.length - 1)];

  const close = () => {
    cancelOpen = null;
    useJump.setState({ open: false });
    const el = returnTo.current;
    if (el && el !== document.body && el.isConnected) el.focus({ preventScroll: true });
  };
  const cancel = () => {
    if (previewed.current) restore(start.current);
    close();
  };
  const commit = (p: Place | undefined) => {
    if (!p) return;
    close();
    sfx.pick();
    goTo(p, { from: start.current });
  };

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    cancelOpen = cancel;
    return () => { if (cancelOpen === cancel) cancelOpen = null; };
  });

  useEffect(() => { setActive(0); }, [query]);

  // Preview the row the user rests on: a camera glide inside this building, a thumbnail for anywhere else.
  const currentKey = current ? placeKey(current) : '';
  useEffect(() => {
    setThumb(null);
    if (!current) return;
    const id = window.setTimeout(() => {
      const st = useStore.getState();
      const inside = st.view === 'plan' || st.view === 'orbit';
      if ((current.kind === 'room' || current.kind === 'item') && inside && current.buildingId === st.project.activeBuildingId) {
        previewed.current = true;
        quietly(() => st.set({ focus: { kind: current.kind === 'room' ? 'zone' : 'item', id: current.id, t: Date.now() } }));
      } else if (current.kind === 'room' || current.kind === 'item' || current.kind === 'building' || current.kind === 'version') {
        setThumb(current);
      }
    }, PREVIEW_MS);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const move = (d: number) => {
    if (!rows.length) return;
    setActive(a => (Math.min(a, rows.length - 1) + d + rows.length) % rows.length);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === 'ArrowDown' || (k === 'Tab' && !e.shiftKey)) move(1);
    else if (k === 'ArrowUp' || (k === 'Tab' && e.shiftKey)) move(-1);
    else if (k === 'PageDown') move(Math.min(5, rows.length - 1 - active) || 0);
    else if (k === 'PageUp') move(-Math.min(5, active));
    else if (k === 'Enter') commit(current);
    else if (k === 'Escape') cancel();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const listId = 'jump-list';
  const optId = (i: number) => `jump-opt-${i}`;

  return (
    <div className={s.layer} data-jump-open>
      <div className={s.scrim} onMouseDown={cancel} aria-hidden />
      <div className={s.box} role="dialog" aria-modal="true" aria-label="Jump to">
        <div className={s.palette}>
          <div className={s.field}>
            <Search size={16} className={s.searchIcon} aria-hidden />
            <input
              ref={input}
              className={s.input}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Jump to…"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={current ? optId(Math.min(active, rows.length - 1)) : undefined}
              aria-autocomplete="list"
              spellCheck={false}
              autoComplete="off"
            />
          </div>
          {empty && recent.length > 0 && <div className={s.section}>Recent</div>}
          <div ref={list} id={listId} className={s.list} role="listbox" aria-label="Places">
            {rows.map((p, i) => (
              <Row
                key={placeKey(p)} place={p} query={query} id={optId(i)} index={i}
                active={i === Math.min(active, rows.length - 1)}
                onHover={() => setActive(i)}
                onPick={() => commit(p)}
              />
            ))}
            {!rows.length && <div className={s.none}>No matches</div>}
          </div>
          <div className={s.foot} aria-hidden>
            <span><kbd className="kbd">Alt</kbd><kbd className="kbd">←</kbd> Back</span>
          </div>
        </div>
        {thumb && <Thumb place={thumb} />}
      </div>
    </div>
  );
}

function Row({ place, query, id, index, active, onHover, onPick }: {
  place: Place; query: string; id: string; index: number; active: boolean; onHover: () => void; onPick: () => void;
}) {
  const Icon = iconFor(place.icon);
  const name = place.tag && place.label.startsWith(`${place.tag} `) ? place.label.slice(place.tag.length + 1) : place.label;
  return (
    <div
      id={id} data-i={index} role="option" aria-selected={active}
      className={`${s.row} ${active ? s.active : ''}`}
      data-kind={place.kind}
      onMouseMove={active ? undefined : onHover}
      onMouseDown={e => e.preventDefault()}
      onClick={onPick}
    >
      <span className={s.icon} aria-hidden><Icon size={15} strokeWidth={1.9} /></span>
      <span className={s.text}>
        {place.tag && name !== place.label && <span className={s.tag}>{place.tag}</span>}
        <span className={s.label}>{highlight(name, query)}</span>
        {place.path && <span className={s.path}>{place.path}</span>}
      </span>
      {place.hint
        ? <kbd className="kbd" aria-label={`Shortcut ${place.hint}`}>{place.hint}</kbd>
        : place.kind === 'item' ? null : <span className={s.kind}>{KIND_LABEL[place.kind]}</span>}
    </div>
  );
}

/** Bold the first stretch of the label that matches the query. */
function highlight(text: string, query: string): ReactNode {
  const q = query.trim().toLowerCase();
  if (!q) return text;
  const at = text.toLowerCase().indexOf(q);
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark className={s.mark}>{text.slice(at, at + q.length)}</mark>{text.slice(at + q.length)}</>;
}

/** Top-down thumbnail of a place in another building (or another version), target highlighted. */
function Thumb({ place }: { place: Place }) {
  const project = useStore(st => st.project);
  const data = useMemo(() => {
    if (place.kind === 'version') {
      const pr = project.proposals.find(p => p.id === place.id);
      return pr ? { title: pr.name, doc: pr.snapshot as DocCore, zone: undefined as Zone | undefined, hl: undefined as Set<string> | undefined } : null;
    }
    const b = resolvedBuildings(project).find(x => x.id === (place.buildingId ?? place.id));
    if (!b) return null;
    const zone = place.kind === 'room' ? b.doc.zones.find(z => z.id === place.id) : undefined;
    const hl = place.kind === 'item' ? new Set([place.id]) : undefined;
    return { title: place.kind === 'building' ? b.name : place.label, doc: b.doc as DocCore, zone, hl };
  }, [place, project]);
  if (!data) return null;
  const { hall } = data.doc;
  const H = 156;
  const vb = `-0.3 -0.3 ${hall.width + 0.6} ${hall.depth + 0.6}`;
  const sw = Math.max(hall.width, hall.depth) * 0.012;
  return (
    <aside className={s.thumb} aria-label={`Preview of ${data.title}`}>
      <div className={s.plan}>
        <MiniPlan doc={data.doc} highlight={data.hl} height={H} title={data.title} />
        <svg className={s.overlay} viewBox={vb} preserveAspectRatio="xMidYMid meet" style={{ height: H }} aria-hidden>
          {data.zone && (
            <polygon
              points={data.zone.polygon.map(p => `${p.x},${p.y}`).join(' ')}
              fill="var(--accent)" fillOpacity={0.18} stroke="var(--accent)" strokeWidth={sw} strokeLinejoin="round"
            />
          )}
          {place.kind === 'building' && (
            <rect x={0} y={0} width={hall.width} height={hall.depth} fill="none" stroke="var(--accent)" strokeWidth={sw * 1.4} />
          )}
        </svg>
      </div>
    </aside>
  );
}
