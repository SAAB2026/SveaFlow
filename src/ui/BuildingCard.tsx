import { useEffect, useMemo, useState } from 'react';
import { Copy, LogIn, RotateCw, Trash2 } from 'lucide-react';
import { useStore } from '../core/store';
import type { Building } from '../core/types';
import * as A from '../core/actions';
import { resolvedBuildings } from '../core/site';
import { routeSiteMemo, type SiteLevel } from '../analysis/siteRoute';
import { sizeClass, STATUS_COLOR } from '../analysis/status';
import { KIND_COLOR } from '../catalog/siteCatalog';
import { useStory } from './StoryPanel';
import { useInsights } from './Insights';
import s from './BuildingCard.module.css';
import CloseButton from './CloseButton';

const SWATCHES = ['#0b5fff', '#7c3aed', '#d97706', '#0891b2', '#db2777', '#16a34a'];
const ROUTE_WORD = { ok: 'Routes clear', tight: 'Routes tight', blocked: 'Route blocked' } as const;

export default function BuildingCard() {
  const view = useStore(st => st.view);
  const selection = useStore(st => st.selection);
  const project = useStore(st => st.project);
  const panelOpen = useStore(st => st.panel !== 'none');
  const story = useStory(st => st.open);
  const insights = useInsights(st => st.open);
  const covered = panelOpen || story || insights;
  const id = view === 'site' && !covered && selection.length === 1 && selection[0].startsWith('b:') ? selection[0].slice(2) : null;
  const b = useMemo(() => (id ? resolvedBuildings(project).find(x => x.id === id) : undefined), [project, id]);
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(b?.name ?? ''), [b?.name, id]);

  const level = useMemo(() => {
    if (!b) return null;
    const touching = project.site.flows.filter(f => f.stops.some(st => st.buildingId === b.id));
    if (!touching.length) return null;
    const ids = new Set(touching.map(f => f.id));
    const rs = routeSiteMemo(project).filter(r => ids.has(r.flowId));
    const lv: SiteLevel = rs.some(r => r.blocked) ? 'blocked' : rs.some(r => r.status === 'tight') ? 'tight' : 'ok';
    return lv;
  }, [project, b]);

  if (!b) return null;
  const set = useStore.getState;
  const patch = (p: Partial<Pick<Building, 'name' | 'color'>>) => set().apply({ t: 'updateBuilding', id: b.id, patch: p }, 'Edit building');
  const rename = () => {
    const v = draft.trim();
    if (!v) return setDraft(b.name);
    if (v !== b.name) patch({ name: v });
  };
  const kindColor = KIND_COLOR[b.kind] ?? b.color;
  const only = project.buildings.length <= 1;

  return (
    <div className={s.card} role="group" aria-label={`Building ${b.name}`}>
      <div className={s.head}>
        <span className={s.dot} style={{ background: b.color }} aria-hidden />
        <input className={s.name} value={draft} aria-label="Building name" onChange={e => setDraft(e.target.value)} onBlur={rename}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setDraft(b.name); (e.target as HTMLInputElement).blur(); } e.stopPropagation(); }} />
        <CloseButton onClick={() => set().select([])} />
      </div>
      <div className={s.chips}>
        <span className={s.tag} style={{ ['--c' as string]: kindColor }}>{b.kind}</span>
        <span className={s.size} title="Size class">{sizeClass({ w: b.doc.hall.width / 6, d: b.doc.hall.depth / 6 })}</span>
        {level && (
          <span className={s.route} title={ROUTE_WORD[level]} style={{ ['--c' as string]: STATUS_COLOR[level] }}>
            <i aria-hidden /><span>{ROUTE_WORD[level]}</span>
          </span>
        )}
      </div>
      <div className={s.swatches} role="group" aria-label="Colour">
        {SWATCHES.map(c => (
          <button key={c} type="button" className={s.sw} style={{ background: c }} aria-pressed={b.color.toLowerCase() === c} aria-label={`Colour ${c}`}
            onClick={() => b.color.toLowerCase() !== c && patch({ color: c })} />
        ))}
      </div>
      <div className={s.acts}>
        <button type="button" className={s.act} title="Enter" aria-label="Enter building" onClick={() => { A.enterBuilding(b.id); set().set({ view: 'orbit' }); }}><LogIn size={15} /></button>
        <button type="button" className={s.act} title="Rotate 90°" aria-label="Rotate 90 degrees" onClick={() => A.rotateBuilding(b.id, 90)}><RotateCw size={15} /></button>
        <button type="button" className={s.act} title="Duplicate" aria-label="Duplicate building" onClick={() => A.duplicateBuilding(b.id)}><Copy size={15} /></button>
        <button type="button" className={`${s.act} ${s.danger}`} title={only ? 'A site needs one building' : 'Delete'} aria-label="Delete building" disabled={only} onClick={() => A.removeBuilding(b.id)}><Trash2 size={15} /></button>
      </div>
    </div>
  );
}
