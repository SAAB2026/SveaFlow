import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Globe2, LandPlot, MousePointerClick, Plus, Scan } from 'lucide-react';
import { useStore } from '../core/store';
import { activeBuilding } from '../core/site';
import { KIND_ICON, openGallery } from './TemplateGallery';
import { onMenuKey, useDismiss } from './ProjectMenu';
import type { ZoneKind } from '../core/types';
import s from './Breadcrumb.module.css';

// Where am I: Site › Building › Room. Each crumb is also the switcher for its level.

const ROOM_KINDS: ZoneKind[] = ['room', 'work', 'loading', 'storage'];
const ENTERED_KEY = 'sveaflow:entered';
const readEntered = () => { try { return localStorage.getItem(ENTERED_KEY) === '1'; } catch { return false; } };

export default function Breadcrumb() {
  const view = useStore(st => st.view);
  const project = useStore(st => st.project);
  const focus = useStore(st => st.focus);
  const tool = useStore(st => st.tool); // site drawing tools use 'route'
  const [open, setOpen] = useState<'none' | 'building' | 'room'>('none');
  const root = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(() => setOpen('none')).current;
  useDismiss(root, open !== 'none', close);

  useEffect(() => {
    if (open === 'none') return;
    requestAnimationFrame(() => {
      const m = menu.current;
      (m?.querySelector<HTMLElement>('[aria-checked="true"]') ?? m?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
    });
  }, [open]);
  useEffect(() => { if (view === 'site') setOpen('none'); }, [view]);
  // The double-click hint is only needed until the first time a building is entered.
  const [entered, setEntered] = useState(readEntered);
  useEffect(() => {
    if (entered || (view !== 'plan' && view !== 'orbit' && view !== 'walk')) return;
    setEntered(true);
    try { localStorage.setItem(ENTERED_KEY, '1'); } catch { /* storage blocked */ }
  }, [view, entered]);

  const atWorld = view === 'world';
  const atSite = view === 'site' || atWorld;
  const building = activeBuilding(project);
  const rooms = project.zones.filter(z => ROOM_KINDS.includes(z.kind));
  const room = focus?.kind === 'zone' ? rooms.find(z => z.id === focus.id) : undefined;

  const toSite = () => {
    const st = useStore.getState();
    setOpen('none');
    st.select([]);
    // Land framed on the building just left; this also drops a room focus that would outlive the visit.
    st.set({ view: 'site', placing: null, focus: { kind: 'building', id: st.project.activeBuildingId, t: Date.now() } });
  };
  const enter = (id: string) => {
    const st = useStore.getState();
    setOpen('none');
    if (id !== st.project.activeBuildingId) st.apply({ t: 'enterBuilding', id }, 'Switch building');
    st.select([]);
    st.set({ view: st.view === 'plan' ? 'plan' : 'orbit', placing: null, focus: { kind: 'hall', t: Date.now() } });
  };
  const frame = (id?: string) => {
    setOpen('none');
    useStore.getState().set({ focus: id ? { kind: 'zone', id, t: Date.now() } : { kind: 'hall', t: Date.now() } });
  };
  const toggle = (which: 'building' | 'room') => setOpen(o => (o === which ? 'none' : which));

  return (
    <nav ref={root} className={s.root} aria-label="Location">
      <ol className={`pill ${s.pill}`}>
        <li className={s.li}>
          <button className={`${s.crumb} ${atWorld ? s.current : ''}`} onClick={() => { setOpen('none'); useStore.getState().set({ view: 'world', placing: null, focus: null }); }} aria-current={atWorld ? 'page' : undefined} title="World map">
            <Globe2 size={15} aria-hidden className={s.icon} />
          </button>
        </li>
        <li className={s.li}>
          <ChevronRight size={14} className={s.sep} aria-hidden />
          <button className={`${s.crumb} ${view === 'site' ? s.current : ''}`} onClick={toSite} aria-current={view === 'site' ? 'page' : undefined}>
            <LandPlot size={15} aria-hidden className={s.icon} />
            <span className={s.label}>Site</span>
          </button>
        </li>

        {!atSite && building && (
          <li className={`${s.li} ${s.enter}`}>
            <ChevronRight size={14} className={s.sep} aria-hidden />
            <button
              className={`${s.crumb} ${!room ? s.current : ''}`}
              aria-haspopup="menu" aria-expanded={open === 'building'}
              aria-label={`Building: ${building.name}. Switch building`}
              onClick={() => toggle('building')}
            >
              <span className={s.dot} style={{ background: building.color }} aria-hidden />
              <span key={building.id} className={`${s.label} ${s.swap}`}>{building.name}</span>
              <ChevronDown size={14} className={s.chev} aria-hidden />
            </button>
            {open === 'building' && (
              <div ref={menu} className={`menu ${s.menu}`} role="menu" aria-label="Buildings" onKeyDown={onMenuKey}>
                {project.buildings.map(b => {
                  const Icon = KIND_ICON[b.kind] ?? LandPlot;
                  const on = b.id === building.id;
                  return (
                    <button key={b.id} role="menuitemradio" aria-checked={on} className={`menu-item ${s.item}`} onClick={() => enter(b.id)}>
                      <span className={s.dot} style={{ background: b.color }} aria-hidden />
                      <Icon size={15} aria-hidden />
                      <span className={s.itemName}>{b.name}</span>
                      {on && <Check size={15} className={s.check} aria-hidden />}
                    </button>
                  );
                })}
                <div className="menu-sep" role="separator" />
                <button role="menuitem" className={`menu-item ${s.add}`} onClick={() => { setOpen('none'); openGallery('building'); }}>
                  <Plus size={15} aria-hidden />New building…
                </button>
              </div>
            )}
          </li>
        )}

        {!atSite && building && rooms.length > 0 && (
          <li className={`${s.li} ${s.enter}`}>
            <ChevronRight size={14} className={s.sep} aria-hidden />
            <button
              className={`${s.crumb} ${room ? s.current : s.quiet}`}
              aria-haspopup="menu" aria-expanded={open === 'room'}
              aria-label={`Room: ${room ? room.name : 'whole building'}. Go to room`}
              onClick={() => toggle('room')}
            >
              {room && <span className={s.swatch} style={{ background: room.color }} aria-hidden />}
              <span key={room?.id ?? 'all'} className={`${s.label} ${s.swap}`}>{room ? room.name : 'Rooms'}</span>
              <ChevronDown size={14} className={s.chev} aria-hidden />
            </button>
            {open === 'room' && (
              <div ref={menu} className={`menu ${s.menu}`} role="menu" aria-label="Rooms" onKeyDown={onMenuKey}>
                <button role="menuitemradio" aria-checked={!room} className={`menu-item ${s.item}`} onClick={() => frame()}>
                  <Scan size={15} aria-hidden />
                  <span className={s.itemName}>Whole building</span>
                  {!room && <Check size={15} className={s.check} aria-hidden />}
                </button>
                <div className="menu-sep" role="separator" />
                {rooms.map(z => (
                  <button key={z.id} role="menuitemradio" aria-checked={room?.id === z.id} className={`menu-item ${s.item}`} onClick={() => frame(z.id)}>
                    <span className={s.swatch} style={{ background: z.color }} aria-hidden />
                    <span className={s.itemName}>{z.name}</span>
                    {room?.id === z.id && <Check size={15} className={s.check} aria-hidden />}
                  </button>
                ))}
              </div>
            )}
          </li>
        )}
      </ol>

      {view === 'site' && !entered && tool !== 'route' && (
        <span className={s.hint}>
          <MousePointerClick size={14} aria-hidden />Double-click to enter
        </span>
      )}
    </nav>
  );
}
