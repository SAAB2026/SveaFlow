import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Matrix4, MeshStandardMaterial } from 'three';
import { Batches, batchKey, instancedTwin, type Part } from './batches';

const geo = new BoxGeometry(1, 1, 1), other = new BoxGeometry(2, 1, 1);
const mat = new MeshStandardMaterial({ color: '#3b82f6' }), red = new MeshStandardMaterial({ color: '#e11d48' });

describe('batch keys', () => {
  it('match for models built from the same parts and differ otherwise', () => {
    const a: Part[] = [{ geometry: geo, material: mat, matrix: null }];
    expect(batchKey(a)).toBe(batchKey([{ geometry: geo, material: mat, matrix: null }]));
    expect(batchKey(a)).not.toBe(batchKey([{ geometry: other, material: mat, matrix: null }]));
    expect(batchKey(a)).not.toBe(batchKey([{ geometry: geo, material: red, matrix: null }]));
    const placed = new Matrix4().makeTranslation(0, 1, 0);
    expect(batchKey([{ geometry: geo, material: mat, matrix: placed }])).not.toBe(batchKey(a));
    expect(batchKey([{ geometry: geo, material: [mat, red], matrix: null }])).not.toBe(batchKey(a));
  });
});

describe('batches', () => {
  it('groups members by key and asks for a frame on every change', () => {
    const b = new Batches();
    let frames = 0;
    b.redraw = () => { frames++; };
    const parts: Part[] = [{ geometry: geo, material: mat, matrix: null }];
    const members = [0, 1, 2].map(() => ({ key: 'k', parts, root: new Group() }));
    members.forEach(m => b.join(m));
    expect(b.groups.get('k')?.size).toBe(3);
    b.leave(members[0]);
    b.leave(members[0]);
    expect(b.groups.get('k')?.size).toBe(2);
    members.slice(1).forEach(m => b.leave(m));
    expect(b.groups.has('k')).toBe(false);
    expect(frames).toBe(6);
    expect(b.version).toBe(6);
  });
});

describe('instanced twins', () => {
  it('copy the look and keep the shader hooks, once per material', () => {
    const m = new MeshStandardMaterial({ color: '#16a34a', roughness: 0.3 });
    m.onBeforeCompile = () => {};
    m.customProgramCacheKey = () => 'look';
    const t = instancedTwin(m) as MeshStandardMaterial;
    expect(t).not.toBe(m);
    expect(instancedTwin(m)).toBe(t);
    expect(t.color.getHexString()).toBe('16a34a');
    expect(t.roughness).toBe(0.3);
    expect(t.onBeforeCompile).toBe(m.onBeforeCompile);
    expect(t.customProgramCacheKey()).toBe('look');
  });
});
