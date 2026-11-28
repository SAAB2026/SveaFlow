import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, MousePointerClick, Plus, Trash2, X } from 'lucide-react';
import { uid, useStore } from '../../core/store';
import type { Flow, FlowStep, Item } from '../../core/types';
import { routeFlows, routeFlowsMemo, type RouteResult } from '../../analysis/route';
import type { Status } from '../../analysis/status';
import { Field, LoadPicker, LoadToggle, StatusChip, Stepper, Swatches, useReorder } from './controls';
import { BATCH_PRESETS, SWATCHES, loadClass } from './meta';
import s from '../FlowPanel.module.css';

const lengthClass = (perDay: number) => (perDay < 300 ? 'Short' : perDay < 800 ? 'Medium' : 'Long');
const fmt = (m: number) => (m >= 100 ? m.toFixed(0) : m.toFixed(1));
const statusOf = (r?: RouteResult): Status => (!r ? 'ok' : r.blockedCount > 0 ? 'blocked' : lengthClass(r.perDay) === 'Long' ? 'tight' : 'ok');

function autoName(items: Map<string, Item>, steps: FlowStep[]): string {
  const a = items.get(steps[0]?.itemId ?? ''), b = items.get(steps[steps.length - 1]?.itemId ?? '');
  if (!a || !b || steps.length < 2) return 'New process';
  return a.name === b.name ? `${a.label} → ${b.label}` : `${a.name} → ${b.name}`;
}

export default function Processes() {
  const project = useStore(st => st.project);
  const [edit, setEdit] = useState<{ flow: Flow; isNew: boolean } | null>(null);

  if (edit) return <ProcessEditor key={edit.flow.id} initial={edit.flow} isNew={edit.isNew} onClose={() => setEdit(null)} />;

  const routes = routeFlowsMemo(project);
  const items = new Map(project.items.map(i => [i.id, i]));
  const start = () => {
    const used = new Set(project.flows.map(f => f.color.toLowerCase()));
    const color = SWATCHES.find(c => !used.has(c)) ?? SWATCHES[0];
    setEdit({ isNew: true, flow: { id: uid('f'), name: '', color, batchesPerDay: 6, steps: [] } });
  };

  return (
    <>
      <button type="button" className={s.newBtn} onClick={start}><Plus size={16} />New process</button>
      {project.flows.map(f => (
        <ProcessCard key={f.id} flow={f} route={routes.find(r => r.flowId === f.id)} items={items} onEdit={() => setEdit({ flow: f, isNew: false })} />
      ))}
    </>
  );
}

function ProcessCard({ flow, route, items, onEdit }: { flow: Flow; route?: RouteResult; items: Map<string, Item>; onEdit: () => void }) {
  const status = statusOf(route);
  const [open, setOpen] = useState(false);
  let legIdx = -1;
  return (
    <section className={s.card}>
      <span className={s.bar} style={{ background: flow.color }} />
      <div className={s.row}>
        <button type="button" className={s.nameBtn} onClick={onEdit} title="Edit">{flow.name}</button>
        <StatusChip status={status} quiet />
        <LoadToggle label={loadClass(flow.batchesPerDay, BATCH_PRESETS)} open={open} onToggle={() => setOpen(!open)} />
      </div>
      {open && <>
        <div className={s.sub}>{flow.batchesPerDay} batches/day · {fmt(route?.perDay ?? 0)} m/day</div>
        <ol className={s.steps}>
          {flow.steps.map((st, i) => {
            const it = items.get(st.itemId);
            if (it) legIdx++;
            const leg = it && legIdx > 0 ? route?.legs[legIdx - 1] : undefined;
            return (
              <li key={i} className={s.step}>
                <span className={s.lab}>{it?.label ?? '?'}</span>
                <span>{st.op} · {st.minutes} min</span>
                <span className={leg?.blocked ? s.red : s.leg}>{leg ? (leg.blocked ? 'blocked' : `${fmt(leg.length)} m`) : ''}</span>
              </li>
            );
          })}
        </ol>
      </>}
    </section>
  );
}

