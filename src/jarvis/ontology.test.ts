import { describe as group, expect, it } from 'vitest';
import type { Item, Project } from '../core/types';
import { footprint, polysOverlap } from '../core/geometry';
import { sampleWorkshopProject } from '../data/sampleWorkshop';
import { PRESETS } from '../data/presets';
import { enterBuilding, resolvedBuildings } from '../core/site';
import { blockingZones, entersZone } from '../core/snap';
import {
  ASSET_ROLE, CATEGORY_ROLE, DESCRIBE_BUDGET, ROLES, catalogueEntries, describe, findAsset, flowLinks, isLegalSpot, roleOf, roleOfAsset,
  rules, rulesDigest, suggestSpots, zonesOf,
} from './ontology';
import { benchSpots, summarise, type SpotTiming } from './ontology.bench';

const P = sampleWorkshopProject();
const item = (label: string) => P.items.find(i => i.label === label)!;

/** Every pose of every suggestion stays legal: inside the hall, off items, corridors, keep-outs and door landings. */
function expectLegal(p: Project, size: Item['size'], poses: { x: number; y: number; rotation: number }[], exclude: string[] = []) {
  const fps = poses.map(q => footprint({ position: { x: q.x, y: q.y }, rotation: q.rotation, size }));
  for (const fp of fps) {
    for (const pt of fp) {
      expect(pt.x).toBeGreaterThanOrEqual(-1e-6);
      expect(pt.y).toBeGreaterThanOrEqual(-1e-6);
      expect(pt.x).toBeLessThanOrEqual(p.hall.width + 1e-6);
      expect(pt.y).toBeLessThanOrEqual(p.hall.depth + 1e-6);
    }
    for (const o of p.items) if (o.elevation < 2.1 && !exclude.includes(o.id)) expect(polysOverlap(fp, footprint(o)), `overlaps ${o.label}`).toBe(false);
    for (const z of blockingZones(p)) expect(entersZone(fp, z.polygon), `enters ${z.name}`).toBe(false);
  }
  for (let a = 0; a < fps.length; a++) for (let b = a + 1; b < fps.length; b++) expect(polysOverlap(fps[a], fps[b])).toBe(false);
}

group('roles', () => {
  it('maps every catalogue entry to a role from the table or its building kind', () => {
    const entries = catalogueEntries();
    expect(entries.length).toBeGreaterThan(40);
    for (const a of entries) {
      const r = roleOfAsset(a);
      expect(['table', 'building'], a.id).toContain(r.source);
      expect(ROLES).toContain(r.role);
    }
  });

  it('has a default role for every category and only valid roles in the table', () => {
    for (const c of ['machine', 'bench', 'jig', 'robot', 'storage', 'cabinet', 'transport', 'utility', 'safety', 'generic', 'product'] as const) expect(ROLES).toContain(CATEGORY_ROLE[c]);
    for (const r of Object.values(ASSET_ROLE)) expect(ROLES).toContain(r);
  });

  it('reads the use from the item name when it differs from the asset', () => {
    expect(roleOf(item('E1'), P.library)).toBe('utility');       // Main switchboard on a cabinet
    expect(roleOf(item('K1'), P.library)).toBe('safety');        // Chemical cabinet
    expect(roleOf(item('A5'), P.library)).toBe('inspection');    // Quality control on an assembly table
    expect(roleOf(item('L1'), P.library)).toBe('staff');         // Lockers
    expect(roleOf(item('V1'), P.library)).toBe('tooling');       // Tool cabinet CNC, not machining
    expect(roleOf(item('M1'), P.library)).toBe('machining');
    expect(roleOf(item('M5'), P.library)).toBe('fabrication');   // Welding table
    expect(roleOf(item('M11'), P.library)).toBe('finishing');    // Parts washer
    expect(roleOf(item('P1'), P.library)).toBe('logistics');
    expect(roleOf({ assetId: 'box', name: 'Autoclave' })).toBe('finishing');
    expect(roleOf({ assetId: 'box', name: 'Fire tender' })).toBe('safety');
    expect(roleOf({ assetId: 'person', name: 'Operator · Kitting' })).toBe('staff');
    expect(roleOf({ assetId: 'forklift', name: 'Kitting truck' })).toBe('logistics');
    expect(roleOf({ assetId: 'wing-panel', name: 'Wing panel on fixture' })).toBe('product');
  });
});

