import { asSiteProject } from '../core/site';
import { cleanLevels } from '../core/levels';
import { cleanObjects } from '../outdoor/objects';
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string';
import type { Project } from '../core/types';

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v.filter(isObj) : []);

function checkNumbers(v: unknown, path = ''): void {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`The file has an invalid number${path ? ` at ${path}` : ''}.`);
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => checkNumbers(x, `${path}[${i}]`));
  } else if (isObj(v)) {
    for (const k of Object.keys(v)) checkNumbers(v[k], path ? `${path}.${k}` : k);
  }
}

export function serialize(p: Project): string {
  return JSON.stringify(p, null, 2);
}

/** Validates untrusted JSON text into a Project. Throws a friendly Error. */
const MAX_PROJECT_CHARS = 20_000_000;

export function parseProject(text: string): Project {
  if (text.length > MAX_PROJECT_CHARS) throw new Error('This layout file is too large to open.');
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('This file is not valid JSON.'); }
  if (!isObj(raw) || raw.schema !== 'sveaflow/1') throw new Error('This is not a SveaFlow layout file.');
  if (!isObj(raw.hall)) throw new Error('The layout has no hall.');
  checkNumbers(raw);
  const h = raw.hall;
  if (!(h.width > 0) || !(h.depth > 0)) throw new Error('The hall size is missing or invalid.');
  const items = arr(raw.items);
  for (const it of items) {
    if (!isObj(it) || typeof it.id !== 'string' || !isObj(it.position) || !isObj(it.size)
      || typeof it.position.x !== 'number' || typeof it.position.y !== 'number'
      || typeof it.size.w !== 'number' || typeof it.size.d !== 'number' || typeof it.size.h !== 'number') {
      throw new Error('An item in the layout is incomplete.');
    }
  }
  const p = {
    ...raw,
    id: typeof raw.id === 'string' ? raw.id : `p_${Math.random().toString(36).slice(2, 9)}`,
    name: typeof raw.name === 'string' ? raw.name : 'Untitled layout',
    hall: cleanLevels({ ...h, height: typeof h.height === 'number' ? h.height : 6, walls: arr(h.walls), openings: arr(h.openings) }),
    items: items.map(it => ({
      rotation: 0, elevation: 0, props: {}, label: '', name: '', assetId: '',
      provenance: { source: 'user' }, ...it,
    })),
    zones: arr(raw.zones),
    flows: arr(raw.flows),
    library: arr(raw.library),
    comments: arr(raw.comments),
    proposals: arr(raw.proposals),
  } as unknown as Project;
  const u = raw.underlay;
  // Underlays are images only: an embedded image or a file served by the app itself.
  const safeUrl = isObj(u) && typeof u.url === 'string' && (u.url.startsWith('data:image/') || /^\/[\w\-./]+$/.test(u.url));
  if (!safeUrl) delete p.underlay;
  // Files from single-hall layouts open as a one-building site.
  const num = (v: unknown) => typeof v === 'number';
  const buildingOk = (b: any) => typeof b.id === 'string' && isObj(b.origin) && num(b.origin.x) && num(b.origin.y)
    && isObj(b.doc) && isObj(b.doc.hall) && b.doc.hall.width > 0 && b.doc.hall.depth > 0;
  const blds = arr(raw.buildings);
  const hasSite = isObj(raw.site) && num(raw.site.width) && num(raw.site.depth) && blds.length > 0 && blds.every(buildingOk)
    && blds.some(b => b.id === raw.activeBuildingId);
  if (!hasSite) { delete (p as Partial<Project>).site; delete (p as Partial<Project>).buildings; }
  else {
    const site = raw.site as Record<string, unknown>;
    p.buildings = blds.map(b => ({
      name: 'Building', kind: 'workshop', rotation: 0, color: '#0b5fff', ...b,
      doc: { ...b.doc, zones: arr(b.doc.zones), items: arr(b.doc.items), flows: arr(b.doc.flows), hall: cleanLevels({ ...b.doc.hall, walls: arr(b.doc.hall.walls), openings: arr(b.doc.hall.openings) }) },
    }));
    p.site = { ...(p.site as object), elements: arr(site.elements), flows: arr(site.flows) } as Project['site'];
    if ('objects' in site) p.site.objects = cleanObjects(site.objects);
  }
  return asSiteProject(p);
}

export function encodeShare(p: Project): string {
  let q = p;
  const u = p.underlay;
  if (u && typeof u.url === 'string' && u.url.startsWith('data:') && u.url.length > 200_000) {
    const { underlay: _drop, ...rest } = p;
    q = rest as Project;
  }
  return compressToEncodedURIComponent(JSON.stringify(q));
}

export function decodeShare(s: string): Project | null {
  try {
    if (s.length > MAX_PROJECT_CHARS) return null;
    const t = decompressFromEncodedURIComponent(s);
    return t ? parseProject(t) : null;
  } catch { return null; }
}

export function openProjectFile(): Promise<Project> {
  return new Promise((resolve, reject) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,.sveaflow';
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return reject(new Error('No file chosen.'));
      if (f.size > MAX_PROJECT_CHARS) return reject(new Error('This layout file is too large to open.'));
      try { resolve(parseProject(await f.text())); } catch (e) { reject(e); }
    };
    inp.oncancel = () => reject(new Error('No file chosen.'));
    inp.click();
  });
}
