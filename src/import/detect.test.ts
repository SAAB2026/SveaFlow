import { describe, expect, it } from 'vitest';
import { detectPage, parseLength } from './detect';

const SAMPLE = new URL('../../public/samples/workshop-layout.pdf', import.meta.url);

async function samplePage() {
  const fsName = 'node:fs/promises';
  const fs = await import(/* @vite-ignore */ fsName as string);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await fs.readFile(SAMPLE));
  const doc = await pdfjs.getDocument({ data }).promise;
  const page = await doc.getPage(1);
  return { page, viewport: page.getViewport({ scale: 1 }), OPS: pdfjs.OPS };
}

describe('dimension text', () => {
  it('reads millimetres and metres', () => {
    expect(parseLength('22 000 mm (22,0 m)')).toBe(22);
    expect(parseLength('13,0 m')).toBe(13);
    expect(parseLength('Totalyta 286 m²')).toBeNull();
  });
});

describe('vector plan detection', () => {
  it('finds the hall, its scale, the equipment and the zones on the sample drawing', async () => {
    const { page, viewport, OPS } = await samplePage();
    const det = await detectPage(page, viewport, OPS);
    expect(det.hall).not.toBeNull();
    const mpu = det.metresPerUnit!;
    const h = det.hall!;
    expect((h.x1 - h.x0) * mpu).toBeCloseTo(22, 2);
    expect((h.y1 - h.y0) * mpu).toBeCloseTo(13, 2);
    expect(det.confidence).toBe('high');

    expect(det.items.length).toBeGreaterThanOrEqual(30);
    const m1 = det.items.find(i => i.label === 'M1')!;
    expect(m1.assetId).toBe('cnc-mill');
    // M1 spans 0.5-3.1 m by 0.8-2.6 m from the hall's inner corner.
    expect((m1.box.x0 - h.x0) * mpu).toBeCloseTo(0.5, 1);
    expect((m1.box.x1 - h.x0) * mpu).toBeCloseTo(3.1, 1);
    expect((m1.box.y1 - h.y0) * mpu).toBeCloseTo(2.6, 1);
    for (const tag of ['M2', 'M8', 'M11', 'A5', 'V1', 'H3']) expect(det.items.some(i => i.label === tag)).toBe(true);

    expect(det.zones.length).toBeGreaterThanOrEqual(5);
    expect(det.zones.some(z => z.kind === 'corridor')).toBe(true);
  }, 30000);
});