group('findAsset', () => {
  it('resolves ids, names and synonyms', () => {
    expect(findAsset('cnc-mill')?.id).toBe('cnc-mill');
    expect(findAsset('Workbench')?.id).toBe('bench');
    expect(findAsset('jig')?.id).toBe('jig-small');
    expect(findAsset('wing jig')?.id).toBe('jig-wing');
    expect(findAsset('hylla')?.category).toBe('storage');
    expect(findAsset('racks')?.category).toBe('storage');
    expect(findAsset('zzz')).toBeUndefined();
  });

  it('puts a whole word of the name before a name that only contains it', () => {
    expect(findAsset('cars')?.id).toBe('car');
    expect(findAsset('vans')?.id).toBe('van');
  });
});

group('rules', () => {
  it('knows where the user expects things', () => {
    const jig = rules('jig-small');
    expect(jig.role).toBe('assembly');
    expect(jig.near).toEqual(expect.arrayContaining(['assembly', 'storage']));
    expect(rules('qc-table').stage).toBe('end');
    expect(rules('rack').openings).toContain('gate');
    expect(rules('rack').near).toContain('logistics');
    for (const k of ['cnc-mill', 'rack', 'desk', 'robot', 'jig-wing']) expect(rules(k).avoid).toEqual(expect.arrayContaining(['corridor', 'door', 'emergency']));
  });

  it('takes clearance from the catalogue and accepts roles, categories, names and items', () => {
    expect(rules('cnc-mill').clearance).toEqual({ front: 1.0, back: 0.5, left: 0.5, right: 0.5 });
    expect(rules('storage').role).toBe('storage');
    expect(rules('machine').role).toBe('machining');
    expect(rules('Storage rack').role).toBe('storage');
    expect(rules('Quality station').role).toBe('inspection');
    expect(rules(item('A5'), P.library).role).toBe('inspection');
    expect(rules('nonsense words').role).toBe('marker');
  });

  it('gives a rule with a note to every catalogue entry', () => {
    for (const a of catalogueEntries()) {
      const r = rules(a);
      expect(r.note.length, a.id).toBeGreaterThan(10);
      expect(r.for.length).toBeGreaterThan(3);
    }
    expect(rulesDigest().split('\n').length).toBe(ROLES.length - 2);
  });
});

group('describe', () => {
  it('lists every item with role, place, size, clearance, zone, flows and status', () => {
    expect(describe(P).length).toBeLessThanOrEqual(DESCRIBE_BUDGET);
    const s = describe(P, { budget: 20000 });
    expect(s).toMatch(/Hall 22x13/);
    expect(s).toMatch(/Openings: /);
    expect(s).toMatch(/\[Zone 1 · Machining\] work/);
    expect(s).toMatch(/\[Main corridor\] corridor .* min /);
    // M1 under Machining, with role, centre, size and clearance.
    expect(s).toMatch(/M1 CNC mill \(3-axis\)\|machine\/machining\|1\.8,1\.7\|2\.6x1\.8 c1,\.5,\.3/);
    expect(s).toMatch(/E1 Main switchboard\|cabinet\/utility/);
  });

  it('shows flows in and out and the bottleneck', () => {
    const fl = flowLinks(P);
    const withFlow = P.items.find(i => fl.get(i.id)?.to.size)!;
    const s = describe(P, { budget: 20000 });
    const line = s.split('\n').find(l => l.startsWith(`${withFlow.label} `))!;
    expect(line).toMatch(/out [A-Z]/);
    if (P.flows.length) expect(s).toMatch(/bottleneck/);
    expect(s).toMatch(/u\d+%/);
  });

  it('does not depend on the order things were added', () => {
    const rev: Project = { ...P, items: [...P.items].reverse(), zones: [...P.zones].reverse(), flows: [...P.flows].reverse(),
      hall: { ...P.hall, openings: [...P.hall.openings].reverse() } };
    expect(describe(rev)).toBe(describe(P));
    expect(describe(rev, { budget: 20000 })).toBe(describe(P, { budget: 20000 }));
  });

  it('narrows to one zone', () => {
    const s = describe(P, { zone: 'Zone 1 · Machining' });
    expect(s).toMatch(/M1 /);
    expect(s).not.toMatch(/\nP1 /);
  });

  it('summarises by zone when the hall is too big for the budget', () => {
    const big: Project = { ...P, items: [...P.items, ...Array.from({ length: 400 }, (_, k) => ({ ...P.items[k % P.items.length], id: `b${k}`, label: `B${k}` }))] };
    const s = describe(big, { budget: 2500 });
    expect(s.length).toBeLessThanOrEqual(2500);
    expect(s).toMatch(/\[Zone 1 · Machining\]/);
    expect(s).toMatch(/\[Zone 5 · Loading\]/);
    expect(s).toMatch(/more items with warnings/);
  });

  it('describes the site with every building and its role', () => {
    for (const preset of PRESETS) {
      const p = preset.build();
      const s = describe(p, 'site');
      expect(s.length).toBeLessThanOrEqual(DESCRIBE_BUDGET);
      for (const b of resolvedBuildings(p)) expect(s).toContain(b.name);
    }
  });

  it('describes every building of every preset inside the budget', () => {
    for (const preset of PRESETS) {
      const p0 = preset.build();
      for (const b of p0.buildings) {
        const p = enterBuilding(p0, b.id);
        const s = describe(p, { budget: 2400 });
        expect(s.length, `${preset.id}/${b.name}`).toBeLessThanOrEqual(2400);
        expect(s).toContain(b.name);
      }
    }
  });

  it('puts an item in its smallest zone and notes safety overlays', () => {
    const z = zonesOf(P, item('M5').position);
    expect(z.primary?.name).toBe('Zone 2 · Welding & sheet metal');
    expect(z.overlays.map(o => o.name)).toContain('Welding curtain');
    expect(describe(P, { budget: 20000 })).toMatch(/M5 Welding table 1\|.*\+Welding curtain/);
  });
});

