import { describe, expect, it } from 'vitest';
import { convertStepFile } from '../../scripts/stepCore.mjs';
import { detectUp, guessCategory, headerUp, looksLikeIges } from './cad';

const VISE = new URL('../../cad-source/Bench Vise.stp', import.meta.url);
// The supplied STEP files are not part of the repository; the conversion test runs where they are present.
// The module name is a variable so the browser-side type check does not need Node's types.
const fsModule = 'node:fs';
const { existsSync } = (await import(/* @vite-ignore */ fsModule)) as { existsSync(path: URL): boolean };
const HAS_VISE = existsSync(VISE);

describe('STEP conversion', () => {
  it.skipIf(!HAS_VISE)('measures the bench vise at a plausible real-world size', async () => {
    const res = await convertStepFile(VISE, { maxTriangles: 60000 });
    for (const v of [res.size.w, res.size.d, res.size.h]) {
      expect(v).toBeGreaterThan(0.01);
      expect(v).toBeLessThan(1);
    }
    // The CATIA export is Z-up; after conversion the vise lies low and long.
    expect(res.upAxis).toBe('z');
    expect(res.size.h).toBeLessThan(Math.max(res.size.w, res.size.d));
    expect(res.triangles).toBeGreaterThan(100);
    expect(res.triangles).toBeLessThanOrEqual(60000);
    // Valid binary glTF header.
    const magic = new TextDecoder().decode(res.glb.subarray(0, 4));
    expect(magic).toBe('glTF');
  }, 60_000);
});

describe('import rules', () => {
  it('reads the up axis from the STEP header', () => {
    expect(headerUp("FILE_NAME('a.STEP','2025',(''),(''),'SwSTEP 2.0','SolidWorks 2021','');")).toBe('y');
    expect(headerUp("FILE_NAME('b.stp','2026',('none'),('none'),'CATIA Version 5','','');")).toBe('z');
    expect(headerUp("FILE_NAME('c.stp','2024',(' '),(' '),'Spatial InterOp 3D',' ',' ');")).toBeNull();
  });
  it('treats the larger of Y and Z as vertical when the header is silent', () => {
    expect(detectUp({ x: 4.6, y: 2.79, z: 2.93 })).toBe('z');
    expect(detectUp({ x: 0.58, y: 0.7, z: 0.22 })).toBe('y');
  });
  it('recognises IGES by its fixed-column start section', () => {
    expect(looksLikeIges('Surface patch'.padEnd(72) + 'S      1' + String.fromCharCode(13, 10) + '1H,,1H;'.padEnd(72) + 'G      1')).toBe(true);
    expect(looksLikeIges('ISO-10303-21;' + String.fromCharCode(10) + 'HEADER;')).toBe(false);
    expect(looksLikeIges('not a model')).toBe(false);
  });
  it('guesses a category from the file name', () => {
    expect(guessCategory('irb 120.STEP')).toBe('robot');
    expect(guessCategory('WELDING WORK BENCH.STEP')).toBe('bench');
    expect(guessCategory('CNC Machine VCS-530-C.stp')).toBe('machine');
    expect(guessCategory('Bench Vise.stp')).toBe('jig');
  });
});
