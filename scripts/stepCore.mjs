// Shared STEP → GLB conversion core used by scripts/convert-step.mjs and its test.
// Pure Node: occt-import-js tessellates the B-rep, meshoptimizer simplifies,
// and a small hand-written GLB writer packs the result.
import { createRequire } from 'node:module';
import { MeshoptSimplifier } from 'meshoptimizer';

const require = createRequire(import.meta.url);

let occtPromise = null;
/** Load the occt-import-js WASM module once per process. */
export function loadOcct() {
  if (!occtPromise) {
    const factory = require('occt-import-js');
    occtPromise = factory();
  }
  return occtPromise;
}

const DEFAULT_COLOR = [0.62, 0.65, 0.7];
const MAX_COLOURS = 12;

function hexOf(rgb) {
  return '#' + rgb.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, '0')).join('');
}

function colourKey(rgb) {
  // Quantise so near-identical CAD colours share one material.
  return rgb.map((c) => Math.round(c * 20)).join(',');
}

/**
 * Tessellate a STEP buffer and group triangles by colour.
 * Returns parts in millimetres, still in the file's own axes.
 */
export function readStep(occt, buffer, params = null) {
  const result = occt.ReadStepFile(new Uint8Array(buffer), {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.001,
    angularDeflection: 0.5,
    ...(params || {}),
  });
  if (!result || !result.success || !result.meshes || result.meshes.length === 0) {
    throw new Error('The STEP file could not be read or contains no solid geometry.');
  }
  const groups = new Map();
  let triangles = 0;
  for (const mesh of result.meshes) {
    const pos = mesh.attributes?.position?.array;
    const nrm = mesh.attributes?.normal?.array;
    const idx = mesh.index?.array;
    if (!pos || !idx || idx.length < 3) continue;
    const meshColour = mesh.color || DEFAULT_COLOR;
    // Per-face colours if present, otherwise the mesh colour.
    const ranges = (mesh.brep_faces && mesh.brep_faces.length)
      ? mesh.brep_faces.map((f) => ({ first: f.first, last: f.last, color: f.color || meshColour }))
      : [{ first: 0, last: idx.length / 3 - 1, color: meshColour }];
    for (const r of ranges) {
      const key = colourKey(r.color);
      let g = groups.get(key);
      if (!g) {
        g = { color: r.color, positions: [], normals: [], indices: [], hasNormals: !!nrm };
        groups.set(key, g);
      }
      const remap = new Map();
      for (let t = r.first; t <= r.last; t++) {
        for (let k = 0; k < 3; k++) {
          const v = idx[t * 3 + k];
          let nv = remap.get(v);
          if (nv === undefined) {
            nv = g.positions.length / 3;
            remap.set(v, nv);
            g.positions.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
            if (nrm) g.normals.push(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]);
            else g.normals.push(0, 1, 0);
          }
          g.indices.push(nv);
        }
        triangles++;
      }
    }
  }
  if (triangles === 0) throw new Error('The STEP file contains no triangulated faces.');
  let parts = [...groups.values()].map((g) => ({
    color: g.color,
    positions: Float32Array.from(g.positions),
    normals: Float32Array.from(g.normals),
    indices: Uint32Array.from(g.indices),
  }));
  parts = mergeColours(parts, MAX_COLOURS);
  return { parts, triangles };
}

function concatParts(a, b) {
  const off = a.positions.length / 3;
  const positions = new Float32Array(a.positions.length + b.positions.length);
  positions.set(a.positions); positions.set(b.positions, a.positions.length);
  const normals = new Float32Array(a.normals.length + b.normals.length);
  normals.set(a.normals); normals.set(b.normals, a.normals.length);
  const indices = new Uint32Array(a.indices.length + b.indices.length);
  indices.set(a.indices);
  for (let i = 0; i < b.indices.length; i++) indices[a.indices.length + i] = b.indices[i] + off;
  return { color: a.color, positions, normals, indices };
}