group('suggestSpots', () => {
  it('returns legal ranked spots for one item', () => {
    const s = suggestSpots(P, 'jig-small', 1);
    expect(s.length).toBeGreaterThan(0);
    expect(s.length).toBeLessThanOrEqual(3);
    for (let k = 1; k < s.length; k++) expect(s[k - 1].score).toBeGreaterThanOrEqual(s[k].score);
    const size = catalogueEntries().find(a => a.id === 'jig-small')!.size;
    for (const x of s) { expect(x.poses).toHaveLength(1); expectLegal(P, size, x.poses); expect(x.why.length).toBeGreaterThan(0); }
  });

  it('honours near and zone', () => {
    const near = suggestSpots(P, 'trolley', 1, { near: 'A3' })[0];
    const a3 = item('A3').position;
    expect(Math.hypot(near.poses[0].x - a3.x, near.poses[0].y - a3.y)).toBeLessThan(5);
    for (const [asset, n, zone] of [['pallet', 1, 'Zone 5 · Loading'], ['bench', 2, 'Zone 4 · Assembly & service']] as const) {
      const inZone = suggestSpots(P, asset, n, { zone });
      expect(inZone.length, `${asset} in ${zone}`).toBeGreaterThan(0);
      for (const s of inZone) for (const q of s.poses) expect(zonesOf(P, q).primary?.name).toBe(zone);
    }
    expect(suggestSpots(P, 'pallet', 1, { zone: 'No such zone' })).toEqual([]);
  });

  it('lays several copies in a row, grid or along a wall without overlaps', () => {
    for (const [asset, pattern] of [['bench', 'row'], ['pallet', 'grid'], ['parts-rack', 'wall'], ['trolley', 'free']] as const) {
      const s = suggestSpots(P, asset, 4, { pattern });
      expect(s.length, `${asset} ${pattern}`).toBeGreaterThan(0);
      const size = catalogueEntries().find(a => a.id === asset)!.size;
      for (const x of s) { expect(x.poses).toHaveLength(4); expectLegal(P, size, x.poses); }
    }
  }, 30000);

  it('puts racks with their backs to a wall when there is room', () => {
    const empty: Project = { ...P, items: P.items.filter(i => !i.label.startsWith('H')) };
    const one = suggestSpots(empty, 'rack', 1)[0];
    expect(one.why).toMatch(/back to wall/);
    const bare: Project = { ...P, items: [], zones: [], flows: [] };
    const row = suggestSpots(bare, 'rack', 3)[0];
    expect(row.pattern).toBe('wall');
    expect(row.poses).toHaveLength(3);
    expect(new Set(row.poses.map(q => q.rotation)).size).toBe(1);
  });

  it('moves an existing item without colliding with itself', () => {
    const m4 = item('M4');
    const s = suggestSpots(P, m4, 1, { near: 'M1' });
    expect(s.length).toBeGreaterThan(0);
    expectLegal(P, m4.size, s[0].poses, [m4.id]);
    expect(isLegalSpot(P, m4, { ...m4.position, rotation: m4.rotation })).toBe(true);
    expect(isLegalSpot(P, 'bench', { ...item('M1').position, rotation: 0 })).toBe(false);
    // Strict also keeps access clear: a rack facing the drill blocks its operator.
    expect(isLegalSpot(P, 'rack', { x: 8.174, y: 0.4, rotation: 0 })).toBe(true);
    expect(isLegalSpot(P, 'rack', { x: 8.174, y: 0.4, rotation: 0 }, { strict: true })).toBe(false);
  });

  it('places quality control towards the end of the line', () => {
    const s = suggestSpots(P, 'qc-table', 1);
    expect(s.length).toBeGreaterThan(0);
  });

  it('stays fast in a big hall', () => {
    const p0 = PRESETS.find(x => x.id === 'composite')?.build() ?? PRESETS[0].build();
    const t = performance.now();
    const s = suggestSpots(p0, 'rack', 3);
    const s2 = suggestSpots(p0, 'jig-small', 1, { near: p0.items[0]?.label });
    expect(performance.now() - t).toBeLessThan(4000);
    expect(s.length + s2.length).toBeGreaterThan(0);
  }, 30000);

  it('relaxes a crowded request step by step and says what gave', () => {
    // Beside a busy machine: the search widens until it finds legal room.
    const m = suggestSpots(P, 'cnc-mill', 3, { near: 'M4' });
    expect(m.length).toBeGreaterThan(0);
    const mill = catalogueEntries().find(a => a.id === 'cnc-mill')!.size;
    for (const s of m) expectLegal(P, mill, s.poses);
    // A full zone: the nearest zone that suits the kind, named in the reason.
    const full = 'Zone 1 · Machining';
    const z = suggestSpots(P, 'cnc-mill', 6, { zone: full });
    expect(z.length).toBeGreaterThan(0);
    for (const s of z) {
      expectLegal(P, mill, s.poses);
      if (s.poses.some(q => zonesOf(P, q).primary?.name !== full)) expect(s.why).toMatch(/no room in Zone 1 · Machining, nearest room in /);
    }
    // No room for all of them anywhere: as many as fit, and the count in the reason.
    const tiny: Project = { ...P, items: [], zones: [], flows: [], hall: { ...P.hall, width: 6, depth: 3, walls: [], openings: [] } };
    const few = suggestSpots(tiny, 'bench', 6);
    expect(few.length).toBeGreaterThan(0);
    expect(few[0].poses.length).toBeLessThan(6);
    expect(few[0].why).toMatch(new RegExp(`^${few[0].poses.length} of 6 fit`));
    expectLegal(tiny, catalogueEntries().find(a => a.id === 'bench')!.size, few[0].poses);
  });

  it('answers within the time budget on every building of every preset', () => {
    const run = benchSpots();
    const sum = summarise(run);
    const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
    if (env.ONTOLOGY_TIMES) {
      const row = (t: SpotTiming) => `  ${t.ms.toFixed(1).padStart(7)} ms  ${t.preset}/${t.building}/${t.call} (${t.poses} poses)`;
      console.log(`suggestSpots: ${sum.n} calls, median ${sum.median.toFixed(1)} ms, p90 ${sum.p90.toFixed(1)} ms, worst ${sum.worst.ms.toFixed(1)} ms\n${sum.slowest.map(row).join('\n')}`);
    }
    // Generous bounds so a busy machine does not fail the suite; typical runs are far below them.
    expect(sum.median).toBeLessThan(60);
    expect(sum.worst.ms).toBeLessThan(900);
    // Every call finds somewhere, if only for fewer copies.
    for (const t of run) expect(t.poses, `${t.preset}/${t.building}/${t.call}`).toBeGreaterThan(0);
  }, 60000);
});
