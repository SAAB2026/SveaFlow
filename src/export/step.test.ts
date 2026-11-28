import { describe, it, expect, beforeAll } from 'vitest';
import { layoutToStep, wallBoxes, itemPartName } from './step';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { sampleSite } from '../data/sampleSite';
import { resolvedBuildings, toSite } from '../core/site';
import type { Project } from '../core/types';

interface Mesh { name: string; color?: number[]; attributes: { position: { array: number[] } } }
interface OcctNode { name: string; meshes: number[]; children: OcctNode[] }
interface Occt { ReadStepFile(content: Uint8Array, params: object | null): { success: boolean; meshes: Mesh[]; root: OcctNode } }

let occt: Occt;
beforeAll(async () => {
  // @ts-ignore -- occt-import-js ships without type declarations
  const mod = await import('occt-import-js');
  occt = await (mod.default as () => Promise<Occt>)();
}, 60_000);

const read = (step: string) => occt.ReadStepFile(new TextEncoder().encode(step), null);

function bbox(m: Mesh) {
  const a = m.attributes.position.array;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], a[i + k]); hi[k] = Math.max(hi[k], a[i + k]); }
  return { lo, hi, size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] };
}

function names(n: OcctNode, out: string[] = []) { out.push(n.name); n.children.forEach(c => names(c, out)); return out; }

const linear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const near = (a: number[], b: number[], tol = 1) => a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(tol));

function wellFormed(step: string) {
  expect(step.startsWith('ISO-10303-21;')).toBe(true);
  expect(step).toContain("FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));");
  expect(step).toContain("('SveaFlow')");
  expect(step).toContain('SI_UNIT(.MILLI.,.METRE.)');
  const ids = [...step.matchAll(/^#(\d+)=/gm)].map(m => +m[1]);
  ids.forEach((id, i) => expect(id).toBe(i + 1));
  const max = ids.length;
  for (const m of step.matchAll(/#(\d+)/g)) expect(+m[1]).toBeLessThanOrEqual(max);
}

describe('layoutToStep', { timeout: 60_000 }, () => {
  it('building: valid AP214 that OpenCascade reads back with every solid at its size', () => {
    const p = sampleWorkshop();
    const step = layoutToStep(p, { scope: 'building' });
    wellFormed(step);
    expect(step).toContain(`FILE_NAME('${p.name}'`);

    const res = read(step);
    expect(res.success).toBe(true);
    expect(res.meshes.length).toBe(p.items.length + 1 + wallBoxes(p.hall).length);

    const m1 = p.items.find(i => i.label === 'M1')!;
    const mesh = res.meshes.find(m => m.name === itemPartName(m1))!;
    expect(mesh).toBeTruthy();
    expect(mesh.name).toBe('M1 CNC mill (3-axis)');
    const bb = bbox(mesh);
    near(bb.size, [m1.size.w * 1000, m1.size.d * 1000, m1.size.h * 1000]);
    near([(bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, bb.lo[2]], [m1.position.x * 1000, -m1.position.y * 1000, 0]);
    // OpenCascade reports colours in linear RGB.
    near(mesh.color!, [0x3b, 0x82, 0xf6].map(linear), 0.01);
    expect(names(res.root)).toContain('M1 CNC mill (3-axis)');
  });

  it('places rotated and raised items', () => {
    const p = sampleWorkshop();
    const it0 = { ...p.items[0], rotation: 90, elevation: 0.5, label: 'R1', name: 'Turned' };
    const step = layoutToStep({ ...p, items: [it0], hall: { ...p.hall, walls: [] } } as Project, { scope: 'building' });
    const res = read(step);
    expect(res.success).toBe(true);
    const bb = bbox(res.meshes.find(m => m.name === 'R1 Turned')!);
    near(bb.size, [it0.size.d * 1000, it0.size.w * 1000, it0.size.h * 1000]);
    expect(Math.abs(bb.lo[2] - 500)).toBeLessThan(1);
  });

  it('site: every building is a named product placed by its origin and rotation', () => {
    const p0 = sampleSite();
    const p: Project = { ...p0, buildings: p0.buildings.map(b => (b.id === 'b_workshop' ? { ...b, rotation: 90 } : b)) };
    const step = layoutToStep(p, { scope: 'site' });
    wellFormed(step);
    expect(step).toContain('NEXT_ASSEMBLY_USAGE_OCCURRENCE');

    const res = read(step);
    expect(res.success).toBe(true);
    const all = resolvedBuildings(p);
    const expected = all.reduce((n, b) => n + b.doc.items.length + 1 + wallBoxes(b.doc.hall).length, 0);
    expect(res.meshes.length).toBe(expected);
    const tree = names(res.root);
    for (const b of all) expect(tree).toContain(b.name);

    const ws = all.find(b => b.id === 'b_workshop')!;
    const m1 = ws.doc.items.find(i => i.label === 'M1')!;
    const c = toSite(ws, m1.position);
    const hits = res.meshes.filter(m => m.name === itemPartName(m1)).map(bbox);
    const bb = hits.find(h => Math.abs((h.lo[0] + h.hi[0]) / 2 - c.x * 1000) < 1)!;
    expect(bb).toBeTruthy();
    near(bb.size, [m1.size.d * 1000, m1.size.w * 1000, m1.size.h * 1000]);
    near([(bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2], [c.x * 1000, -c.y * 1000]);
  });

  it('escapes names', () => {
    const p = { ...sampleWorkshop(), name: "Hall 3 'Väst'" };
    const step = layoutToStep(p, { scope: 'building' });
    expect(step).toContain("FILE_NAME('Hall 3 ''V\\X2\\00E4\\X0\\st'''");
    expect(read(step).success).toBe(true);
  });
});
