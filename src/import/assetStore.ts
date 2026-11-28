// Imported CAD models are kept as GLB bytes in IndexedDB, keyed by asset id.
// Projects only hold a blob: URL, which dies with the page; on load the URL is
// recreated from the stored bytes so imported equipment survives a reload.
import { createStore, get, set, del } from 'idb-keyval';
import type { AssetDef, Project } from '../core/types';

let db: ReturnType<typeof createStore> | null = null;
const models = () => (db ??= createStore('sveaflow-models', 'glb'));

/** Blob URLs created in this page session, by asset id. */
const live = new Map<string, string>();

const urlOf = (a: AssetDef) => (a.model.kind === 'glb' ? a.model.url : '');
const isImported = (a: AssetDef) => urlOf(a).startsWith('blob:');
const isLive = (a: AssetDef) => live.get(a.id) === urlOf(a);

/** A session URL for freshly packaged model bytes. */
export function modelUrl(id: string, bytes: ArrayBuffer): string {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }));
  live.set(id, url);
  return url;
}

/** Keep the bytes for later sessions. Storage can be full or blocked; the import still works this session. */
export async function saveModel(id: string, bytes: ArrayBuffer): Promise<boolean> {
  try {
    await set(id, new Blob([bytes], { type: 'model/gltf-binary' }), models());
    return true;
  } catch {
    return false;
  }
}

export async function forgetModel(id: string): Promise<void> {
  try { await del(id, models()); } catch { /* storage unavailable */ }
}

/** True when the project holds imported models whose URL is from an earlier session. */
export function needsRehydrate(library: AssetDef[]): boolean {
  return library.some(a => isImported(a) && !isLive(a));
}

/**
 * Point every imported model in the library at a live URL rebuilt from IndexedDB.
 * Returns the same project when nothing needed fixing. Models whose bytes are gone
 * keep their old URL and show as plain boxes of the measured size.
 */
export async function rehydrateImportedAssets(project: Project): Promise<Project> {
  if (!needsRehydrate(project.library)) return project;
  let changed = false;
  const library = await Promise.all(project.library.map(async a => {
    if (!isImported(a) || isLive(a)) return a;
    const known = live.get(a.id);
    if (known) { changed = true; return { ...a, model: { kind: 'glb' as const, url: known } }; }
    try {
      const blob = await get<Blob | ArrayBuffer>(a.id, models());
      if (!blob) return a;
      const url = URL.createObjectURL(blob instanceof Blob ? blob : new Blob([blob], { type: 'model/gltf-binary' }));
      live.set(a.id, url);
      changed = true;
      return { ...a, model: { kind: 'glb' as const, url } };
    } catch {
      return a;
    }
  }));
  return changed ? { ...project, library } : project;
}
