import type { Item, Project } from '../core/types';
import { resolvedBuildings } from '../core/site';

export function provenanceText(i: Item): string {
  const p = i.provenance;
  const src = p.source === 'drawing' ? 'Drawing' : p.source === 'cad' ? 'CAD' : p.source === 'catalog' ? 'Catalog' : p.source === 'user' ? 'User' : 'Estimate';
  return p.file ? `${src}: ${p.file}` : src;
}

const q = (s: string) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const m3 = (n: number) => n.toFixed(3);

export function scheduleRows(project: Project) {
  return project.items.map(i => ({
    label: i.label, name: i.name, w: i.size.w, d: i.size.d, h: i.size.h,
    x: i.position.x, y: i.position.y, rotation: i.rotation, source: provenanceText(i),
  }));
}

export function scheduleCsv(project: Project): string {
  const head = ['Label', 'Name', 'Width (m)', 'Depth (m)', 'Height (m)', 'X (m)', 'Y (m)', 'Rotation (deg)', 'Provenance'];
  const rows = scheduleRows(project).map(r =>
    [q(r.label), q(r.name), m3(r.w), m3(r.d), m3(r.h), m3(r.x), m3(r.y), String(Math.round(r.rotation * 10) / 10), q(r.source)].join(','));
  return [head.join(','), ...rows].join('\n') + '\n';
}

/** Equipment rows across every building of the site, with a building column. */
export function siteScheduleRows(project: Project) {
  return resolvedBuildings(project).flatMap(b => b.doc.items.map(i => ({
    building: b.name, label: i.label, name: i.name, w: i.size.w, d: i.size.d, h: i.size.h,
    x: i.position.x, y: i.position.y, rotation: i.rotation, source: provenanceText(i),
  })));
}
