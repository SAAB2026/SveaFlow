import { describe, expect, it } from 'vitest';
import type { Item, Project, Zone } from '../../core/types';
import { rect } from '../../core/geometry';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import type { Weather } from '../../env/weather';
import { buildContext, buildSummary, MAX } from './summary';
import { confirmTools } from './confirm';

const P = sampleWorkshopProject();
const base = { view: 'plan' as const, lens: 'normal', selection: ['it_a2'] };

const hour = { time: '2026-11-28T10:00', tempC: 3, precipMm: 0, snowCm: 0, code: 3, windMs: 7, gustMs: 12 };
const weather: Weather = { now: hour, hours: [hour, { ...hour, time: '2026-11-28T11:00', gustMs: 16 }], fetchedAt: 0 };

/** A large hall: hundreds of items, many zones and flows, to force the length bound. */
function bigProject(): Project {
  const p = sampleWorkshopProject();
  const items: Item[] = [];
  for (let k = 0; k < 300; k++) {
    items.push({ ...p.items[k % p.items.length], id: `it_big_${k}`, label: `B${k}`, name: `Long equipment name number ${k}`, position: { x: (k % 20) + 0.5, y: Math.floor(k / 20) % 12 + 0.5 } });
  }
  const zones: Zone[] = Array.from({ length: 60 }, (_, k) => ({ id: `z_${k}`, name: `Zone ${k} · Working area with a long name`, kind: 'work', polygon: rect(k % 10, 0, (k % 10) + 1, 1), color: '#fff' }));
  const flows = Array.from({ length: 30 }, (_, k) => ({ id: `f_${k}`, name: `Flow ${k}`, color: '#000', batchesPerDay: 2, steps: items.slice(k, k + 8).map(i => ({ itemId: i.id, op: 'Work', minutes: 5 })) }));
  return { ...p, items: [...p.items, ...items], zones: [...p.zones, ...zones], flows: [...p.flows, ...flows] };
}

function shuffled<T>(xs: T[], seed: number): T[] {
  const out = xs.slice();
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe('layout summary', () => {
  it('covers view, building, hall, selection, score, bottleneck, items with roles, zones and flows', () => {
    const s = buildSummary(P, { ...base, weather });
    expect(s).toMatch(/\n@@live\nView plan\. Open building Mechanical workshop\./);
    expect(s).toContain('Hall 22x13x6 m');
    expect(s).toContain('Selected: A2.');
    expect(s).toMatch(/Score \d+\/100\./);
    expect(s).toMatch(/Bottleneck M1 [^\n]*\d+%: /);
    expect(s).toMatch(/M4 Band saw\|machine\/machining\|8\.2,3\.1/);
    expect(s).toMatch(/H1 Storage rack\|storage\|20\.3,1\|.*tight\(access\)/);
    expect(s).toContain('[Main corridor] corridor');
    expect(s).toContain('Machined bracket 8/day P1>M4>M1>M3>M11>A5>P2');
    expect(s).toMatch(/Outdoor Tight \(Strong gusts/);
    expect(s).toContain('blocked from 11:00');
  });

  it('stays within the length bound', () => {
    expect(buildSummary(P, base).length).toBeLessThanOrEqual(MAX);
    const big = buildSummary(bigProject(), { ...base, weather, sim: { on: true, playing: true, demand: 3, extraShift: true, minute: 600, done: 12, blocked: 1 } });
    expect(big.length).toBeLessThanOrEqual(MAX);
    expect(big).toContain('Sim playing, 3x demand, two shifts, clock 10:00');
  });

  it('carries the last turns so follow-ups make sense', () => {
    const s = buildSummary(P, { ...base, recent: ['"four benches on the north wall" -> Four workbenches placed. A7-A10'] });
    expect(s).toContain('Recent: "four benches on the north wall" -> Four workbenches placed. A7-A10');
  });

  it('is deterministic and independent of the order things were added', () => {
    const a = buildSummary(P, base);
    expect(buildSummary(P, base)).toBe(a);
    for (const seed of [1, 7, 42]) {
      const q: Project = { ...P, items: shuffled(P.items, seed), zones: shuffled(P.zones, seed), flows: shuffled(P.flows, seed) };
      expect(buildSummary(q, base)).toBe(a);
    }
  });

  it('notes the lens and the site buildings when relevant', () => {
    const s = buildSummary(P, { view: 'site', lens: 'flow', selection: ['b:b_workshop'] });
    expect(s).toMatch(/\n@@live\nView site, lens flow\./);
    expect(s).toContain('Mechanical workshop (open)|workshop');
    expect(s).toContain('Selected: Mechanical workshop.');
  });

  it('context lists the catalogue with sizes and where each kind belongs', () => {
    const c = buildContext(P);
    expect(c).toMatch(/Catalogue \(name WxD m\): .*Workbench 2\.4x0\.9/);
    expect(c).toContain('CNC mill 2.6x1.8');
    expect(c).toMatch(/Where things belong, by role:\n/);
    expect(buildContext(P)).toBe(c);
  });
});

describe('tool confirmations', () => {
  it('speaks at most five words built from the tool outcomes', () => {
    expect(confirmTools([{ ok: true, line: 'Bench placed.', edit: true }], true)).toBe('Bench placed. Corridor kept.');
    expect(confirmTools([{ ok: true, line: 'M4 moved.', edit: true }, { ok: true, line: 'A2 moved.', edit: true }, { ok: true, line: 'A3 moved.', edit: true }], true)).toBe('Three moved. Corridor kept.');
    expect(confirmTools([{ ok: true, line: 'Plan view.' }, { ok: true, line: 'Traffic lens.' }])).toBe('Plan view. Traffic lens.');
    expect(confirmTools([{ ok: true, line: 'Plan view.' }, { ok: false, line: 'No room there.' }])).toBe('Plan view. No room there.');
    expect(confirmTools([{ ok: false, line: 'No room there.' }])).toBe('No room there.');
    expect(confirmTools([])).toBe('Say again.');
    for (const r of [[{ ok: true, line: 'Sub-assembly jig placed.', edit: true }, { ok: true, line: 'Workbench placed.', edit: true }, { ok: true, line: 'M4 turned.', edit: true }]]) {
      expect(confirmTools(r, true).split(' ').length).toBeLessThanOrEqual(5);
    }
  });
});
