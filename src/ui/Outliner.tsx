import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import {
  ChevronRight, LogIn, Factory, Warehouse, Building2, Paintbrush, Zap, Route, Footprints, SquareParking, DoorOpen,
  ArrowDownToLine, Fence, TreeDeciduous, Sprout, LandPlot, Container, Truck, Forklift, Bot, TrainFront, PersonStanding, Package,
  Plane, Layers, Compass, Square, Flame,
  type LucideIcon,
} from 'lucide-react';
import { useStore } from '../core/store';
import type { Zone, AssetDef, BuildingKind, Id, Item, SiteElement, SiteElementKind } from '../core/types';
import { getAsset, isCadAsset, PLACED_GROUPS, PLACED_GROUP_OF, type PlacedGroupId } from '../catalog/catalog';
import { buildingKindOf } from '../catalog/siteCatalog';
import { allStatuses, worst, STATUS_LABEL, type Status } from '../analysis/status';
import { useAnalysis } from '../analysis/useAnalysis';
import s from './Catalog.module.css';

const byLabel = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const ROOM_KINDS = new Set(['room', 'work', 'loading', 'storage']);

const ROOM_COLOURS = ['#64748b', '#2563eb', '#0d9488', '#16a34a', '#d97706', '#9333ea'];
const bare: CSSProperties = { border: 0, background: 'none', padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer' };

/** A room: double-click the name to rename, the dot picks a colour. Both go through setZones. */
function RoomRow({ z, on, onFocus }: { z: Zone; on: boolean; onFocus: () => void }) {
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(z.name);
  const [pick, setPick] = useState(false);
  useEffect(() => setName(z.name), [z.name]);
  const change = (patch: Partial<Zone>) => {
    const st = useStore.getState();
    st.apply({ t: 'setZones', zones: st.project.zones.map(x => (x.id === z.id ? { ...x, ...patch } : x)) });
  };
  const commit = () => { setEdit(false); const v = name.trim(); if (v && v !== z.name) change({ name: v }); else setName(z.name); };
  return (
    <div className={`${s.oRow} ${on ? s.oRowOn : ''}`} style={{ position: 'relative' }} onClick={onFocus} onDoubleClick={() => setEdit(true)}>
      <button style={{ ...bare, display: 'grid', placeItems: 'center' }} aria-label={`Colour of ${z.name}`} aria-expanded={pick}
        onClick={e => { e.stopPropagation(); setPick(p => !p); }} onDoubleClick={e => e.stopPropagation()}>
        <span className={s.swatch} style={{ background: z.color }} />
      </button>
      {edit ? (
        <input autoFocus aria-label="Room name" value={name} onChange={e => setName(e.target.value)} onBlur={commit} onClick={e => e.stopPropagation()}
          onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') commit(); else if (e.key === 'Escape') { setName(z.name); setEdit(false); } }}
          style={{ flex: 1, minWidth: 0, font: 'inherit', color: 'inherit', background: 'var(--hover)', border: '1px solid var(--accent)', borderRadius: 6, padding: '2px 6px' }} />
      ) : (
        <button style={{ ...bare, flex: 1, minWidth: 0, textAlign: 'left' }} className={s.oName} onKeyDown={e => { if (e.key === 'F2') setEdit(true); }}>{z.name}</button>
      )}
      {pick && (
        <div role="group" aria-label="Room colour" onClick={e => e.stopPropagation()}
          style={{ position: 'absolute', left: 8, top: 34, zIndex: 5, display: 'flex', gap: 6, padding: 6, background: 'var(--panel, var(--bg))', border: '1px solid var(--line)', borderRadius: 10, boxShadow: '0 6px 20px rgba(15,23,42,.18)' }}>
          {ROOM_COLOURS.map(c => (
            <button key={c} aria-label={`Colour ${c}`} onClick={() => { change({ color: c }); setPick(false); }}
              style={{ ...bare, width: 18, height: 18, borderRadius: '50%', background: c, boxShadow: z.color === c ? '0 0 0 2px var(--ink)' : 'inset 0 0 0 1px rgba(0,0,0,.15)' }} />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- shared pieces ----------

export function StatusDot({ status }: { status: Status }) {
  return <span className={`${s.dot} ${s[`dot_${status}`]}`} role="img" aria-label={STATUS_LABEL[status]} title={STATUS_LABEL[status]} />;
}

function GroupHead({ name, count, open, status, onToggle }: { name: string; count: number; open: boolean; status?: Status; onToggle: () => void }) {
  return (
    <button className={`${s.groupHead} ${open ? s.open : ''}`} onClick={onToggle} aria-expanded={open}>
      <ChevronRight size={14} className={s.chev} />
      <span className={s.groupName}>{name}</span>
      {/* Counts stay out of sight (categorical UI) but are read out. */}
      <span className="sr-only">, {count}</span>
      {status && <StatusDot status={status} />}
    </button>
  );
}

const BUILDING_ICON: Record<BuildingKind, LucideIcon> = {
  workshop: Factory, assembly: Factory, warehouse: Warehouse, office: Building2, paint: Paintbrush, utility: Zap,
  hangar: Plane, composite: Layers, parking: SquareParking,
};
const ELEMENT_ICON: Record<SiteElementKind, LucideIcon> = {
  road: Route, walkway: Footprints, parking: SquareParking, gate: DoorOpen, dock: ArrowDownToLine, fence: Fence,
  tree: TreeDeciduous, lawn: Sprout, yard: LandPlot, container: Container,
  runway: Plane, taxiway: Plane, apron: Square, compass: Compass, pen: Flame,
};
const ASSET_ICON: Record<string, LucideIcon> = {
  tree: TreeDeciduous, parking: SquareParking, container: Container, dock: ArrowDownToLine,
  truck: Truck, forklift: Forklift, agv: Bot, tugger: TrainFront, person: PersonStanding, aircraft: Plane,
};

/** Small tinted icon square used for buildings and site elements. */
function IconChip({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
  return <span className={s.iconChip} style={{ '--tint': color } as CSSProperties}><Icon size={13} strokeWidth={2} /></span>;
}

// ---------- isometric building drawing (library tiles for building templates) ----------

type P3 = [number, number, number];
const COS30 = Math.cos(Math.PI / 6);

function shade(hex: string, t: number) {
  const n = parseInt(hex.replace('#', ''), 16);
  const f = (c: number) => Math.round(t >= 0 ? c + (255 - c) * t : c * (1 + t));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function BuildingIso({ size, color, w0, d0, h0, flat }: { size: number; color: string; w0: number; d0: number; h0: number; flat: boolean }) {
  const m = Math.max(w0, d0, 0.01);
  const w = w0 / m, d = d0 / m, h = Math.min(0.62, Math.max(0.24, h0 / m));
  const alongX = w >= d;
  const r = flat ? 0 : Math.min(w, d) * 0.24;
  const faces: { pts: P3[]; fill: string }[] = [];
  const wallR = 'var(--iso-wall-r)', wallL = 'var(--iso-wall-l)';
  if (!flat) {
    faces.push({ fill: shade(color, -0.25), pts: alongX
      ? [[0, 0, h], [w, 0, h], [w, d / 2, h + r], [0, d / 2, h + r]]
      : [[0, 0, h], [0, d, h], [w / 2, d, h + r], [w / 2, 0, h + r]] });
  }
  faces.push({ fill: wallR, pts: [[w, 0, 0], [w, d, 0], [w, d, h], [w, 0, h]] });
  faces.push({ fill: wallL, pts: [[0, d, 0], [w, d, 0], [w, d, h], [0, d, h]] });
  const dw = Math.min(0.24 * w, 0.2), dx = 0.16 * w;
  faces.push({ fill: shade(color, -0.45), pts: [[dx, d, 0], [dx + dw, d, 0], [dx + dw, d, h * 0.58], [dx, d, h * 0.58]] });
  if (flat) {
    faces.push({ fill: shade(color, 0.15), pts: [[0, 0, h], [w, 0, h], [w, d, h], [0, d, h]] });
  } else {
    faces.push({ fill: alongX ? wallR : wallL, pts: alongX ? [[w, 0, h], [w, d, h], [w, d / 2, h + r]] : [[0, d, h], [w, d, h], [w / 2, d, h + r]] });
    faces.push({ fill: color, pts: alongX
      ? [[0, d / 2, h + r], [w, d / 2, h + r], [w, d, h], [0, d, h]]
      : [[w / 2, 0, h + r], [w / 2, d, h + r], [w, d, h], [w, 0, h]] });
  }
  const proj = ([x, y, z]: P3) => [(x - y) * COS30, (x + y) * 0.5 - z] as const;
  const all = faces.flatMap(f => f.pts.map(proj));
  const minX = Math.min(...all.map(p => p[0])), maxX = Math.max(...all.map(p => p[0]));
  const minY = Math.min(...all.map(p => p[1])), maxY = Math.max(...all.map(p => p[1]));
  const pad = 0.04, span = Math.max(maxX - minX, maxY - minY);
  const k = (1 - pad * 2) / span;
  const ox = pad + ((1 - pad * 2) - (maxX - minX) * k) / 2, oy = pad + ((1 - pad * 2) - (maxY - minY) * k) / 2;
  const pt = (p: P3) => { const [x, y] = proj(p); return `${((x - minX) * k + ox) * 100},${((y - minY) * k + oy) * 100}`; };
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      {faces.map((f, i) => <polygon key={i} points={f.pts.map(pt).join(' ')} fill={f.fill} stroke="var(--iso-edge)" strokeWidth={1.2} strokeLinejoin="round" />)}
    </svg>
  );
}

/** Library tile for a site asset: a small drawing for buildings, a tinted icon for everything else. */
export function SiteTile({ asset, size }: { asset: AssetDef; size: number }) {
  const shape = asset.model.kind === 'procedural' ? asset.model.shape : '';
  if (shape === 'building') {
    const kind = buildingKindOf(asset.id);
    return (
      <span className={s.siteTile} style={{ width: size, height: size }} aria-hidden="true">
        <BuildingIso size={size} color={asset.color} w0={asset.size.w} d0={asset.size.d} h0={asset.size.h} flat={kind === 'office'} />
      </span>
    );
  }
  const Icon = ASSET_ICON[shape] ?? Package;
  return (
    <span className={`${s.siteTile} ${s.tinted}`} style={{ width: size, height: size, '--tint': asset.color } as CSSProperties} aria-hidden="true">
      <Icon size={Math.round(size * 0.48)} strokeWidth={1.75} />
    </span>
  );
}

// ---------- collapsible groups that survive tab switches ----------

const remembered = new Set<string>();
function useClosed() {
  const [closed, setClosed] = useState<Set<string>>(() => new Set(remembered));
  const toggle = (id: string) => setClosed(c => {
    const n = new Set(c);
    if (n.has(id)) { n.delete(id); remembered.delete(id); } else { n.add(id); remembered.add(id); }
    return n;
  });
  const open = (id: string) => setClosed(c => {
    if (!c.has(id)) return c;
    const n = new Set(c); n.delete(id); remembered.delete(id); return n;
  });
  return { closed, toggle, open };
}

/** Arrow keys walk the selectable rows; the shortcut layer must not also nudge the selection. */
function walk(e: KeyboardEvent<HTMLDivElement>, ids: string[], lead: string | undefined, root: HTMLDivElement | null, pick: (id: string) => void) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  e.stopPropagation();
  if (!ids.length) return;
  const at = lead ? ids.indexOf(lead) : -1;
  const down = e.key === 'ArrowDown';
  const next = at < 0 ? (down ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, at + (down ? 1 : -1)));
  pick(ids[next]);
  requestAnimationFrame(() => root?.querySelector<HTMLElement>(`[data-row="${CSS.escape(ids[next])}"]`)?.focus());
}

function Section({ id, name, count, status, closed, toggle, children }: {
  id: string; name: string; count: number; status?: Status; closed: Set<string>; toggle: (id: string) => void; children: ReactNode;
}) {
  const open = !closed.has(id);
  return (
    <section className={s.group} role="group" aria-label={name}>
      <GroupHead name={name} count={count} open={open} status={status} onToggle={() => toggle(id)} />
      {open && children}
    </section>
  );
}

// ---------- building view: rooms + equipment by category ----------

function BuildingList() {
  const project = useStore(st => st.project);
  const selection = useStore(st => st.selection);
  const focus = useStore(st => st.focus);
  const select = useStore(st => st.select);
  const set = useStore(st => st.set);
  const { closed, toggle, open } = useClosed();
  const root = useRef<HTMLDivElement>(null);

  const { conflicts } = useAnalysis();
  const statuses = useMemo(() => allStatuses(project, conflicts), [project, conflicts]);
  const rooms = useMemo(() => project.zones.filter(z => ROOM_KINDS.has(z.kind)).sort((a, b) => byLabel.compare(a.name, b.name)), [project.zones]);
  const groups = useMemo(() => {
    const by = new Map<PlacedGroupId, Item[]>();
    for (const i of project.items) {
      const a = getAsset(i.assetId, project.library);
      const g: PlacedGroupId = i.provenance.source === 'cad' || (a && isCadAsset(a)) ? 'cad' : a ? PLACED_GROUP_OF[a.category] ?? 'other' : 'other';
      if (!by.has(g)) by.set(g, []);
      by.get(g)!.push(i);
    }
    return PLACED_GROUPS.filter(g => by.has(g.id)).map(g => {
      const items = by.get(g.id)!.sort((a, b) => byLabel.compare(a.label, b.label) || byLabel.compare(a.name, b.name));
      const status = items.reduce<Status>((w, i) => worst(w, statuses.get(i.id)?.status ?? 'ok'), 'ok');
      return { ...g, items, status };
    });
  }, [project.items, project.library, statuses]);

  const sel = useMemo(() => new Set(selection), [selection]);
  const lead = selection[selection.length - 1];
  const leadGroup = groups.find(g => g.items.some(i => i.id === lead))?.id;

  // Follow selections made in the hall: open its group and bring the row into view.
  useEffect(() => {
    if (!lead) return;
    if (leadGroup) open(leadGroup);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(lead)}"]`)?.scrollIntoView({ block: 'nearest' }));
  }, [lead, leadGroup]);

  const visible = groups.filter(g => !closed.has(g.id)).flatMap(g => g.items.map(i => i.id));
  const pickItem = (id: Id, e?: MouseEvent) => {
    if (e && (e.shiftKey || e.ctrlKey || e.metaKey)) { select([id], true); return; }
    select([id]);
    set({ focus: { kind: 'item', id, t: Date.now() } });
  };
  const hover = (id: Id | null) => {
    const st = useStore.getState();
    if (id) st.set({ hover: id });
    else if (st.hover && visible.includes(st.hover)) st.set({ hover: null });
  };

  if (!rooms.length && !groups.length) return <div className={`${s.scroll} ${s.empty}`}>Nothing placed yet</div>;

  return (
    <div ref={root} className={`${s.scroll} ${s.outliner}`} aria-label="In building" onKeyDown={e => walk(e, visible, lead, root.current, id => select([id]))}>
      {rooms.length > 0 && (
        <Section id="rooms" name="Rooms" count={rooms.length} closed={closed} toggle={toggle}>
          {rooms.map(z => <RoomRow key={z.id} z={z} on={focus?.kind === 'zone' && focus.id === z.id} onFocus={() => set({ focus: { kind: 'zone', id: z.id, t: Date.now() } })} />)}
        </Section>
      )}
      {groups.map(g => (
        <Section key={g.id} id={g.id} name={g.name} count={g.items.length} status={g.status} closed={closed} toggle={toggle}>
          {g.items.map(i => {
            const on = sel.has(i.id);
            return (
              <button
                key={i.id}
                data-row={i.id}
                className={`${s.oRow} ${on ? s.oRowOn : ''}`}
                aria-pressed={on}
                onClick={e => pickItem(i.id, e)}
                onMouseEnter={() => hover(i.id)}
                onMouseLeave={() => hover(null)}
              >
                <span className={s.chip}>{i.label}</span>
                <span className={s.oName}>{i.name}</span>
                <StatusDot status={statuses.get(i.id)?.status ?? 'ok'} />
              </button>
            );
          })}
        </Section>
      ))}
    </div>
  );
}

// ---------- site view: buildings + outdoor elements ----------

/** Outdoor rows are ordered by kind, then name. */
const KIND_ORDER: SiteElementKind[] = ['runway', 'taxiway', 'apron', 'road', 'walkway', 'fence', 'gate', 'dock', 'parking', 'yard', 'pen', 'lawn', 'tree', 'container', 'compass'];
const KIND_NAME: Record<SiteElementKind, string> = {
  road: 'Road', walkway: 'Walkway', parking: 'Parking', gate: 'Gate', dock: 'Loading dock', fence: 'Fence',
  tree: 'Tree', lawn: 'Lawn', yard: 'Yard', container: 'Container',
  runway: 'Runway', taxiway: 'Taxiway', apron: 'Apron', compass: 'North arrow', pen: 'Pen',
};
const ELEMENT_TINT = '#64748b';

function SiteList() {
  const buildings = useStore(st => st.project.buildings);
  const active = useStore(st => st.project.activeBuildingId);
  const elements = useStore(st => st.project.site.elements);
  const selection = useStore(st => st.selection);
  const select = useStore(st => st.select);
  const set = useStore(st => st.set);
  const apply = useStore(st => st.apply);
  const { closed, toggle } = useClosed();
  const root = useRef<HTMLDivElement>(null);

  const sel = useMemo(() => new Set(selection), [selection]);
  const lead = selection[selection.length - 1];
  const sorted = useMemo(() => [...buildings].sort((a, b) => byLabel.compare(a.name, b.name)), [buildings]);
  const outdoor = useMemo(() => {
    const seen: Partial<Record<SiteElementKind, number>> = {};
    const total: Partial<Record<SiteElementKind, number>> = {};
    for (const e of elements) if (!e.name) total[e.kind] = (total[e.kind] ?? 0) + 1;
    const named = (e: SiteElement) => {
      if (e.name) return e.name;
      const n = (seen[e.kind] = (seen[e.kind] ?? 0) + 1);
      return (total[e.kind] ?? 0) > 1 ? `${KIND_NAME[e.kind]} ${n}` : KIND_NAME[e.kind];
    };
    return elements.map(e => ({ el: e, name: named(e) }))
      .sort((a, b) => KIND_ORDER.indexOf(a.el.kind) - KIND_ORDER.indexOf(b.el.kind) || byLabel.compare(a.name, b.name));
  }, [elements]);

  useEffect(() => {
    if (lead) root.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(lead)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [lead]);

  const focusBuilding = (id: Id) => { select([`b:${id}`]); set({ focus: { kind: 'building', id, t: Date.now() } }); };
  const enter = (id: Id, name: string) => {
    if (id !== useStore.getState().project.activeBuildingId) apply({ t: 'enterBuilding', id }, `Open ${name}`);
    select([]);
    set({ view: 'orbit' });
  };
  const visible = [
    ...(closed.has('buildings') ? [] : sorted.map(b => `b:${b.id}`)),
    ...(closed.has('outdoor') ? [] : outdoor.map(r => `e:${r.el.id}`)),
  ];
  const pickRow = (key: string) => {
    if (key.startsWith('b:')) focusBuilding(key.slice(2));
    else select([key]);
  };

  return (
    <div ref={root} className={`${s.scroll} ${s.outliner}`} aria-label="On site" onKeyDown={e => walk(e, visible, lead, root.current, pickRow)}>
      {sorted.length > 0 && <Section id="buildings" name="Buildings" count={sorted.length} closed={closed} toggle={toggle}>
        {sorted.map(b => {
          const key = `b:${b.id}`;
          const on = sel.has(key);
          return (
            <div key={b.id} className={s.oItem}>
              <button
                data-row={key}
                className={`${s.oRow} ${on ? s.oRowOn : ''}`}
                aria-pressed={on}
                onClick={() => focusBuilding(b.id)}
                onDoubleClick={() => enter(b.id, b.name)}
                onKeyDown={e => { if (e.key === 'Enter' && on) { e.preventDefault(); enter(b.id, b.name); } }}
              >
                <IconChip icon={BUILDING_ICON[b.kind] ?? Factory} color={b.color} />
                <span className={s.oName}>{b.name}</span>
                {b.id === active && <span className={s.here} role="img" aria-label="Current building" title="Current building" />}
              </button>
              <button className={s.enter} onClick={() => enter(b.id, b.name)} aria-label={`Open ${b.name}`} title="Open">
                <LogIn size={14} />
              </button>
            </div>
          );
        })}
      </Section>}
      {outdoor.length > 0 && (
        <Section id="outdoor" name="Outdoor" count={outdoor.length} closed={closed} toggle={toggle}>
          {outdoor.map(({ el, name }) => {
            const key = `e:${el.id}`;
            const on = sel.has(key);
            return (
              <button key={el.id} data-row={key} className={`${s.oRow} ${on ? s.oRowOn : ''}`} aria-pressed={on} onClick={() => select([key])}>
                <IconChip icon={ELEMENT_ICON[el.kind] ?? Package} color={el.kind === 'tree' || el.kind === 'lawn' ? '#16a34a' : ELEMENT_TINT} />
                <span className={s.oName}>{name}</span>
              </button>
            );
          })}
        </Section>
      )}
    </div>
  );
}

/** "In building" / "On site" tab: what the current view contains, grouped. */
export default function Outliner() {
  const view = useStore(st => st.view);
  return view === 'site' || view === 'world' ? <SiteList /> : <BuildingList />;
}
