import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Plus, Search, Trash2, X } from 'lucide-react';
import { uid, useStore } from '../../core/store';
import type { Mover, Project, SiteFlow, SiteStop } from '../../core/types';
import { routeSite, routeSiteMemo, type SiteRoute } from '../../analysis/siteRoute';
import { LoadPicker, LoadToggle, Field, StatusChip, Swatches, useReorder } from './controls';
import { MOVERS, TRIP_PRESETS, loadClass, moverMeta } from './meta';
import { shortLabel, sitePlaces, stopKey, stopLabel, type Place } from './places';
import { useHandoff, clearHandoff } from '../handoff';
import s from '../FlowPanel.module.css';

const fmt = (m: number) => (m >= 100 ? m.toFixed(0) : m.toFixed(1));

function autoName(p: Project, stops: SiteStop[]): string {
  if (stops.length < 2) return 'New route';
  return `${shortLabel(p, stops[0])} → ${shortLabel(p, stops[stops.length - 1])}`;
}

export default function SiteRoutes() {
  const project = useStore(st => st.project);
  const [edit, setEdit] = useState<{ flow: SiteFlow; isNew: boolean } | null>(null);

  const draft = useHandoff(h => h.routeDraft);
  useEffect(() => {
    if (!draft) return;
    const p = useStore.getState().project;
    const places = sitePlaces(p, draft.mover);
    const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9åäö ]+/g, ' ').split(' ').filter(w => w.length > 1);
    const match = (label?: string): SiteStop | undefined => {
      const words = label ? norm(label) : [];
      let best: Place | undefined, bs = 0;
      for (const pl of places) {
        const lw = norm(pl.label);
        const sc = words.filter(w => lw.includes(w)).length + (words.length && pl.stop.label === label ? 5 : 0);
        if (sc > bs) { bs = sc; best = pl; }
      }
      return best?.stop;
    };
    const stops = [match(draft.fromLabel), match(draft.toLabel)].filter((x): x is SiteStop => !!x);
    setEdit({ isNew: true, flow: { id: uid('sf'), name: '', mover: draft.mover, color: moverMeta(draft.mover).color, tripsPerDay: 12, stops } });
    clearHandoff('routeDraft');
  }, [draft]);

  if (edit) return <RouteEditor key={edit.flow.id} initial={edit.flow} isNew={edit.isNew} onClose={() => setEdit(null)} />;

  const routes = routeSiteMemo(project);
  const start = () => setEdit({ isNew: true, flow: { id: uid('sf'), name: '', mover: 'truck', color: moverMeta('truck').color, tripsPerDay: 12, stops: [] } });

  return (
    <>
      <button type="button" className={s.newBtn} onClick={start}><Plus size={16} />New route</button>
      {project.site.flows.map(f => (
        <RouteCard key={f.id} flow={f} route={routes.find(r => r.flowId === f.id)} project={project} onEdit={() => setEdit({ flow: f, isNew: false })} />
      ))}
    </>
  );
}

function RouteCard({ flow, route, project, onEdit }: { flow: SiteFlow; route?: SiteRoute; project: Project; onEdit: () => void }) {
  const { Icon, label } = moverMeta(flow.mover);
  const status = route?.status ?? 'blocked';
  const [open, setOpen] = useState(false);
  return (
    <section className={s.card}>
      <span className={s.bar} style={{ background: flow.color }} />
      <div className={s.row}>
        <span className={s.moverIcon} style={{ color: flow.color }} title={label}><Icon size={16} aria-label={label} /></span>
        <button type="button" className={s.nameBtn} onClick={onEdit} title="Edit">{flow.name}</button>
        <StatusChip status={status} quiet />
        <LoadToggle label={loadClass(flow.tripsPerDay, TRIP_PRESETS)} open={open} onToggle={() => setOpen(!open)} />
      </div>
      {open && <>
        <div className={s.sub}>
          {flow.tripsPerDay} trips/day{route && !route.blocked ? ` · ${fmt(route.length)} m per trip` : ''}
        </div>
        <ol className={s.stopLine}>
          {flow.stops.map((st, i) => {
            const leg = i > 0 ? route?.legs[i - 1] : undefined;
            return <li key={i} className={leg?.blocked ? s.red : undefined}><span className={s.num}>{i + 1}</span>{stopLabel(project, st)}</li>;
          })}
        </ol>
      </>}
    </section>
  );
}