/** Keep draw calls low: fold the smallest colour groups into their nearest colour. */
function mergeColours(parts, max) {
  parts = parts.slice().sort((a, b) => b.indices.length - a.indices.length);
  while (parts.length > max) {
    const small = parts.pop();
    let best = 0, bestD = Infinity;
    for (let i = 0; i < parts.length; i++) {
      const c = parts[i].color;
      const d = (c[0] - small.color[0]) ** 2 + (c[1] - small.color[1]) ** 2 + (c[2] - small.color[2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    parts[best] = concatParts(parts[best], small);
  }
  return parts;
}

export function bboxOf(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    const a = p.positions;
    for (let i = 0; i < a.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = a[i + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

/**
 * Up-axis rule shared with the browser importer: X is horizontal in both common
 * CAD conventions, and machines, benches and robots are taller than they are deep,
 * so whichever of Y and Z is larger is taken as vertical.
 */
export function detectUp(size) {
  return size[2] > size[1] ? 'z' : 'y';
}

/**
 * The STEP header names the CAD system that wrote the file. SolidWorks exports
 * keep its Y-up frame; CATIA and NX model with Z up. Returns null when unknown.
 */
export function headerUp(buffer) {
  const bytes = new Uint8Array(buffer.buffer ?? buffer, buffer.byteOffset ?? 0, Math.min(4096, buffer.byteLength));
  const head = new TextDecoder('latin1').decode(bytes);
  const m = head.match(/FILE_NAME\s*\(([\s\S]*?)\)\s*;/i);
  const text = m ? m[1] : head;
  if (/solidworks|swstep/i.test(text)) return 'y';
  if (/catia|unigraphics|siemens nx/i.test(text) || /\bNX\b/.test(text)) return 'z';
  return null;
}

/**
 * Scale to metres, rotate Z-up to Y-up when needed, and recentre so the
 * footprint centre sits at the origin with the base on y = 0. Mutates parts.
 */
export function normaliseParts(parts, { scale = 0.001, up } = {}) {
  const raw = bboxOf(parts);
  const upAxis = up || detectUp(raw.size);
  for (const p of parts) {
    const a = p.positions, n = p.normals;
    for (let i = 0; i < a.length; i += 3) {
      let x = a[i] * scale, y = a[i + 1] * scale, z = a[i + 2] * scale;
      let nx = n[i], ny = n[i + 1], nz = n[i + 2];
      if (upAxis === 'z') {
        // (x, y, z) Z-up → (x, z, -y) Y-up
        const t = y; y = z; z = -t;
        const tn = ny; ny = nz; nz = -tn;
      }
      a[i] = x; a[i + 1] = y; a[i + 2] = z;
      n[i] = nx; n[i + 1] = ny; n[i + 2] = nz;
    }
  }
  const b = bboxOf(parts);
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2, by = b.min[1];
  for (const p of parts) {
    const a = p.positions;
    for (let i = 0; i < a.length; i += 3) { a[i] -= cx; a[i + 1] -= by; a[i + 2] -= cz; }
  }
  const s = b.size;
  return { upAxis, size: { w: s[0], d: s[2], h: s[1] }, rawMm: raw.size };
}

/** Weld vertices that share a position so the simplifier sees connected surfaces. */
function weld(part) {
  const map = new Map();
  const pos = [];
  const remap = new Uint32Array(part.positions.length / 3);
  const a = part.positions;
  for (let v = 0; v < remap.length; v++) {
    const key = `${Math.round(a[v * 3] * 1e5)},${Math.round(a[v * 3 + 1] * 1e5)},${Math.round(a[v * 3 + 2] * 1e5)}`;
    let nv = map.get(key);
    if (nv === undefined) {
      nv = pos.length / 3;
      map.set(key, nv);
      pos.push(a[v * 3], a[v * 3 + 1], a[v * 3 + 2]);
    }
    remap[v] = nv;
  }
  const indices = new Uint32Array(part.indices.length);
  for (let i = 0; i < indices.length; i++) indices[i] = remap[part.indices[i]];
  return { positions: Float32Array.from(pos), indices };
}

/** Rebuild normals with a crease angle so hard CAD edges stay crisp after simplifying. */
function creaseNormals(positions, indices, creaseDeg = 35) {
  const triCount = indices.length / 3;
  const fn = new Float32Array(triCount * 3);
  const vertTris = new Map();
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
    const ax = positions[i1 * 3] - positions[i0 * 3], ay = positions[i1 * 3 + 1] - positions[i0 * 3 + 1], az = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
    const bx = positions[i2 * 3] - positions[i0 * 3], by = positions[i2 * 3 + 1] - positions[i0 * 3 + 1], bz = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l;
    for (const v of [i0, i1, i2]) {
      let list = vertTris.get(v);
      if (!list) { list = []; vertTris.set(v, list); }
      list.push(t);
    }
  }
  const cos = Math.cos((creaseDeg * Math.PI) / 180);
  const outPos = [], outNrm = [], outIdx = new Uint32Array(indices.length);
  const seen = new Map();
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      let sx = 0, sy = 0, sz = 0;
      for (const o of vertTris.get(v)) {
        const d = fn[t * 3] * fn[o * 3] + fn[t * 3 + 1] * fn[o * 3 + 1] + fn[t * 3 + 2] * fn[o * 3 + 2];
        if (d >= cos) { sx += fn[o * 3]; sy += fn[o * 3 + 1]; sz += fn[o * 3 + 2]; }
      }
      const l = Math.hypot(sx, sy, sz) || 1;
      sx /= l; sy /= l; sz /= l;
      const key = `${v},${Math.round(sx * 64)},${Math.round(sy * 64)},${Math.round(sz * 64)}`;
      let nv = seen.get(key);
      if (nv === undefined) {
        nv = outPos.length / 3;
        seen.set(key, nv);
        outPos.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        outNrm.push(sx, sy, sz);
      }
      outIdx[t * 3 + k] = nv;
    }
  }
  return { positions: Float32Array.from(outPos), normals: Float32Array.from(outNrm), indices: outIdx };
}

/** Simplify every colour group proportionally so the whole model fits in maxTriangles. */
export async function simplifyParts(parts, maxTriangles = 60000) {
  const total = parts.reduce((s, p) => s + p.indices.length / 3, 0);
  if (total <= maxTriangles) return parts;
  await MeshoptSimplifier.ready;
  const ratio = maxTriangles / total;
  const out = [];
  for (const p of parts) {
    const w = weld(p);
    const target = Math.max(3, Math.floor((w.indices.length / 3) * ratio) * 3);
    let [idx] = MeshoptSimplifier.simplify(w.indices, w.positions, 3, target, 0.02, ['Prune']);
    if (idx.length > target * 1.1) {
      [idx] = MeshoptSimplifier.simplifySloppy(w.indices, w.positions, 3, null, target, 0.05);
    }
    if (idx.length < 3) continue;
    const c = creaseNormals(w.positions, idx);
    out.push({ color: p.color, ...c });
  }
  return out;
}

export function countTriangles(parts) {
  return parts.reduce((s, p) => s + p.indices.length / 3, 0);
}

/** Pack parts into a binary glTF 2.0 file: one mesh, one primitive per colour. */
export function writeGlb(parts, name = 'model') {
  const chunks = [];
  let byteOffset = 0;
  const bufferViews = [], accessors = [], materials = [], primitives = [];
  const push = (typed, target) => {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (bytes.byteLength % 4)) % 4;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.byteLength, target });
    chunks.push(bytes);
    if (pad) chunks.push(new Uint8Array(pad));
    byteOffset += bytes.byteLength + pad;
    return bufferViews.length - 1;
  };
  for (const p of parts) {
    const vCount = p.positions.length / 3;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = p.positions[i + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    const posView = push(p.positions, 34962);
    accessors.push({ bufferView: posView, componentType: 5126, count: vCount, type: 'VEC3', min, max });
    const posAcc = accessors.length - 1;
    const nrmView = push(p.normals, 34962);
    accessors.push({ bufferView: nrmView, componentType: 5126, count: vCount, type: 'VEC3' });
    const nrmAcc = accessors.length - 1;
    const small = vCount < 65536;
    const idx = small ? Uint16Array.from(p.indices) : p.indices;
    const idxView = push(idx, 34963);
    accessors.push({ bufferView: idxView, componentType: small ? 5123 : 5125, count: p.indices.length, type: 'SCALAR' });
    const idxAcc = accessors.length - 1;
    materials.push({
      name: hexOf(p.color),
      pbrMetallicRoughness: { baseColorFactor: [...p.color.map((c) => Math.max(0, Math.min(1, c))), 1], metallicFactor: 0.1, roughnessFactor: 0.7 },
    });
    primitives.push({ attributes: { POSITION: posAcc, NORMAL: nrmAcc }, indices: idxAcc, material: materials.length - 1 });
  }
  const json = {
    asset: { version: '2.0', generator: 'SveaFlow STEP converter' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  };
  let jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const bin = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  const total = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonBytes.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, jsonBytes, bh, bin]);
}

