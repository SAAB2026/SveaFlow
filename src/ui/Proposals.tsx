import { useEffect, useMemo, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Save, Trash2, ArrowUp, ArrowDown, Minus, LandPlot, Factory, Play } from 'lucide-react';
import { useStore, uid, applyOp } from '../core/store';
import type { Op } from '../core/store';
import type { BuildingDoc, DocCore, Id, Project, Proposal } from '../core/types';
import { enterBuilding, resolvedBuildings } from '../core/site';
import { diffDocs, diffSites, sitesDiffer, type DocDiff, type SiteDiff } from '../analysis/diff';
import { layoutMetrics } from '../analysis/metrics';
import { routeFlowsMemo } from '../analysis/route';
import { routeSiteMemo, siteStatus, type SiteLevel } from '../analysis/siteRoute';
import MiniPlan from './MiniPlan';
import { useHandoff, clearHandoff } from './handoff';
import s from './Proposals.module.css';
import CloseButton, { useEscClose } from './CloseButton';

/** A saved version. Building versions remember which building they belong to. */
type Version = Proposal & { buildingId?: Id };
type SiteSnap = NonNullable<Proposal['siteSnapshot']>;

// ---------------------------------------------------------------- categories

interface Cat { flow: number; routes: SiteLevel; conflicts: number; free: number }

function hallCat(p: Project) {
  const m = layoutMetrics(p);
  let flow = 0;
  try { flow = routeFlowsMemo(p).reduce((a, r) => a + (r.perDay || 0), 0); } catch { /* routing unavailable */ }
  return { flow, conflicts: m.conflicts, free: m.freeArea };
}
const routesOf = (p: Project): SiteLevel => { try { return siteStatus(p).routes; } catch { return 'ok'; } };

/** One building: its hall plus the site routes around it. */
const buildingCat = (p: Project): Cat => ({ ...hallCat(p), routes: routesOf(p) });

/** Whole site: every hall summed plus site traffic. */
function siteCat(p: Project): Cat {
  let flow = 0, conflicts = 0, free = 0;
  for (const b of resolvedBuildings(p)) {
    const h = hallCat({ ...p, ...b.doc, activeBuildingId: b.id });
    flow += h.flow; conflicts += h.conflicts; free += h.free;
  }
  try { flow += routeSiteMemo(p).reduce((a, r) => a + (r.perDay || 0), 0); } catch { /* routing unavailable */ }
  return { flow, conflicts, free, routes: routesOf(p) };
}

/** The project as it would be with a site version restored. */
function siteProject(p: Project, snap: SiteSnap, doc: DocCore): Project {
  const active = snap.buildings.find(b => b.id === snap.activeBuildingId)?.doc ?? doc;
  return { ...p, site: snap.site, buildings: snap.buildings, activeBuildingId: snap.activeBuildingId, ...active };
}

/** The project with a given building active (the version's building, when it still exists). */
const withBuilding = (p: Project, id: Id | undefined) => (id && id !== p.activeBuildingId && p.buildings.some(b => b.id === id) ? enterBuilding(p, id) : p);

type Tone = 'better' | 'worse' | 'same';
interface CellData { label: string; word: string; tone: Tone; Icon: LucideIcon }
const RANK: Record<SiteLevel, number> = { ok: 0, tight: 1, blocked: 2 };
const LEVEL: Record<SiteLevel, string> = { ok: 'OK', tight: 'Tight', blocked: 'Blocked' };

function cells(cur: Cat, v: Cat): CellData[] {
  const num = (label: string, d: number, tol: number, lowerBetter: boolean, down: string, up: string): CellData => {
    if (Math.abs(d) <= tol) return { label, word: 'Same', tone: 'same', Icon: Minus };
    const better = (d < 0) === lowerBetter;
    return { label, word: d < 0 ? down : up, tone: better ? 'better' : 'worse', Icon: d < 0 ? ArrowDown : ArrowUp };
  };
  const dr = RANK[v.routes] - RANK[cur.routes];
  return [
    num('Flow', v.flow - cur.flow, Math.max(1, cur.flow * 0.01), true, 'Shorter', 'Longer'),
    { label: 'Routes', word: LEVEL[v.routes], tone: dr < 0 ? 'better' : dr > 0 ? 'worse' : 'same', Icon: dr < 0 ? ArrowUp : dr > 0 ? ArrowDown : Minus },
    num('Conflicts', v.conflicts - cur.conflicts, 0, true, 'Fewer', 'More'),
    num('Space', v.free - cur.free, 0.5, false, 'Less', 'More'),
  ];
}

