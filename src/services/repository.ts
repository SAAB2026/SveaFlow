import { get, set, del, keys } from 'idb-keyval';
import type { Project } from '../core/types';

export interface ProjectSummary { id: string; name: string; updatedAt: number }

/**
 * Storage seam. The UI only talks to `repository`; a server-backed
 * implementation of this interface can replace LocalRepository below
 * without any UI change.
 */
export interface ProjectRepository {
  list(): Promise<ProjectSummary[]>;
  load(id: string): Promise<Project | null>;
  save(p: Project): Promise<void>;
  remove(id: string): Promise<void>;
}

const PREFIX = 'sveaflow:project:';
const META = 'sveaflow:meta:';

/**
 * Browser-local storage in IndexedDB.
 * Note: models in `library` may hold blob: URLs that only live for the current
 * session. They are saved as-is (the geometry stays in the project) and are
 * re-resolved or re-imported when the layout is opened in a later session.
 */
export class LocalRepository implements ProjectRepository {
  async list(): Promise<ProjectSummary[]> {
    const all = await keys();
    const out: ProjectSummary[] = [];
    for (const k of all) {
      if (typeof k === 'string' && k.startsWith(META)) {
        const m = await get<ProjectSummary>(k);
        if (m) out.push(m);
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async load(id: string): Promise<Project | null> {
    return (await get<Project>(PREFIX + id)) ?? null;
  }
  async save(p: Project): Promise<void> {
    await set(PREFIX + p.id, p);
    await set(META + p.id, { id: p.id, name: p.name, updatedAt: Date.now() } satisfies ProjectSummary);
  }
  async remove(id: string): Promise<void> {
    await del(PREFIX + id);
    await del(META + id);
  }
}

export const repository: ProjectRepository = new LocalRepository();

const LAST = 'sveaflow:last';
export const getLastId = async () => (await get<string>(LAST)) ?? null;
export const setLastId = (id: string) => set(LAST, id);
