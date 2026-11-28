import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Building2, DoorOpen, Globe, Map as MapIcon, type LucideIcon } from 'lucide-react';
import type { ZoneKind } from '../core/types';
import { useStore } from '../core/store';
import { useNav } from './navStore';
import { useWorld } from '../render/scene/world';
import { useStory } from '../ui/StoryPanel';
import { useInsights } from '../ui/Insights';
import { useScoreOpen } from '../ui/ScoreBadge';
import { crossing, levelOf, segmentFill, type Level } from './scale';

const STOPS: { level: Level; label: string; Icon: LucideIcon }[] = [
  { level: 'world', label: 'World', Icon: Globe },
  { level: 'site', label: 'Site', Icon: MapIcon },
  { level: 'building', label: 'Building', Icon: Building2 },
  { level: 'room', label: 'Room', Icon: DoorOpen },
];
const ROOM_ORDER: ZoneKind[] = ['room', 'work', 'loading', 'storage'];
const SHOW_MS = 1500;
const EDGE_PX = 36;

/** Altitude rail on the right edge: where you are on the World · Site · Building · Room ladder, and how close a push is. */
export default function AltitudeRail() {
  const view = useStore(s => s.view);
  const started = useStore(s => s.started);
  const panelOpen = useStore(s => s.panel !== 'none');
  const firstRoom = useStore(s => {
    for (const k of ROOM_ORDER) { const z = s.project.zones.find(x => x.kind === k && x.polygon.length >= 3); if (z) return z.id; }
    return null;
  });
  const pressure = useNav(s => s.pressure);
  const dir = useNav(s => s.dir);
  const zoomAt = useNav(s => s.zoomAt);
  const room = useNav(s => s.room);
  const inRoom = useNav(s => s.inRoom);
  const outdoors = useWorld(s => s.world === 'site') && view === 'walk';

  const [visible, setVisible] = useState(false);
  const [hover, setHover] = useState(false);
  const hold = useRef(false);
  const railHover = useRef(false);
  const timer = useRef(0);
  // The object card (in a building) and the building card (on the site) sit at the top right: keep beside them.
  const storyOpen = useStory(s => s.open);
  const insightsOpen = useInsights(s => s.open);
  const scoreOpen = useScoreOpen(s => s.open);
  const itemCard = useStore(s => s.panel === 'none' && s.view !== 'site' && s.view !== 'world' && s.selection.length > 0
    && s.project.items.some(i => s.selection.includes(i.id))) && !scoreOpen;
  const buildingCard = useStore(s => s.panel === 'none' && s.view === 'site' && s.selection.length === 1 && s.selection[0].startsWith('b:'));
  const cardOpen = (itemCard || buildingCard) && !storyOpen && !insightsOpen && typeof window !== 'undefined' && window.innerWidth >= 760;
  const right = panelOpen ? 316 : cardOpen ? 288 : 12;

  const poke = useCallback(() => {
    setVisible(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { if (!hold.current) setVisible(false); }, SHOW_MS);
  }, []);
  const setHold = useCallback((on: boolean) => {
    if (hold.current === on) return;
    hold.current = on;
    if (on) { window.clearTimeout(timer.current); setVisible(true); } else poke();
  }, [poke]);

  useEffect(() => { if (zoomAt) poke(); }, [zoomAt, poke]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Pointer near the right edge, level with the rail, brings it up.
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const near = e.clientX >= window.innerWidth - right - EDGE_PX && Math.abs(e.clientY - window.innerHeight / 2) < 130;
      if (near) setHold(true);
      else if (!railHover.current) setHold(false);
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [right, setHold]);

  if (!started) return null;

  const cur = outdoors ? 'site' : levelOf(view, inRoom);
  const dest = dir && pressure > 0 ? crossing(view, dir) : null;
  const pushing = !!dest && dir === 'out';
  const roomId = room ?? firstRoom;
  const sideW = typeof window !== 'undefined' && window.innerWidth < 760 ? '0px' : 'var(--sidebar-w, 280px)';

  const go = (l: Level) => {
    const s = useStore.getState(), t = Date.now(), id = s.project.activeBuildingId;
    const inBuilding = view === 'plan' || view === 'orbit' || view === 'walk';
    if (l === 'world') s.set({ view: 'world' });
    else if (l === 'site') { if (view !== 'site') s.set({ view: 'site', focus: view === 'world' ? null : { kind: 'building', id, t } }); }
    else if (l === 'building') s.set(inBuilding ? { view: view === 'walk' ? 'orbit' : view, focus: { kind: 'hall', t } } : { view: 'orbit' });
    else if (roomId) s.set({ view: view === 'plan' ? 'plan' : 'orbit', focus: { kind: 'zone', id: roomId, t } });
  };

  const rail: CSSProperties = {
    position: 'absolute', right, top: '50%', zIndex: 25, width: 28, padding: '5px 0', boxSizing: 'border-box',
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 999, boxShadow: 'var(--shadow)',
    opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none',
    transform: `translateY(-50%) translateX(${visible ? 0 : 6}px)`,
    transition: 'opacity var(--med, 220ms) var(--ease, ease-out), transform var(--med, 220ms) var(--ease, ease-out), right var(--med, 220ms) var(--ease, ease-out)',
  };

  return (
    <>
      <div
        aria-hidden
        style={{
          position: 'absolute', top: 0, right: 0, bottom: 0, left: sideW, zIndex: 12, pointerEvents: 'none',
          opacity: pushing ? Math.min(1, pressure * 1.15) : 0,
          transition: pushing ? 'opacity 80ms linear' : 'opacity 420ms ease-out',
          background: `radial-gradient(ellipse at center, transparent ${Math.round(72 - 34 * (pushing ? pressure : 0))}%, rgba(11, 40, 120, .34) 100%)`,
        }}
      />
      <nav
        aria-label="Scale"
        style={rail}
        onPointerEnter={() => { railHover.current = true; setHover(true); setHold(true); }}
        onPointerLeave={() => { railHover.current = false; setHover(false); setHold(false); }}
        onFocus={() => { setHover(true); setHold(true); }}
        onBlur={() => { if (!railHover.current) setHover(false); setHold(false); }}
      >
        {STOPS.map(({ level, label, Icon }, i) => {
          const lit = level === cur;
          const disabled = level === 'room' && !roomId;
          const seg = dest && i < STOPS.length - 1 ? segmentFill(cur, dest, pressure, i) : { fill: 0, up: false };
          return (
            <Fragment key={level}>
              <button
                type="button"
                aria-label={label}
                aria-current={lit ? 'location' : undefined}
                disabled={disabled}
                onClick={() => go(level)}
                style={{
                  position: 'relative', width: 20, height: 20, padding: 0, border: 0, borderRadius: 999, display: 'grid', placeItems: 'center',
                  background: lit ? 'var(--accent)' : 'transparent', color: lit ? 'var(--accent-ink, #fff)' : 'var(--muted)',
                  cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.35 : 1,
                  transition: 'background var(--fast, 150ms), color var(--fast, 150ms)',
                }}
              >
                <Icon size={12} strokeWidth={2.2} aria-hidden />
                {hover && (
                  <span
                    aria-hidden
                    style={{
                      position: 'absolute', right: 30, top: '50%', transform: 'translateY(-50%)', whiteSpace: 'nowrap',
                      fontSize: 11, lineHeight: '18px', padding: '0 7px', borderRadius: 999, pointerEvents: 'none',
                      background: 'var(--panel)',
                      color: lit ? 'var(--accent)' : 'var(--muted)', fontWeight: lit ? 600 : 400,
                    }}
                  >
                    {label}
                  </span>
                )}
              </button>
              {i < STOPS.length - 1 && (
                <span aria-hidden style={{ position: 'relative', width: 2, height: 16, margin: '3px 0', borderRadius: 2, background: 'var(--line)', overflow: 'hidden' }}>
                  <span style={{ position: 'absolute', left: 0, right: 0, [seg.up ? 'bottom' : 'top']: 0, height: `${seg.fill * 100}%`, background: 'var(--accent)', borderRadius: 2 }} />
                </span>
              )}
            </Fragment>
          );
        })}
      </nav>
    </>
  );
}