function RouteEditor({ initial, isNew, onClose }: { initial: SiteFlow; isNew: boolean; onClose: () => void }) {
  const project = useStore(st => st.project);
  const apply = useStore(st => st.apply);
  const set = useStore(st => st.set);
  const [draft, setDraft] = useState<SiteFlow>(initial);
  const [step, setStep] = useState(isNew ? 1 : 0); // 0 = all sections (editing an existing route)
  const [named, setNamed] = useState(!isNew);
  const [tinted, setTinted] = useState(!isNew);
  const patch = (p: Partial<SiteFlow>) => setDraft(d => ({ ...d, ...p }));

  const places = useMemo(() => sitePlaces(project, draft.mover), [project.site, project.buildings, project.hall, draft.mover]);
  const usable = useMemo(() => new Set(places.map(p => p.key)), [places]);
  const name = named ? draft.name : autoName(project, draft.stops);

  // Live status of the draft, routed on its own so the user sees it before saving.
  const routeKey = `${draft.mover}|${draft.stops.map(stopKey).join(';')}`;
  const live = useMemo(
    () => (draft.stops.length >= 2 ? routeSite({ ...project, site: { ...project.site, flows: [draft] } })[0] : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routeKey, project.site.elements, project.buildings, project.hall, project.activeBuildingId],
  );

  const setMover = (m: Mover) => {
    patch(tinted ? { mover: m } : { mover: m, color: moverMeta(m).color });
    if (step === 1) setStep(2);
  };
  const addStop = (pl: Place) => {
    const last = draft.stops[draft.stops.length - 1];
    if (last && stopKey(last) === pl.key) return;
    patch({ stops: [...draft.stops, pl.stop] });
  };
  const save = () => {
    const p = useStore.getState().project;
    const flow: SiteFlow = { ...draft, name: name.trim() || autoName(p, draft.stops) };
    const flows = isNew ? [...p.site.flows, flow] : p.site.flows.map(f => (f.id === flow.id ? flow : f));
    apply({ t: 'setSite', site: { ...p.site, flows } });
    set({ showFlow: true });
    onClose();
  };
  const remove = () => {
    const p = useStore.getState().project;
    apply({ t: 'setSite', site: { ...p.site, flows: p.site.flows.filter(f => f.id !== draft.id) } });
    onClose();
  };

  const show = (n: number) => step === 0 || step === n;
  const liveChip = draft.stops.length < 2
    ? <span className={s.hint}>Add 2 stops</span>
    : <StatusChip status={live?.status ?? 'blocked'} live />;

  return (
    <div className={s.editor}>
      <div className={s.editHead}>
        <button type="button" className={s.iconBtn} onClick={step > 1 ? () => setStep(step - 1) : onClose} aria-label="Back"><ArrowLeft size={16} /></button>
        <span className={s.editTitle}>{isNew ? 'New route' : 'Edit route'}</span>
        {step !== 1 && liveChip}
      </div>
      {isNew && <div className={s.dots} aria-label={`Step ${step} of 3`}>{[1, 2, 3].map(n => <i key={n} data-on={n <= step || undefined} />)}</div>}

      {show(1) && (
        <Field label={step === 1 ? 'Who moves?' : 'Mover'}>
          <div className={step === 1 ? s.tiles : s.tilesSmall} role="radiogroup" aria-label="Mover">
            {MOVERS.map(m => (
              <button key={m.id} type="button" role="radio" aria-checked={draft.mover === m.id} className={s.tile} onClick={() => setMover(m.id)}>
                <m.Icon size={step === 1 ? 26 : 16} aria-hidden />
                <span>{m.label}</span>
              </button>
            ))}
          </div>
        </Field>
      )}

      {show(2) && (
        <Field label="Stops">
          <StopList stops={draft.stops} project={project} usable={usable} onChange={stops => patch({ stops })} />
          <PlacePicker places={places} onPick={addStop} />
        </Field>
      )}

      {show(3) && (
        <>
          <Field label="Trips per day">
            <LoadPicker value={draft.tripsPerDay} onChange={n => patch({ tripsPerDay: n })} presets={TRIP_PRESETS} label="Trips per day" />
          </Field>
          <Field label="Name">
            <input className={s.input} value={name} onChange={e => { setNamed(true); patch({ name: e.target.value }); }} aria-label="Route name" />
          </Field>
          <Swatches value={draft.color} onChange={c => { setTinted(true); patch({ color: c }); }} />
        </>
      )}

      <div className={s.foot}>
        {!isNew && <button type="button" className={s.ghostBtn} onClick={remove} aria-label="Delete route" title="Delete"><Trash2 size={14} /></button>}
        <span className={s.grow} />
        {step === 2 && <button type="button" className={s.primary} disabled={draft.stops.length < 2} onClick={() => setStep(3)}>Next</button>}
        {(step === 0 || step === 3) && <>
          {step === 3 && <button type="button" className={s.secondary} onClick={onClose}>Cancel</button>}
          <button type="button" className={s.primary} disabled={draft.stops.length < 2} onClick={save}>{isNew ? 'Add' : 'Save'}</button>
        </>}
      </div>
    </div>
  );
}

function StopList({ stops, project, usable, onChange }: { stops: SiteStop[]; project: Project; usable: Set<string>; onChange: (s: SiteStop[]) => void }) {
  const { row, grip } = useReorder(stops, onChange);
  if (!stops.length) return null;
  return (
    <ol className={s.stopList}>
      {stops.map((st, i) => {
        const label = stopLabel(project, st);
        const ok = usable.has(stopKey(st));
        return (
          <li key={`${stopKey(st)}-${i}`} className={s.stopRow} {...row(i)}>
            {grip(i, label)}
            <span className={s.num}>{i + 1}</span>
            <span className={ok ? s.stopName : `${s.stopName} ${s.red}`} title={ok ? undefined : 'Not reachable for this mover'}>{label}</span>
            <button type="button" className={s.iconBtn} onClick={() => onChange(stops.filter((_, k) => k !== i))} aria-label={`Remove ${label}`}><X size={14} /></button>
          </li>
        );
      })}
    </ol>
  );
}

function PlacePicker({ places, onPick }: { places: Place[]; onPick: (p: Place) => void }) {
  const [q, setQ] = useState('');
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = places.filter(p => terms.every(t => p.label.toLowerCase().includes(t)));
  const groups = [...new Set(hits.map(h => h.group))];
  return (
    <div className={s.picker}>
      <label className={s.search}>
        <Search size={14} aria-hidden />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a place" aria-label="Find a place" />
      </label>
      <div className={s.placeList}>
        {hits.length === 0 && <div className={s.hint}>No matching places</div>}
        {groups.map(g => (
          <div key={g} role="group" aria-label={g}>
            <div className={s.groupHead}>{g}</div>
            {hits.filter(h => h.group === g).map(h => (
              <button key={h.key} type="button" className={s.place} onClick={() => onPick(h)}>
                <Plus size={12} aria-hidden />{h.group === 'Site' ? h.label : h.label.slice(g.length + 3)}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
