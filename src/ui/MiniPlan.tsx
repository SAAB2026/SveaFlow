import { useMemo } from 'react';
import type { Building, DocCore, Site, SiteElement, Vec2 } from '../core/types';
import { footprint } from '../core/geometry';
import { buildingFootprint } from '../core/site';

/** Ids to emphasise: a Set uses the accent colour, a Map gives each id its own colour. */
type Highlight = Set<string> | Map<string, string>;

interface Props {
  doc?: Pick<DocCore, 'hall' | 'items'>;
  /** Whole compound: building footprints, roads, runways and paved areas. Takes precedence over doc. */
  site?: { site: Site; buildings: Building[] };
  highlight?: Highlight;
  height?: number;
  title?: string;
}

const pts = (vs: Vec2[]) => vs.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
const hlColor = (h: Highlight | undefined, id: string) => (!h ? null : h instanceof Map ? h.get(id) ?? null : h.has(id) ? 'var(--accent)' : null);

const LINE: Partial<Record<SiteElement['kind'], string>> = {
  road: '#94a3b8', taxiway: '#94a3b8', runway: '#64748b', walkway: '#cbd5e1',
};
const AREA: Partial<Record<SiteElement['kind'], string>> = {
  yard: 'rgba(100,116,139,.22)', apron: 'rgba(100,116,139,.26)', parking: 'rgba(100,116,139,.18)', lawn: 'rgba(34,197,94,.18)',
};

function SitePlan({ site, buildings, highlight, height, title }: Required<Pick<Props, 'site'>>['site'] & Pick<Props, 'highlight' | 'title'> & { height: number }) {
  const shapes = useMemo(() => {
    const areas = site.elements.filter(e => AREA[e.kind] && e.polygon?.length).map(e => ({ id: e.id, fill: AREA[e.kind]!, p: pts(e.polygon!) }));
    const lines = site.elements.filter(e => LINE[e.kind] && e.path && e.path.length > 1)
      .map(e => ({ id: e.id, stroke: LINE[e.kind]!, w: e.width ?? 4, p: pts(e.path!) }));
    const blds = buildings.map(b => ({ id: b.id, color: b.color, p: pts(buildingFootprint(b)) }));
    return { areas, lines, blds };
  }, [site.elements, buildings]);
  const sw = Math.max(site.width, site.depth) * 0.004;
  const pad = sw * 2;
  return (
    <svg viewBox={`${-pad} ${-pad} ${site.width + pad * 2} ${site.depth + pad * 2}`} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height, display: 'block' }} role="img" aria-label={title ?? 'Site preview'}>
      <rect x={0} y={0} width={site.width} height={site.depth} fill="rgba(148,163,184,.10)" stroke="rgba(100,116,139,.5)" strokeWidth={sw} />
      {shapes.areas.map(a => <polygon key={a.id} points={a.p} fill={a.fill} />)}
      {shapes.lines.map(l => <polyline key={l.id} points={l.p} fill="none" stroke={l.stroke} strokeWidth={l.w} strokeLinejoin="round" />)}
      {shapes.blds.map(b => {
        const hl = hlColor(highlight, b.id);
        return <polygon key={b.id} points={b.p} fill={hl ?? b.color} fillOpacity={hl ? 0.95 : highlight ? 0.45 : 0.85} stroke={hl ?? 'rgba(15,23,42,.4)'} strokeWidth={hl ? sw * 2.5 : sw} />;
      })}
    </svg>
  );
}

/** Top-down thumbnail of a hall and its equipment footprints, or of a whole compound. */
export default function MiniPlan({ doc, site, highlight, height = 84, title }: Props) {
  const items = doc?.items;
  const polys = useMemo(
    () => (items ?? []).map(i => ({ id: i.id, color: i.color ?? '#94a3b8', pts: pts(footprint(i)) })),
    [items],
  );
  if (site) return <SitePlan site={site.site} buildings={site.buildings} highlight={highlight} height={height} title={title} />;
  if (!doc) return null;
  const { hall } = doc;
  const sw = Math.max(hall.width, hall.depth) * 0.006;
  return (
    <svg viewBox={`-0.3 -0.3 ${hall.width + 0.6} ${hall.depth + 0.6}`} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height, display: 'block' }} role="img" aria-label={title ?? 'Layout preview'}>
      <rect x={0} y={0} width={hall.width} height={hall.depth} fill="rgba(148,163,184,.12)" stroke="#64748b" strokeWidth={sw * 2} />
      {polys.map(p => {
        const hl = hlColor(highlight, p.id);
        return <polygon key={p.id} points={p.pts} fill={hl ?? p.color} fillOpacity={hl ? 0.95 : highlight ? 0.55 : 0.85} stroke={hl ?? 'rgba(15,23,42,.35)'} strokeWidth={sw} />;
      })}
    </svg>
  );
}
