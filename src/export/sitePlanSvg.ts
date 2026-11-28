import type { Project, Vec2, SiteElement, Mover } from '../core/types';
import { resolvedBuildings, buildingFootprint, toSite } from '../core/site';
import { routeSiteMemo } from '../analysis/siteRoute';
import { OSM_CREDIT, OPEN_METEO_CREDIT } from '../env/climate';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f = (n: number) => (Math.round(n * 1000) / 1000).toString();
const SCALES = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000];
const MOVER_LABEL: Record<Mover, string> = { truck: 'Truck', forklift: 'Forklift', agv: 'AGV', tugger: 'Tugger', person: 'People', aircraft: 'Aircraft' };

export interface SitePlanOpts { date?: string }

/** Compound drawing on an A3 landscape sheet (units = mm) at a true scale chosen so the whole site fits. */
export function sitePlanSvg(project: Project, opts: SitePlanOpts = {}): string {
  const { site } = project;
  const SW = 420, SH = 297;
  const ox = 30, oy = 30, aw = 262, ah = 240;
  const need = Math.max((site.width * 1000) / aw, (site.depth * 1000) / ah);
  const N = SCALES.find(s => s >= need) ?? Math.ceil(need);
  const S = 1000 / N; // sheet mm per metre
  const dx = ox + (aw - site.width * S) / 2, dy = oy + (ah - site.depth * S) / 2;
  const X = (x: number) => f(dx + x * S), Y = (y: number) => f(dy + y * S);
  const pts = (poly: Vec2[]) => poly.map(p => `${X(p.x)},${Y(p.y)}`).join(' ');
  const o: string[] = [];
  o.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SW} ${SH}" width="${SW}mm" height="${SH}mm" font-family="Inter, Arial, sans-serif">`);
  o.push(`<rect width="${SW}" height="${SH}" fill="#fff"/><rect x="8" y="8" width="${SW - 16}" height="${SH - 16}" fill="none" stroke="#0f172a" stroke-width="0.5"/>`);
  o.push(`<clipPath id="sc"><rect x="${f(dx)}" y="${f(dy)}" width="${f(site.width * S)}" height="${f(site.depth * S)}"/></clipPath>`);
  o.push(`<rect x="${f(dx)}" y="${f(dy)}" width="${f(site.width * S)}" height="${f(site.depth * S)}" fill="#f8fafc" stroke="#0f172a" stroke-width="0.5" stroke-dasharray="4 1.5 1 1.5"/>`);
  o.push('<g clip-path="url(#sc)">');

  const lineEl = (e: SiteElement, fill: string, wDef: number) => {
    if (!e.path || e.path.length < 2) return;
    const w = Math.max((e.width ?? wDef) * S, 0.3);
    o.push(`<polyline points="${pts(e.path)}" fill="none" stroke="${fill}" stroke-width="${f(w)}" stroke-linejoin="round"/>`);
  };
  const areaEl = (e: SiteElement, fill: string, stroke: string) => {
    if (e.polygon && e.polygon.length > 2) o.push(`<polygon points="${pts(e.polygon)}" fill="${fill}" stroke="${stroke}" stroke-width="0.25"/>`);
  };
  for (const e of site.elements) {
    if (e.kind === 'lawn') areaEl(e, '#dcfce7', '#86efac');
    else if (e.kind === 'yard' || e.kind === 'apron') areaEl(e, '#e2e8f0', '#94a3b8');
    else if (e.kind === 'parking') areaEl(e, '#cbd5e1', '#64748b');
  }
  for (const e of site.elements) {
    if (e.kind === 'road') lineEl(e, '#94a3b8', 6);
    else if (e.kind === 'walkway') lineEl(e, '#cbd5e1', 2);
    else if (e.kind === 'runway') lineEl(e, '#64748b', 45);
    else if (e.kind === 'taxiway') lineEl(e, '#94a3b8', 23);
  }
  for (const e of site.elements) {
    if (e.kind === 'fence' && e.path && e.path.length > 1) o.push(`<polyline points="${pts(e.path)}" fill="none" stroke="#0f172a" stroke-width="0.25" stroke-dasharray="1 0.8"/>`);
    else if (e.kind === 'tree' && e.position) o.push(`<circle cx="${X(e.position.x)}" cy="${Y(e.position.y)}" r="${f(Math.max(1.5 * S, 0.5))}" fill="#86efac" stroke="#16a34a" stroke-width="0.15"/>`);
    else if ((e.kind === 'container' || e.kind === 'dock' || e.kind === 'gate') && e.position) {
      const sz = e.size ?? { w: e.kind === 'container' ? 12 : 4, d: e.kind === 'container' ? 2.5 : 2, h: 0 };
      o.push(`<rect x="${f(-sz.w * S / 2)}" y="${f(-sz.d * S / 2)}" width="${f(sz.w * S)}" height="${f(sz.d * S)}" transform="translate(${X(e.position.x)} ${Y(e.position.y)}) rotate(${-(e.rotation ?? 0)})" fill="${e.kind === 'gate' ? '#fff' : '#e2e8f0'}" stroke="#0f172a" stroke-width="0.25"/>`);
    }
  }
  // runway / taxiway outlines and centre markings
  for (const e of site.elements) {
    if ((e.kind === 'runway' || e.kind === 'taxiway') && e.path && e.path.length > 1) {
      const w = (e.width ?? (e.kind === 'runway' ? 45 : 23)) * S;
      o.push(`<polyline points="${pts(e.path)}" fill="none" stroke="#fff" stroke-width="${f(Math.max(w * 0.02, 0.15))}" stroke-dasharray="${f(w * 0.3)} ${f(w * 0.3)}"/>`);
    }
  }
  const blds = resolvedBuildings(project);
  for (const b of blds) {
    const fp = buildingFootprint(b);
    o.push(`<polygon points="${pts(fp)}" fill="#fff" stroke="#0f172a" stroke-width="0.6"/>`);
    // colour band along the local top edge (local y = 0)
    const w = Math.max(Math.min(1.2, b.doc.hall.depth * S * 0.08), 0.6);
    const a = toSite(b, { x: 0, y: 0 }), c = toSite(b, { x: b.doc.hall.width, y: 0 });
    o.push(`<line x1="${X(a.x)}" y1="${Y(a.y)}" x2="${X(c.x)}" y2="${Y(c.y)}" stroke="${esc(b.color)}" stroke-width="${f(w * 2)}"/>`);
    for (const op of b.doc.hall.openings) {
      const p = toSite(b, op.a), q = toSite(b, op.b);
      o.push(`<line x1="${X(p.x)}" y1="${Y(p.y)}" x2="${X(q.x)}" y2="${Y(q.y)}" stroke="${op.kind === 'emergency' ? '#16a34a' : '#0b5fff'}" stroke-width="0.7"/>`);
    }
  }
  const routes = routeSiteMemo(project);
  for (const r of routes) {
    for (const leg of r.legs) {
      if (leg.path.length < 2) continue;
      o.push(`<polyline points="${pts(leg.path)}" fill="none" stroke="${esc(r.color)}" stroke-width="0.7" stroke-opacity="0.9" stroke-linejoin="round"${leg.blocked ? ' stroke-dasharray="1.5 1"' : ''}/>`);
    }
  }
  o.push('</g>');
  for (const b of blds) {
    const fp = buildingFootprint(b);
    const c = { x: fp.reduce((s, p) => s + p.x, 0) / fp.length, y: fp.reduce((s, p) => s + p.y, 0) / fp.length };
    o.push(`<text x="${X(c.x)}" y="${Y(c.y)}" font-size="3" font-weight="700" fill="#0f172a" text-anchor="middle" stroke="#fff" stroke-width="0.6" paint-order="stroke">${esc(b.name)}</text>`);
  }
  for (const e of site.elements) {
    const pp = e.polygon ?? e.path;
    if (e.name && pp?.length && (e.kind === 'parking' || e.kind === 'road' || e.kind === 'runway' || e.kind === 'taxiway')) {
      const m = { x: pp.reduce((s, p) => s + p.x, 0) / pp.length, y: pp.reduce((s, p) => s + p.y, 0) / pp.length };
      o.push(`<text x="${X(m.x)}" y="${Y(m.y)}" font-size="2.2" fill="#475569" text-anchor="middle" font-style="italic">${esc(e.name)}</text>`);
    }
  }

  // right-hand column: legend, north arrow, scale bar, title block
  const lx = 306;
  let ly = 30;
  o.push(`<text x="${lx}" y="${ly}" font-size="3.6" font-weight="700" fill="#0f172a">Site flows</text>`);
  ly += 6;
  for (const r of routes) {
    if (ly > 150) break;
    o.push(`<line x1="${lx}" y1="${ly - 1}" x2="${lx + 8}" y2="${ly - 1}" stroke="${esc(r.color)}" stroke-width="1"/><text x="${lx + 11}" y="${ly}" font-size="2.8" fill="#334155">${esc(r.name)} (${MOVER_LABEL[r.mover]})</text>`);
    ly += 5;
  }
  if (!routes.length) o.push(`<text x="${lx}" y="${ly}" font-size="2.8" fill="#64748b">No site flows</text>`);

  const north = site.location?.northDeg ?? 0;
  o.push(`<g transform="translate(${lx + 20} 175) rotate(${f(-north)})" data-north="${f(north)}"><polygon points="0,-11 3.5,3 0,0.8 -3.5,3" fill="#0f172a"/><text x="0" y="-13" font-size="4" text-anchor="middle" font-weight="700" fill="#0f172a">N</text></g>`);

  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(site.width / 3, 1))));
  const bm = [5, 2, 1].map(k => k * pow).find(v => v <= site.width / 2) ?? pow;
  const sy = 190;
  o.push(`<rect x="${lx}" y="${sy}" width="${f(bm * S / 2)}" height="1.6" fill="#0f172a"/><rect x="${f(lx + bm * S / 2)}" y="${sy}" width="${f(bm * S / 2)}" height="1.6" fill="#fff" stroke="#0f172a" stroke-width="0.2"/>`);
  o.push(`<text x="${lx}" y="${sy - 1.5}" font-size="2.6" fill="#0f172a">0</text><text x="${f(lx + bm * S)}" y="${sy - 1.5}" font-size="2.6" text-anchor="middle" fill="#0f172a">${bm} m</text>`);

  const tx = 300, ty = 208;
  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  const loc = site.location;
  o.push(`<rect x="${tx}" y="${ty}" width="104" height="${SH - 12 - ty}" fill="none" stroke="#0f172a" stroke-width="0.4"/>`);
  o.push(`<text x="${tx + 4}" y="${ty + 10}" font-size="6" font-weight="700" fill="#0f172a">${esc(project.name)}</text>`);
  const lines = ['Site plan'];
  if (loc) lines.push(`${loc.name} (${loc.lat.toFixed(4)}, ${loc.lon.toFixed(4)})`);
  lines.push(`Date ${date}`, `Scale 1:${N} on A3`, `${blds.length} building${blds.length === 1 ? '' : 's'}, site ${site.width.toFixed(0)} x ${site.depth.toFixed(0)} m`);
  lines.forEach((t, i) => o.push(`<text x="${tx + 4}" y="${ty + 17 + i * 5}" font-size="3" fill="#334155">${esc(t)}</text>`));
  const credits: string[] = [];
  if (loc) credits.push(OSM_CREDIT);
  if (loc?.climate) credits.push(OPEN_METEO_CREDIT);
  if (credits.length) o.push(`<text x="${tx + 4}" y="${SH - 14}" font-size="2.2" fill="#64748b">${esc(credits.join(' | '))}</text>`);
  o.push('</svg>');
  return o.join('\n');
}