function ProcessEditor({ initial, isNew, onClose }: { initial: Flow; isNew: boolean; onClose: () => void }) {
  const project = useStore(st => st.project);
  const apply = useStore(st => st.apply);
  const set = useStore(st => st.set);
  const [draft, setDraft] = useState<Flow>(initial);
  const [recording, setRecording] = useState(isNew);
  const [named, setNamed] = useState(!isNew);
  const patch = (p: Partial<Flow>) => setDraft(d => ({ ...d, ...p }));
  const items = useMemo(() => new Map(project.items.map(i => [i.id, i])), [project.items]);
  const name = named ? draft.name : autoName(items, draft.steps);

  // While picking, every newly selected station in the hall becomes the next step.
  useEffect(() => {
    if (!recording) return;
    let prev = useStore.getState().selection;
    return useStore.subscribe(st => {
      const sel = st.selection;
      if (sel === prev) return;
      const before = prev;
      prev = sel;
      const fresh = sel.length === 1 ? sel : sel.filter(id => !before.includes(id));
      if (!fresh.length || (sel.length === 1 && before.length === 1 && before[0] === sel[0])) return;
      const it = st.project.items.find(i => i.id === fresh[0]);
      if (!it) return;
      setDraft(d => ({ ...d, steps: [...d.steps, { itemId: it.id, op: it.name, minutes: 5 }] }));
    });
  }, [recording]);

  const stepsKey = draft.steps.map(x => x.itemId).join(';');
  const live = useMemo(
    () => (draft.steps.length >= 2 ? routeFlows({ ...project, flows: [draft] })[0] : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stepsKey, draft.batchesPerDay, project.hall, project.items],
  );

  const setStep = (i: number, p: Partial<FlowStep>) => patch({ steps: draft.steps.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  const save = () => {
    const p = useStore.getState().project;
    const flow: Flow = { ...draft, name: name.trim() || 'Process' };
    const flows = isNew ? [...p.flows, flow] : p.flows.map(f => (f.id === flow.id ? flow : f));
    apply({ t: 'setFlows', flows });
    set({ showFlow: true });
    onClose();
  };
  const remove = () => {
    apply({ t: 'setFlows', flows: useStore.getState().project.flows.filter(f => f.id !== draft.id) });
    onClose();
  };
  const status = statusOf(live);
  const { row, grip } = useReorder(draft.steps, steps => patch({ steps }));

  return (
    <div className={s.editor}>
      <div className={s.editHead}>
        <button type="button" className={s.iconBtn} onClick={onClose} aria-label="Back"><ArrowLeft size={16} /></button>
        <span className={s.editTitle}>{isNew ? 'New process' : 'Edit process'}</span>
        {draft.steps.length >= 2 && <StatusChip status={status} live />}
      </div>

      <button type="button" className={recording ? s.recOn : s.rec} aria-pressed={recording} onClick={() => setRecording(r => !r)}>
        <MousePointerClick size={16} aria-hidden />
        <span>{recording ? 'Click stations in order' : 'Pick stations'}</span>
        {recording && <i className={s.pulse} aria-hidden />}
      </button>

      <Field label="Steps">
        <ol className={s.stopList}>
          {draft.steps.map((st, i) => {
            const it = items.get(st.itemId);
            return (
              <li key={`${st.itemId}-${i}`} className={s.stepRow} {...row(i)}>
                {grip(i, st.op)}
                <span className={s.stepChip}><span className={s.num}>{i + 1}</span>{it?.label ?? '?'}</span>
                <input className={s.opInput} value={st.op} onChange={e => setStep(i, { op: e.target.value })} aria-label={`Step ${i + 1} operation`} />
                <button type="button" className={s.iconBtn} onClick={() => patch({ steps: draft.steps.filter((_, k) => k !== i) })} aria-label={`Remove step ${i + 1}`}><X size={14} /></button>
                <span className={s.stepMin}><Stepper value={st.minutes} onChange={n => setStep(i, { minutes: n })} unit="min" label={`step ${i + 1} minutes`} max={10000} /></span>
              </li>
            );
          })}
        </ol>
      </Field>

      <Field label="Batches per day">
        <LoadPicker value={draft.batchesPerDay} onChange={n => patch({ batchesPerDay: n })} presets={BATCH_PRESETS} label="Batches per day" />
      </Field>
      <Field label="Name">
        <input className={s.input} value={name} onChange={e => { setNamed(true); patch({ name: e.target.value }); }} aria-label="Process name" />
      </Field>
      <Swatches value={draft.color} onChange={c => patch({ color: c })} />

      <div className={s.foot}>
        {!isNew && <button type="button" className={s.ghostBtn} onClick={remove} aria-label="Delete process" title="Delete"><Trash2 size={14} /></button>}
        <span className={s.grow} />
        <button type="button" className={s.primary} disabled={draft.steps.length < 1} onClick={save}>{isNew ? 'Done' : 'Save'}</button>
      </div>
    </div>
  );
}

