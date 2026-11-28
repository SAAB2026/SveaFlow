import type { Building, DocCore, Item, Site, SiteElement } from '../core/types';

export interface DocDiff {
  moved: { id: string; label: string; dist: number; drot: number }[];
  added: Item[];
  removed: Item[];
  resized: { id: string; label: string }[];
}

const EPS = 0.005;

/** Changes needed to go from document a to document b. */
export function diffDocs(a: DocCore, b: DocCore): DocDiff {
  const am = new Map(a.items.map(i => [i.id, i]));
  const bm = new Map(b.items.map(i => [i.id, i]));
  const moved: DocDiff['moved'] = [];
  const resized: DocDiff['resized'] = [];
  for (const [id, x] of am) {
    const y = bm.get(id);
    if (!y) continue;
    const dist = Math.hypot(y.position.x - x.position.x, y.position.y - x.position.y);
    let drot = ((((y.rotation - x.rotation) % 360) + 540) % 360) - 180;
    if (Math.abs(drot) < 1e-9) drot = 0;
    if (dist > EPS || Math.abs(drot) > 0.01) moved.push({ id, label: y.label, dist, drot });
    if (Math.abs(x.size.w - y.size.w) > EPS || Math.abs(x.size.d - y.size.d) > EPS || Math.abs(x.size.h - y.size.h) > EPS) {
      resized.push({ id, label: y.label });
    }
  }
  return {
    moved,
    resized,
    added: b.items.filter(i => !am.has(i.id)),
    removed: a.items.filter(i => !bm.has(i.id)),
  };
}

export interface SiteSide { site: Site; buildings: Building[] }

export interface SiteDiff {
  moved: { id: string; name: string; dist: number; drot: number }[];
  added: Building[];
  removed: Building[];
  /** Buildings on both sides whose hall or contents changed. */
  edited: { id: string; name: string; doc: DocDiff }[];
  elements: { added: SiteElement[]; removed: SiteElement[]; changed: SiteElement[] };
}

const wrapDeg = (d: number) => {
  const r = ((((d % 360) + 540) % 360) - 180);
  return Math.abs(r) < 1e-9 ? 0 : r;
};

const docChanged = (d: DocDiff) => d.moved.length + d.added.length + d.removed.length + d.resized.length > 0;

/** Changes needed to go from site a to site b: buildings by id, site elements by id. Pass resolved buildings. */
export function diffSites(a: SiteSide, b: SiteSide): SiteDiff {
  const am = new Map(a.buildings.map(x => [x.id, x]));
  const bm = new Map(b.buildings.map(x => [x.id, x]));
  const moved: SiteDiff['moved'] = [];
  const edited: SiteDiff['edited'] = [];
  for (const [id, x] of am) {
    const y = bm.get(id);
    if (!y) continue;
    const dist = Math.hypot(y.origin.x - x.origin.x, y.origin.y - x.origin.y);
    const drot = wrapDeg(y.rotation - x.rotation);
    if (dist > EPS || Math.abs(drot) > 0.01) moved.push({ id, name: y.name, dist, drot });
    const doc = diffDocs(x.doc, y.doc);
    const hallChanged = Math.abs(x.doc.hall.width - y.doc.hall.width) > EPS || Math.abs(x.doc.hall.depth - y.doc.hall.depth) > EPS;
    if (hallChanged || docChanged(doc)) edited.push({ id, name: y.name, doc });
  }
  const ae = new Map(a.site.elements.map(e => [e.id, e]));
  const be = new Map(b.site.elements.map(e => [e.id, e]));
  return {
    moved,
    edited,
    added: b.buildings.filter(x => !am.has(x.id)),
    removed: a.buildings.filter(x => !bm.has(x.id)),
    elements: {
      added: b.site.elements.filter(e => !ae.has(e.id)),
      removed: a.site.elements.filter(e => !be.has(e.id)),
      changed: b.site.elements.filter(e => ae.has(e.id) && JSON.stringify(ae.get(e.id)) !== JSON.stringify(e)),
    },
  };
}

/** True when two sites differ in any building or element. */
export function sitesDiffer(d: SiteDiff): boolean {
  return d.moved.length + d.added.length + d.removed.length + d.edited.length
    + d.elements.added.length + d.elements.removed.length + d.elements.changed.length > 0;
}
