import type { Project, ZoneKind } from '../core/types';
import { resolvedBuildings } from '../core/site';
import { pointInPoly } from '../core/geometry';

// Everything the jump palette can reach, as one flat list: buildings, rooms, machines, versions and commands.

export type PlaceKind = 'building' | 'room' | 'item' | 'version' | 'command' | 'world' | 'site';

export interface Place {
  kind: PlaceKind;
  id: string;
  buildingId?: string;
  label: string;
  /** Where it lives, e.g. "Workshop › Weld cell". */
  path: string;
  /** Icon key, mapped to an icon by the palette. */
  icon: string;
  /** Short code matched exactly, e.g. "M3". */
  tag?: string;
  /** Keyboard shortcut shown on command rows. */
  hint?: string;
  /** Extra words that match but are not shown. */
  keywords?: string;
}

export type CommandId = 'plan' | 'orbit' | 'walk' | 'sim' | 'lenses' | 'present' | 'newBuilding' | 'presets' | 'importDrawing';

export interface CommandDef { id: CommandId; label: string; icon: string; hint?: string; keywords?: string }

export const COMMAND_DEFS: CommandDef[] = [
  { id: 'plan', label: 'Plan view', icon: 'plan', hint: '1', keywords: '2d top drawing' },
  { id: 'orbit', label: '3D', icon: 'orbit', hint: '2', keywords: 'orbit three hall' },
  { id: 'walk', label: 'Walk', icon: 'walk', hint: '3', keywords: 'first person operator' },
  { id: 'sim', label: 'Day simulation', icon: 'sim', keywords: 'simulate run shift play time' },
  { id: 'lenses', label: 'Lenses', icon: 'lens', keywords: 'look style heat' },
  { id: 'present', label: 'Present', icon: 'present', keywords: 'tour show slideshow' },
  { id: 'newBuilding', label: 'New building', icon: 'add', keywords: 'add template hall' },
  { id: 'presets', label: 'Presets', icon: 'presets', keywords: 'examples gallery start' },
  { id: 'importDrawing', label: 'Import drawing', icon: 'import', keywords: 'pdf image underlay plan' },
];

export const ROOM_KINDS: ZoneKind[] = ['room', 'work', 'loading', 'storage'];
export const SEP = ' › ';

export const KIND_LABEL: Record<PlaceKind, string> = {
  building: 'Building', room: 'Room', item: 'Item', version: 'Version', command: 'Command', world: 'World', site: 'Site',
};

/** Stable identity of a place across re-indexing. */
export const placeKey = (p: Pick<Place, 'kind' | 'id' | 'buildingId'>) => `${p.kind}:${p.buildingId ?? ''}:${p.id}`;

export function indexPlaces(project: Project): Place[] {
  const out: Place[] = [
    { kind: 'site', id: 'site', label: 'Site', path: project.site.location?.name ?? project.name, icon: 'site', keywords: 'compound overview yard' },
    { kind: 'world', id: 'world', label: 'World', path: 'Map', icon: 'world', keywords: 'earth globe map location' },
  ];
  for (const b of resolvedBuildings(project)) {
    out.push({ kind: 'building', id: b.id, buildingId: b.id, label: b.name, path: '', icon: `building:${b.kind}`, keywords: b.kind });
    const rooms = b.doc.zones.filter(z => ROOM_KINDS.includes(z.kind) && z.polygon.length >= 3);
    for (const z of rooms) {
      out.push({ kind: 'room', id: z.id, buildingId: b.id, label: z.name, path: b.name, icon: 'room', keywords: z.kind });
    }
    for (const it of b.doc.items) {
      const name = it.name || it.label;
      if (!name) continue;
      const room = rooms.find(z => pointInPoly(it.position, z.polygon));
      const label = it.label && it.label !== name ? `${it.label} ${name}` : name;
      out.push({
        kind: 'item', id: it.id, buildingId: b.id, label, tag: it.label || undefined,
        path: room ? `${b.name}${SEP}${room.name}` : b.name, icon: 'item',
      });
    }
  }
  for (const pr of project.proposals) {
    out.push({ kind: 'version', id: pr.id, label: pr.name, path: 'Versions', icon: 'version', keywords: pr.note });
  }
  for (const c of COMMAND_DEFS) {
    out.push({ kind: 'command', id: c.id, label: c.label, path: '', icon: c.icon, hint: c.hint, keywords: c.keywords });
  }
  return out;
}

// ---- Ranking ----

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const words = (s: string) => s.split(/[\s›·\-_/,.()]+/).filter(Boolean);

/** Letters of q appear in order in s; tighter runs score higher. 0 when they do not. */
function subsequence(q: string, s: string): number {
  let i = 0, gaps = 0, last = -1;
  for (let k = 0; k < s.length && i < q.length; k++) {
    if (s[k] === q[i]) { if (last >= 0) gaps += k - last - 1; last = k; i++; }
  }
  return i === q.length ? Math.max(1, 60 - gaps * 4) : 0;
}

/** Score one query token against a place. 0 means no match. */
function scoreToken(q: string, p: Place): number {
  const label = norm(p.label);
  const tag = p.tag ? norm(p.tag) : '';
  if (tag && tag === q) return 1000;
  if (label === q) return 950;
  if (tag && tag.startsWith(q)) return 760 - (tag.length - q.length);
  if (label.startsWith(q)) return 720 - Math.min(40, label.length - q.length);
  const ws = words(label);
  if (ws.some(w => w.startsWith(q))) return 620 - Math.min(40, label.length - q.length);
  const at = label.indexOf(q);
  if (at >= 0) return 520 - Math.min(60, at);
  if (q.length >= 2 && ws.map(w => w[0]).join('').startsWith(q)) return 450;
  const path = norm(p.path);
  if (path && words(path).some(w => w.startsWith(q))) return 300;
  if (path.includes(q)) return 260;
  if (p.keywords && words(norm(p.keywords)).some(w => w.startsWith(q))) return 240;
  if (q.length >= 3) { const f = subsequence(q, label); if (f) return 100 + f; }
  return 0;
}

const KIND_BONUS: Record<PlaceKind, number> = { site: 14, world: 12, building: 12, room: 8, command: 6, item: 4, version: 2 };

/** Score a whole query against a place; every word of the query must match somewhere. */
export function score(query: string, p: Place): number {
  const q = norm(query);
  if (!q) return 0;
  let best = scoreToken(q, p);
  const tokens = words(q);
  if (tokens.length > 1) {
    let sum = 0;
    for (const t of tokens) {
      const s = scoreToken(t, p);
      if (!s) { sum = 0; break; }
      sum += s;
    }
    best = Math.max(best, sum / tokens.length);
  }
  return best ? best + KIND_BONUS[p.kind] : 0;
}

/** Places matching the query, best first. */
export function rank(query: string, places: Place[], limit = 40): Place[] {
  if (!norm(query)) return places.slice(0, limit);
  return places
    .map(p => ({ p, s: score(query, p) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.p.label.length - b.p.label.length || a.p.label.localeCompare(b.p.label))
    .slice(0, limit)
    .map(x => x.p);
}
