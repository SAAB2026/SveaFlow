import { describe, expect, it } from 'vitest';
import type { Item, Project } from '../../core/types';
import { sampleWorkshop } from '../../data/sampleWorkshop';
import { footprint } from '../../core/geometry';
import { routeFlowsMemo } from '../../analysis/route';
import { buildField, exitDistances, fieldAt, fieldDims, FIELD_MAX } from './field';
import { STATUS_VALUE } from './ramps';
import { availableLenses, nextLens } from './lensStore';

const byLabel = (p: Project, label: string) => p.items.find(i => i.label === label)!;
const move = (p: Project, label: string, patch: Partial<Item>): Project => ({
  ...p,
  items: p.items.map(i => (i.label === label ? { ...i, ...patch } : i)),
});

describe('field dimensions', () => {
  it('uses 0.1 m cells for ordinary halls', () => {
    expect(fieldDims(22, 13)).toEqual({ cols: 220, rows: 130, cell: 0.1 });
  });
  it('caps the longest side at 1024 cells', () => {
    const d = fieldDims(300, 50);
    expect(d.cols).toBe(FIELD_MAX);
    expect(d.rows).toBeLessThanOrEqual(FIELD_MAX);
    expect(d.cols * d.cell).toBeGreaterThanOrEqual(300 - 1e-6);
    expect(d.rows * d.cell).toBeGreaterThanOrEqual(50 - 1e-6);
  });
  it('builds no field for lenses without data', () => {
    const p = sampleWorkshop();
    expect(buildField(p, 'normal')).toBeNull();
    expect(buildField(p, 'blueprint')).toBeNull();
  });
});

describe('status field', () => {
  const p = sampleWorkshop();
  const f = buildField(p, 'status')!;

  it('is an RGBA grid over the floor', () => {
    expect(f.data.length).toBe(f.cols * f.rows * 4);
  });

  it('colours each footprint by its item status and marks it as equipment', () => {
    const tight = byLabel(p, p.items.find(i => i.id === 'it_m8')!.label);
    const at = fieldAt(f, tight.position.x, tight.position.y);
    expect(at.a).toBe(1);
    expect(fieldAt(f, p.items.find(i => i.id === 'it_h3')!.position.x, p.items.find(i => i.id === 'it_h3')!.position.y).a).toBeLessThan(1);
    expect(at.obj).toBe(1);
    expect(at.v).toBeCloseTo(STATUS_VALUE.tight, 1);
    const ok = p.items.find(i => i.id === 'it_h3')!;
    expect(fieldAt(f, ok.position.x, ok.position.y).v).toBeCloseTo(STATUS_VALUE.ok, 1);
  });

  it('turns overlapping items blocked', () => {
    const [a, b] = p.items.filter(i => i.elevation < 2);
    const q = move(p, b.label, { position: { ...a.position } });
    const g = buildField(q, 'status')!;
    expect(fieldAt(g, a.position.x, a.position.y).v).toBeCloseTo(STATUS_VALUE.blocked, 1);
  });
});

describe('flow field', () => {
  const p = sampleWorkshop();

  it('paints the route legs and the stations', () => {
    const f = buildField(p, 'flow')!;
    const leg = routeFlowsMemo(p).flatMap(r => r.legs).find(l => !l.blocked && l.path.length > 1 && l.length > 2)!;
    const a = leg.path[0], b = leg.path[1];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    expect(fieldAt(f, mid.x, mid.y).a).toBeGreaterThan(0.2);
    const station = p.items.find(i => p.flows.some(fl => fl.steps.some(s => s.itemId === i.id)))!;
    expect(fieldAt(f, station.position.x, station.position.y).obj).toBe(1);
  });
});

describe('safety field', () => {
  const p = sampleWorkshop();

  it('grows walking distance away from the exits', () => {
    const g = exitDistances(p);
    const at = (x: number, y: number) => g.dist[Math.floor(y / g.cell) * g.cols + Math.floor(x / g.cell)];
    const exit = p.hall.openings.find(o => o.kind === 'emergency')!;
    const near = at(exit.a.x + 0.6, (exit.a.y + exit.b.y) / 2);
    expect(near).toBeLessThan(1.5);
    const finite = [...g.dist].filter(Number.isFinite);
    expect(Math.max(...finite)).toBeGreaterThan(near + 3);
  });

  it('paints keep-out zones red and hatched on the floor only', () => {
    const fp = footprint({ position: { x: 3, y: 1.2 }, rotation: 0, size: { w: 1, d: 1, h: 1 } });
    const q: Project = { ...p, zones: [...p.zones, { id: 'z_k', name: 'Keep out', kind: 'keepout', polygon: fp, color: '#e11d48' }] };
    const f = buildField(q, 'safety')!;
    const at = fieldAt(f, 3, 1.2);
    expect(at.v).toBeCloseTo(1, 1);
    expect(at.hatch).toBe(1);
    expect(at.obj).toBe(0);
  });
});

describe('lens availability', () => {
  const p = sampleWorkshop();
  it('offers every lens when routes and exits exist', () => {
    expect(availableLenses(p)).toEqual(['normal', 'status', 'flow', 'safety', 'blueprint']);
  });
  it('hides lenses the building has no data for', () => {
    const bare = { ...p, flows: [], hall: { ...p.hall, openings: [] } };
    expect(availableLenses(bare)).toEqual(['normal', 'status', 'blueprint']);
    expect(nextLens('status', availableLenses(bare))).toBe('blueprint');
    expect(nextLens('blueprint', availableLenses(bare))).toBe('normal');
  });
});
