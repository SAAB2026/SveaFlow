// Tessellates a STEP file off the main thread with occt-import-js (OpenCascade
// compiled to WebAssembly). Replies with one triangle group per colour, in mm.
// @ts-ignore -- occt-import-js ships without type declarations
import occtimportjs from 'occt-import-js';

export interface StepPart {
  color: [number, number, number] | null;
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array;
}

export type StepRequest = { buffer: ArrayBuffer; fileSize: number };
export type StepReply =
  | { ok: true; parts: StepPart[]; triangles: number }
  | { ok: false; error: string };

interface OcctMesh {
  color?: [number, number, number];
  brep_faces?: { first: number; last: number; color: [number, number, number] | null }[];
  attributes: { position: { array: ArrayLike<number> }; normal?: { array: ArrayLike<number> } };
  index: { array: ArrayLike<number> };
}
interface OcctResult { success: boolean; meshes: OcctMesh[] }
interface Occt { ReadStepFile(content: Uint8Array, params: object | null): OcctResult }

type WorkerScope = {
  onmessage: ((e: MessageEvent<StepRequest>) => void) | null;
  postMessage(message: StepReply, transfer?: Transferable[]): void;
};
const ctx = self as unknown as WorkerScope;

let occtReady: Promise<Occt> | null = null;
function getOcct(): Promise<Occt> {
  if (!occtReady) {
    const wasmUrl = `${import.meta.env.BASE_URL}occt/occt-import-js.wasm`;
    occtReady = (occtimportjs as (opts: object) => Promise<Occt>)({
      locateFile: (path: string) => (path.endsWith('.wasm') ? wasmUrl : path),
    });
  }
  return occtReady;
}

function colourKey(c: [number, number, number] | null): string {
  return c ? c.map((v) => Math.round(v * 20)).join(',') : 'none';
}

function tessellate(occt: Occt, buffer: ArrayBuffer, fileSize: number): StepReply {
  // Coarser tessellation for very large files keeps memory and triangle counts sane.
  const deflection = fileSize > 30e6 ? 0.004 : fileSize > 10e6 ? 0.002 : 0.001;
  const result = occt.ReadStepFile(new Uint8Array(buffer), {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: deflection,
    angularDeflection: 0.5,
  });
  if (!result || !result.success || !result.meshes?.length) {
    return { ok: false, error: 'No solid geometry found in this STEP file.' };
  }
  const groups = new Map<string, { color: [number, number, number] | null; pos: number[]; nrm: number[]; idx: number[]; hasNormals: boolean }>();
  let triangles = 0;
  for (const mesh of result.meshes) {
    const pos = mesh.attributes?.position?.array;
    const nrm = mesh.attributes?.normal?.array;
    const idx = mesh.index?.array;
    if (!pos || !idx || idx.length < 3) continue;
    const meshColour = mesh.color ?? null;
    const ranges = mesh.brep_faces?.length
      ? mesh.brep_faces.map((f) => ({ first: f.first, last: f.last, color: f.color ?? meshColour }))
      : [{ first: 0, last: idx.length / 3 - 1, color: meshColour }];
    for (const r of ranges) {
      const key = colourKey(r.color);
      let g = groups.get(key);
      if (!g) {
        g = { color: r.color, pos: [], nrm: [], idx: [], hasNormals: !!nrm };
        groups.set(key, g);
      }
      if (!nrm) g.hasNormals = false;
      const remap = new Map<number, number>();
      for (let t = r.first; t <= r.last; t++) {
        for (let k = 0; k < 3; k++) {
          const v = idx[t * 3 + k];
          let nv = remap.get(v);
          if (nv === undefined) {
            nv = g.pos.length / 3;
            remap.set(v, nv);
            g.pos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
            if (nrm) g.nrm.push(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]);
          }
          g.idx.push(nv);
        }
        triangles++;
      }
    }
  }
  if (triangles === 0) return { ok: false, error: 'This STEP file has no surfaces that could be triangulated.' };
  const parts: StepPart[] = [...groups.values()].map((g) => ({
    color: g.color,
    positions: Float32Array.from(g.pos),
    normals: g.hasNormals && g.nrm.length === g.pos.length ? Float32Array.from(g.nrm) : null,
    indices: Uint32Array.from(g.idx),
  }));
  return { ok: true, parts, triangles };
}

ctx.onmessage = async (e: MessageEvent<StepRequest>) => {
  try {
    const occt = await getOcct();
    const reply = tessellate(occt, e.data.buffer, e.data.fileSize);
    if (reply.ok) {
      const transfer: Transferable[] = [];
      for (const p of reply.parts) {
        transfer.push(p.positions.buffer, p.indices.buffer);
        if (p.normals) transfer.push(p.normals.buffer);
      }
      ctx.postMessage(reply, transfer);
    } else {
      ctx.postMessage(reply);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.postMessage({ ok: false, error: msg || 'The STEP reader stopped unexpectedly.' });
  }
};
