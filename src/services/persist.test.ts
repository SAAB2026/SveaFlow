import { describe, it, expect } from 'vitest';
import { serialize, parseProject, encodeShare, decodeShare } from './persist';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { sampleSite } from '../data/sampleSite';
import { buildingFromTemplate } from '../data/templates';

describe('persist', () => {
  it('round-trips through JSON', () => {
    const p = sampleWorkshop();
    const q = parseProject(serialize(p));
    expect(q.id).toBe(p.id);
    expect(q.items.map(i => [i.id, i.position, i.rotation, i.size]))
      .toEqual(p.items.map(i => [i.id, i.position, i.rotation, i.size]));
    expect(q.hall.width).toBe(p.hall.width);
  });
  it('round-trips through share links', () => {
    const p = sampleWorkshop();
    const q = decodeShare(encodeShare(p))!;
    expect(q.items).toEqual(p.items);
    expect(q.zones.length).toBe(p.zones.length);
  });
  it('rejects bad input', () => {
    expect(() => parseProject('nope')).toThrow();
    expect(() => parseProject('{"schema":"x"}')).toThrow();
    expect(decodeShare('garbage')).toBeNull();
  });
  it('drops malformed entries instead of crashing later', () => {
    const base = { schema: 'sveaflow/1', hall: { width: 30, depth: 20 }, items: [] };
    const q = parseProject(JSON.stringify({ ...base, zones: [null, 5], flows: [null], site: {}, buildings: [{}], activeBuildingId: 'x' }));
    expect(q.zones).toEqual([]);
    expect(q.buildings).toHaveLength(1);
    expect(q.buildings[0].id).toBe('b_main');
  });
});

describe('persist: multi-deck buildings', () => {
  const withGarage = () => {
    const p = sampleSite();
    const g = { ...buildingFromTemplate('parking', { x: 160, y: 20 }, { levels: 5 }), id: 'b_garage' };
    return { ...p, buildings: [...p.buildings, g] };
  };

  it('keeps deck fields through files and share links, active hall and stored buildings alike', () => {
    const p = withGarage();
    const live = { ...p, hall: { ...p.hall, levels: 3, levelHeight: 4 } };
    for (const q of [parseProject(serialize(live)), decodeShare(encodeShare(live))!]) {
      expect(q.hall).toMatchObject({ levels: 3, levelHeight: 4 });
      expect(q.buildings.find(b => b.id === 'b_garage')!.doc.hall).toMatchObject({ levels: 5, levelHeight: 3, height: 15 });
      expect(q.buildings.find(b => b.id === 'b_garage')!.kind).toBe('parking');
    }
  });

  it('opens older files without deck fields unchanged', () => {
    const p = sampleSite();
    const q = parseProject(serialize(p));
    expect(q.hall).toEqual(p.hall);
    expect('levels' in q.hall).toBe(false);
    expect(q.buildings.map(b => b.doc.hall)).toEqual(p.buildings.map(b => b.doc.hall));
  });

  it('drops deck fields that make no sense', () => {
    const base = { schema: 'sveaflow/1', hall: { width: 30, depth: 20, levels: 500, levelHeight: 3 }, items: [] };
    expect('levels' in parseProject(JSON.stringify(base)).hall).toBe(false);
    expect('levelHeight' in parseProject(JSON.stringify(base)).hall).toBe(false);
    const odd = parseProject(JSON.stringify({ ...base, hall: { width: 30, depth: 20, levels: '4', levelHeight: 3 } }));
    expect(odd.hall.levels).toBeUndefined();
    const ok = parseProject(JSON.stringify({ ...base, hall: { width: 30, depth: 20, levels: 4, levelHeight: 0.2 } }));
    expect(ok.hall.levels).toBe(4);
    expect(ok.hall.levelHeight).toBeUndefined();
  });
});
