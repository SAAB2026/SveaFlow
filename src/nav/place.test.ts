import { describe, expect, it } from 'vitest';
import { sampleSite } from '../data/sampleSite';
import { indexPlaces, placeKey, rank, score, type Place } from './place';

const P = (kind: Place['kind'], label: string, extra: Partial<Place> = {}): Place => ({ kind, id: label, label, path: '', icon: kind, ...extra });

describe('indexPlaces', () => {
  const project = sampleSite();
  const places = indexPlaces(project);

  it('lists the site, the world, every building and the commands', () => {
    expect(places.some(p => p.kind === 'site')).toBe(true);
    expect(places.some(p => p.kind === 'world')).toBe(true);
    for (const b of project.buildings) expect(places.some(p => p.kind === 'building' && p.id === b.id)).toBe(true);
    for (const label of ['Plan view', '3D', 'Walk', 'Day simulation', 'Lenses', 'Present', 'New building', 'Presets', 'Import drawing']) {
      expect(places.some(p => p.kind === 'command' && p.label === label)).toBe(true);
    }
  });

  it('includes items of buildings that are not active, with their building in the path', () => {
    const other = project.buildings.find(b => b.id !== project.activeBuildingId && b.doc.items.length);
    if (!other) return;
    const it0 = other.doc.items[0];
    const p = places.find(x => x.kind === 'item' && x.id === it0.id);
    expect(p?.buildingId).toBe(other.id);
    expect(p?.path.startsWith(other.name)).toBe(true);
  });

  it('only indexes rooms of room-like kinds', () => {
    const rooms = places.filter(p => p.kind === 'room');
    const zones = project.buildings.flatMap(b => (b.id === project.activeBuildingId ? project.zones : b.doc.zones));
    for (const r of rooms) expect(['room', 'work', 'loading', 'storage']).toContain(zones.find(z => z.id === r.id)?.kind);
  });

  it('gives every place a unique key', () => {
    const keys = places.map(placeKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('rank', () => {
  const places: Place[] = [
    P('item', 'M30 Press brake', { tag: 'M30', path: 'Workshop' }),
    P('item', 'M3 CNC mill', { tag: 'M3', path: 'Workshop › Machining' }),
    P('room', 'Weld cell', { path: 'Workshop' }),
    P('building', 'Warehouse', { path: 'Site' }),
    P('building', 'Workshop', { path: 'Site' }),
    P('command', 'Walk', { keywords: 'first person' }),
    P('room', 'Welding stores', { path: 'Assembly' }),
  ];

  it('puts an exact tag first', () => {
    expect(rank('M3', places)[0].label).toBe('M3 CNC mill');
    expect(rank('m3', places)[0].label).toBe('M3 CNC mill');
  });

  it('prefers prefix over substring', () => {
    const r = rank('wel', places).map(p => p.label);
    expect(r.slice(0, 2)).toEqual(['Weld cell', 'Welding stores']);
  });

  it('matches initials', () => {
    expect(rank('wc', places)[0].label).toBe('Weld cell');
  });

  it('matches substrings and paths', () => {
    expect(rank('mill', places)[0].label).toBe('M3 CNC mill');
    expect(rank('machining', places).map(p => p.label)).toContain('M3 CNC mill');
  });

  it('requires every word of a multi-word query', () => {
    const r = rank('workshop weld', places).map(p => p.label);
    expect(r[0]).toBe('Weld cell');
    expect(r).not.toContain('Welding stores');
  });

  it('finds commands by hidden keywords and fuzzy letters', () => {
    expect(rank('first', places)[0].label).toBe('Walk');
    expect(rank('wrhs', places)[0].label).toBe('Warehouse');
  });

  it('returns nothing for no match and everything for an empty query', () => {
    expect(rank('zzzz', places)).toEqual([]);
    expect(rank('  ', places)).toHaveLength(places.length);
    expect(score('', places[0])).toBe(0);
  });
});