/** Colour covering the most surface area, used as the catalog swatch. */
export function dominantColour(parts) {
  let best = null, bestArea = -1;
  for (const p of parts) {
    const a = p.positions, I = p.indices;
    let area = 0;
    for (let t = 0; t < I.length; t += 3) {
      const i0 = I[t] * 3, i1 = I[t + 1] * 3, i2 = I[t + 2] * 3;
      const ax = a[i1] - a[i0], ay = a[i1 + 1] - a[i0 + 1], az = a[i1 + 2] - a[i0 + 2];
      const bx = a[i2] - a[i0], by = a[i2 + 1] - a[i0 + 1], bz = a[i2 + 2] - a[i0 + 2];
      area += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    }
    if (area > bestArea) { bestArea = area; best = p; }
  }
  return hexOf(best ? best.color : DEFAULT_COLOR);
}

/**
 * Full pipeline: STEP bytes → normalised, simplified parts + GLB bytes + measurements.
 * opts.up forces 'y' or 'z'; otherwise detectUp decides.
 */
export async function convertStep(buffer, opts = {}) {
  const occt = await loadOcct();
  const { parts, triangles } = readStep(occt, buffer, opts.params);
  const norm = normaliseParts(parts, { up: opts.up || headerUp(buffer) || undefined });
  // Simplify to the triangle budget, then tighten further if the file is still too large.
  let target = opts.maxTriangles ?? 60000;
  let simplified, glb;
  for (let attempt = 0; attempt < 4; attempt++) {
    simplified = await simplifyParts(parts, target);
    glb = writeGlb(simplified, opts.name || 'model');
    if (!opts.maxBytes || glb.length <= opts.maxBytes) break;
    target = Math.floor(Math.min(target, countTriangles(simplified)) * (opts.maxBytes / glb.length) * 0.95);
  }
  return {
    glb,
    size: norm.size,
    upAxis: norm.upAxis,
    sizeMm: { w: norm.size.w * 1000, d: norm.size.d * 1000, h: norm.size.h * 1000 },
    rawMm: norm.rawMm,
    triangles: countTriangles(simplified),
    sourceTriangles: triangles,
    color: dominantColour(simplified),
  };
}

/** Convenience wrapper: read a STEP file from disk and convert it. */
export async function convertStepFile(file, opts = {}) {
  const { readFile } = await import('node:fs/promises');
  return convertStep(await readFile(file), opts);
}