// ---------------------------------------------------------------- restore ops

/** Collects ops while tracking the project they lead to, so later ops can refer to the state before them. */
function opsFrom(p0: Project) {
  let p = p0;
  const ops: Op[] = [];
  return { ops, cur: () => p, push: (op: Op) => { ops.push(op); p = applyOp(p, op); } };
}

/** Replace the active building's content with doc. */
function pushDoc(b: ReturnType<typeof opsFrom>, doc: DocCore | BuildingDoc, underlay: boolean) {
  b.push({ t: 'setHall', hall: doc.hall });
  b.push({ t: 'setZones', zones: doc.zones });
  b.push({ t: 'setFlows', flows: doc.flows });
  b.push({ t: 'removeItems', ids: b.cur().items.map(i => i.id) });
  b.push({ t: 'addItems', items: doc.items });
  if (underlay) b.push({ t: 'setUnderlay', underlay: (doc as BuildingDoc).underlay });
}

function buildingRestoreOps(p: Project, pr: Version): Op[] {
  const b = opsFrom(p);
  const id = pr.buildingId;
  if (id && id !== p.activeBuildingId && p.buildings.some(x => x.id === id)) b.push({ t: 'enterBuilding', id });
  pushDoc(b, structuredClone(pr.snapshot), false);
  return b.ops;
}

/** Site, every building and the active building, composed from building ops so it stays one undo step. */
function siteRestoreOps(p: Project, snap0: SiteSnap): Op[] {
  const snap = structuredClone(snap0);
  const b = opsFrom(p);
  const had = new Set(p.buildings.map(x => x.id));
  const want = new Set(snap.buildings.map(x => x.id));
  for (const x of snap.buildings) if (!had.has(x.id)) b.push({ t: 'addBuilding', building: x });
  for (const x of [...b.cur().buildings]) if (!want.has(x.id)) b.push({ t: 'removeBuilding', id: x.id });
  for (const x of snap.buildings) {
    if (!had.has(x.id)) continue;
    b.push({ t: 'enterBuilding', id: x.id });
    pushDoc(b, x.doc, true);
    b.push({ t: 'updateBuilding', id: x.id, patch: { name: x.name, kind: x.kind, origin: x.origin, rotation: x.rotation, color: x.color } });
  }
  b.push({ t: 'enterBuilding', id: snap.activeBuildingId });
  b.push({ t: 'setSite', site: snap.site });
  return b.ops;
}

// ---------------------------------------------------------------- view helpers

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(t).toLocaleDateString('en');
};

const KIND: Record<string, string> = { road: 'Road', walkway: 'Walkway', parking: 'Parking', gate: 'Gate', dock: 'Dock', fence: 'Fence', tree: 'Tree', lawn: 'Lawn', yard: 'Yard', container: 'Container', runway: 'Runway', taxiway: 'Taxiway', apron: 'Apron', compass: 'Compass', pen: 'Pen' };

function Cells({ list }: { list: CellData[] }) {
  if (list.length > 0 && list.every(c => c.word === list[0].word)) return null;
  return (
    <div className={s.cats}>
      {list.map(c => (
        <div key={c.label} className={s.cat} title={`${c.label} vs now`}>
          <span className={s.catLabel}>{c.label}</span>
          <span className={`${s.catVal} ${s[c.tone]}`}><c.Icon size={11} aria-hidden />{c.word}</span>
        </div>
      ))}
    </div>
  );
}

