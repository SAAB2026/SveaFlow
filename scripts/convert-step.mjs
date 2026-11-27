// Convert the supplied STEP files in cad-source/ into web-ready GLB models
// (public/models/*.glb) and catalog entries (src/catalog/cadManifest.json).
// Usage: node scripts/convert-step.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { convertStep } from './stepCore.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'cad-source');
const outDir = path.join(root, 'public', 'models');
const manifestPath = path.join(root, 'src', 'catalog', 'cadManifest.json');

// One entry per distinct model. 'WORKBENCH-.STEP' is byte-identical to the
// assembly workbench and is left out. Up axis comes from the STEP header's
// authoring system, falling back to the size rule; set `up` to force it.
const SOURCES = [
  { file: 'ASSEMBLY WORKBENCH-.STEP', slug: 'assembly-workbench', name: 'Assembly workbench', category: 'bench',
    clearance: { front: 0.9, back: 0.1, left: 0.3, right: 0.3 } },
  { file: 'Bench Vise.stp', slug: 'bench-vise', name: 'Bench vise', category: 'jig',
    clearance: { front: 0.6, back: 0.1, left: 0.2, right: 0.2 } },
  { file: 'CNC Machine VCS-530-C.stp', slug: 'cnc-vcs-530-c', name: 'CNC machining centre VCS-530-C', category: 'machine',
    clearance: { front: 1.2, back: 0.8, left: 0.8, right: 0.8 } },
  { file: 'irb 120.STEP', slug: 'irb-120', name: 'Small 6-axis robot (IRB 120)', category: 'robot',
    clearance: { front: 0.6, back: 0.6, left: 0.6, right: 0.6 } },
  { file: 'WELDING WORK BENCH.STEP', slug: 'welding-workbench', name: 'Welding workbench', category: 'bench',
    clearance: { front: 1.0, back: 0.3, left: 0.5, right: 0.5 } },
];

const overrides = JSON.parse(process.env.CAD_UP || '{}');
const r3 = (v) => Math.round(v * 1000) / 1000;
const mm = (v) => Math.round(v);

await mkdir(outDir, { recursive: true });
const manifest = [];
const rows = [];
for (const src of SOURCES) {
  const t0 = Date.now();
  const buffer = await readFile(path.join(srcDir, src.file));
  const res = await convertStep(buffer, { up: overrides[src.slug] || src.up, name: src.slug, maxTriangles: 60000, maxBytes: 2.4 * 1024 * 1024 });
  const outFile = path.join(outDir, `${src.slug}.glb`);
  await writeFile(outFile, res.glb);
  const { w, d, h } = res.sizeMm;
  manifest.push({
    id: `cad-${src.slug}`,
    name: src.name,
    category: src.category,
    size: { w: r3(res.size.w), d: r3(res.size.d), h: r3(res.size.h) },
    resizable: false,
    color: res.color,
    model: { kind: 'glb', url: `/models/${src.slug}.glb` },
    clearance: src.clearance,
    provenance: {
      source: 'cad',
      file: src.file,
      note: `Bounding box measured from STEP geometry: ${mm(w)}×${mm(d)}×${mm(h)} mm, ${res.triangles.toLocaleString('en-US')} triangles (from ${res.sourceTriangles.toLocaleString('en-US')})`,
    },
  });
  rows.push({
    file: src.file,
    'W mm': mm(w), 'D mm': mm(d), 'H mm': mm(h),
    up: res.upAxis,
    'raw x,y,z mm': res.rawMm.map(mm).join(' × '),
    tris: res.triangles,
    'from tris': res.sourceTriangles,
    'GLB KB': Math.round(res.glb.length / 1024),
    's': ((Date.now() - t0) / 1000).toFixed(1),
  });
  console.log(`converted ${src.file}`);
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.table(rows);