function DocChanges({ d }: { d: DocDiff }) {
  const none = !d.moved.length && !d.added.length && !d.removed.length && !d.resized.length;
  return (
    <ul className={s.changes}>
      {d.moved.map(x => <li key={`m${x.id}`}><span className={s.tag}>Moved</span>{x.label}</li>)}
      {d.added.map(i => <li key={`a${i.id}`}><span className={s.tag}>Added</span>{i.label} {i.name}</li>)}
      {d.removed.map(i => <li key={`r${i.id}`}><span className={s.tag}>Removed</span>{i.label} {i.name}</li>)}
      {d.resized.map(x => <li key={`z${x.id}`}><span className={s.tag}>Resized</span>{x.label}</li>)}
      {none && <li>No changes</li>}
    </ul>
  );
}

function SiteChanges({ d }: { d: SiteDiff }) {
  const el = (e: { name?: string; kind: string }) => e.name ?? KIND[e.kind] ?? e.kind;
  return (
    <ul className={s.changes}>
      {d.moved.map(x => <li key={`m${x.id}`}><span className={s.tag}>Moved</span>{x.name}</li>)}
      {d.added.map(x => <li key={`a${x.id}`}><span className={s.tag}>Added</span>{x.name}</li>)}
      {d.removed.map(x => <li key={`r${x.id}`}><span className={s.tag}>Removed</span>{x.name}</li>)}
      {d.edited.map(x => <li key={`e${x.id}`}><span className={s.tag}>Changed</span>{x.name}</li>)}
      {d.elements.added.map(e => <li key={`ea${e.id}`}><span className={s.tag}>Added</span>{el(e)}</li>)}
      {d.elements.removed.map(e => <li key={`er${e.id}`}><span className={s.tag}>Removed</span>{el(e)}</li>)}
      {d.elements.changed.map(e => <li key={`ec${e.id}`}><span className={s.tag}>Changed</span>{el(e)}</li>)}
      {!sitesDiffer(d) && <li>No changes</li>}
    </ul>
  );
}

const MORPH_MS = 600;
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

// ---------------------------------------------------------------- drawer

export default function Proposals() {
  const panel = useStore(st => st.panel);
  const project = useStore(st => st.project);
  const view = useStore(st => st.view);
  const apply = useStore(st => st.apply);
  const preview = useStore(st => st.preview);
  const set = useStore(st => st.set);
  const select = useStore(st => st.select);
  const [cmp, setCmp] = useState<string | null>(null);
  const [morphing, setMorphing] = useState(false);
  const morphRef = useRef<{ raf: number; finish: () => void } | null>(null);

  // Categories follow the model once it settles, so drags and the morph stay smooth.
  const [calm, setCalm] = useState(project);
  useEffect(() => { const t = setTimeout(() => setCalm(project), 250); return () => clearTimeout(t); }, [project]);

  const open = panel === 'proposals';
  const siteScale = view === 'site' || view === 'world';
  const list = useMemo(() => [...project.proposals as Version[]].sort((a, b) => b.createdAt - a.createdAt), [project.proposals]);
  const name = `Version ${project.proposals.length + 1}`;
  const activeName = project.buildings.find(b => b.id === project.activeBuildingId)?.name ?? 'Building';
  const scaleOf = (pr: Version) => (pr.siteSnapshot ? 'Site' : project.buildings.find(b => b.id === pr.buildingId)?.name ?? 'Building');

  const siteCache = useRef(new WeakMap<Proposal, Cat>());
  const cats = useMemo(() => {
    if (!open) return null;
    const cur = new Map<string, Cat>();
    const curOf = (key: string) => {
      let c = cur.get(key);
      if (!c) { c = key === '@site' ? siteCat(calm) : buildingCat(withBuilding(calm, key)); cur.set(key, c); }
      return c;
    };
    const out = new Map<string, { cur: Cat; v: Cat }>();
    for (const pr of list) {
      try {
        if (pr.siteSnapshot) {
          let v = siteCache.current.get(pr);
          if (!v) { v = siteCat(siteProject(calm, pr.siteSnapshot, pr.snapshot)); siteCache.current.set(pr, v); }
          out.set(pr.id, { cur: curOf('@site'), v });
        } else {
          const base = withBuilding(calm, pr.buildingId);
          out.set(pr.id, { cur: curOf(base.activeBuildingId), v: buildingCat({ ...base, ...pr.snapshot }) });
        }
      } catch { /* a version from an older file without enough data to compare */ }
    }
    return out;
  }, [open, list, calm]);

  const wantLatest = useHandoff(h => h.compareLatest);
  useEffect(() => {
    if (!wantLatest || !open) return;
    if (list[0]) setCmp(list[0].id);
    clearHandoff('compareLatest');
  }, [wantLatest, open, list]);

  const clearCompare = () => { setCmp(null); set({ ghost: null }); };
  useEscClose(open, () => set({ panel: 'none' }));
  useEffect(() => { if (!open && cmp) clearCompare(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (cmp && !project.proposals.some(p => p.id === cmp)) clearCompare(); }, [project.proposals, cmp]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { const m = morphRef.current; if (m) { cancelAnimationFrame(m.raf); m.finish(); } }, []);

  const compare = useMemo(() => {
    const pr = cmp ? (project.proposals as Version[]).find(p => p.id === cmp) : null;
    if (!pr) return null;
    if (pr.siteSnapshot) {
      const cur = { site: project.site, buildings: resolvedBuildings(project) };
      return { kind: 'site' as const, pr, snap: pr.siteSnapshot, cur, d: diffSites(cur, pr.siteSnapshot) };
    }
    const bid = pr.buildingId && project.buildings.some(b => b.id === pr.buildingId) ? pr.buildingId : project.activeBuildingId;
    const curDoc = bid === project.activeBuildingId ? project : resolvedBuildings(project).find(b => b.id === bid)!.doc;
    return { kind: 'building' as const, pr, curDoc, here: bid === project.activeBuildingId, d: diffDocs(curDoc, pr.snapshot) };
  }, [cmp, project]);

  // Building versions of the building on screen show their changed items as a ghost in the hall.
  useEffect(() => {
    if (!compare || compare.kind !== 'building' || !compare.here) { if (compare) set({ ghost: null }); return; }
    const { pr, d } = compare;
    const ids = new Set([...d.moved.map(m => m.id), ...d.resized.map(r => r.id), ...d.added.map(i => i.id)]);
    const items = pr.snapshot.items.filter(i => ids.has(i.id));
    set({ ghost: items.length ? { items, label: pr.name } : null });
  }, [compare]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const save = () => {
    const snapshot = structuredClone({ hall: project.hall, zones: project.zones, items: project.items, flows: project.flows });
    const base = { id: uid('prop'), name, createdAt: Date.now(), author: 'user' as const, snapshot };
    const pr: Version = siteScale
      ? { ...base, siteSnapshot: structuredClone({ site: project.site, buildings: resolvedBuildings(project), activeBuildingId: project.activeBuildingId }) }
      : { ...base, buildingId: project.activeBuildingId };
    apply({ t: 'setProposals', proposals: [...project.proposals, pr] }, 'Save version');
  };

  const restore = (pr: Version) => {
    const ops = pr.siteSnapshot ? siteRestoreOps(project, pr.siteSnapshot) : buildingRestoreOps(project, pr);
    apply(ops, `Restore ${pr.name}`);
    if (pr.siteSnapshot) select([]);
    clearCompare();
  };

  /** Glide shared buildings from where they stand to the version's layout, then restore it as one undo step. */
  const morph = (pr: Version, d: SiteDiff) => {
    const snap = pr.siteSnapshot;
    if (!snap || morphRef.current) return;
    const start = new Map(project.buildings.map(b => [b.id, b.origin]));
    const glide = d.moved.map(m => ({ id: m.id, a: start.get(m.id)!, b: snap.buildings.find(x => x.id === m.id)!.origin })).filter(g => g.a && g.b);
    const finish = () => {
      morphRef.current = null;
      const st = useStore.getState();
      st.apply(siteRestoreOps(st.project, snap), `Morph to ${pr.name}`);
      st.select([]);
      setMorphing(false);
      clearCompare();
    };
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || !glide.length) return finish();
    setMorphing(true);
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / MORPH_MS), e = ease(k);
      preview(glide.map(g => ({ t: 'updateBuilding' as const, id: g.id, patch: { origin: { x: g.a.x + (g.b.x - g.a.x) * e, y: g.a.y + (g.b.y - g.a.y) * e } } })));
      if (k < 1 && morphRef.current) morphRef.current.raf = requestAnimationFrame(step);
      else if (morphRef.current) finish();
    };
    morphRef.current = { raf: requestAnimationFrame(step), finish };
  };

  const remove = (pr: Version) => {
    if (cmp === pr.id) clearCompare();
    apply({ t: 'setProposals', proposals: project.proposals.filter(p => p.id !== pr.id) }, 'Delete version');
  };

  return (
    <aside className={s.drawer} aria-label="Versions">
      <div className={s.head}>
        <span>Versions</span>
        <CloseButton onClick={() => set({ panel: 'none' })} />
      </div>
      <button className={s.save} onClick={save} disabled={morphing}>
        <Save size={15} aria-hidden /> Save version
      </button>
      <div className={s.list}>
        {list.map(pr => {
          const c = cats?.get(pr.id);
          const active = cmp === pr.id;
          const cd = active ? compare : null;
          const isSite = !!pr.siteSnapshot;
          const ScaleIcon = isSite ? LandPlot : Factory;
          return (
            <div key={pr.id} className={`${s.card} ${active ? s.active : ''}`}>
              <div className={s.thumb}>
                {pr.siteSnapshot
                  ? <MiniPlan site={pr.siteSnapshot} title={pr.name} height={130} />
                  : <MiniPlan doc={pr.snapshot} title={pr.name} height={130} />}
                <span className={s.scale}><ScaleIcon size={11} aria-hidden />{scaleOf(pr)}</span>
              </div>
              <div className={s.cardHead}><span className={s.name}>{pr.name}</span><span className={s.time}>{ago(pr.createdAt)}</span></div>
              {c && <Cells list={cells(c.cur, c.v)} />}
              <div className={s.actions}>
                <button className={s.txt} onClick={() => (active ? clearCompare() : setCmp(pr.id))} aria-pressed={active} disabled={morphing}>{active ? 'Hide' : 'Compare'}</button>
                <button className={s.txt} onClick={() => restore(pr)} disabled={morphing}>Restore</button>
                <span className={s.spacer} />
                <button className={`${s.txt} ${s.danger}`} onClick={() => remove(pr)} aria-label={`Delete ${pr.name}`} disabled={morphing}><Trash2 size={13} /></button>
              </div>
              {cd?.kind === 'site' && (
                <div className={s.diff}>
                  <div className={s.split}>
                    <div>
                      <MiniPlan site={cd.cur} highlight={new Map([...cd.d.moved.map(x => [x.id, 'var(--accent)'] as const), ...cd.d.removed.map(x => [x.id, 'var(--warn)'] as const)])} height={72} title="Now" />
                      <div className={s.splitCap}>Now</div>
                    </div>
                    <div>
                      <MiniPlan site={cd.snap} highlight={new Map([...cd.d.edited.map(x => [x.id, 'var(--amber)'] as const), ...cd.d.moved.map(x => [x.id, 'var(--accent)'] as const), ...cd.d.added.map(x => [x.id, 'var(--ok)'] as const)])} height={72} title={pr.name} />
                      <div className={s.splitCap}>{pr.name}</div>
                    </div>
                  </div>
                  {cd.d.moved.length > 0 && (
                    <button className={s.morph} onClick={() => morph(pr, cd.d)} disabled={morphing}><Play size={13} aria-hidden /> Morph</button>
                  )}
                  <SiteChanges d={cd.d} />
                </div>
              )}
              {cd?.kind === 'building' && (
                <div className={s.diff}>
                  <div className={s.split}>
                    <div>
                      <MiniPlan doc={cd.curDoc} highlight={new Set([...cd.d.moved.map(x => x.id), ...cd.d.resized.map(x => x.id), ...cd.d.removed.map(i => i.id)])} height={64} title="Now" />
                      <div className={s.splitCap}>Now</div>
                    </div>
                    <div>
                      <MiniPlan doc={pr.snapshot} highlight={new Set([...cd.d.moved.map(x => x.id), ...cd.d.resized.map(x => x.id), ...cd.d.added.map(i => i.id)])} height={64} title={pr.name} />
                      <div className={s.splitCap}>{pr.name}</div>
                    </div>
                  </div>
                  <DocChanges d={cd.d} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
