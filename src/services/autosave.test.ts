import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useStore } from '../core/store';
import type { Item, Project } from '../core/types';
import { sampleSite } from '../data/sampleSite';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { asSiteProject } from '../core/site';
import type { ProjectRepository, ProjectSummary } from './repository';
import { SAVE_DELAY, flushSave, readLast, startAutosave, unsavedWork, useSaved, type AutosaveStorage, type Session } from './autosave';

const st = () => useStore.getState();
const mk = (id: string): Item => ({
  id, assetId: 'bench', label: id, name: 'Test', position: { x: 5, y: 5 }, rotation: 0, elevation: 0,
  size: { w: 2, d: 1, h: 1 }, props: {}, provenance: { source: 'user' },
});

/** In-memory stand-in for the browser's IndexedDB. */
function memory(fail = { on: false }) {
  const projects = new Map<string, Project>();
  const meta = new Map<string, ProjectSummary>();
  let session: Session | undefined;
  let clock = 0;
  const repo: ProjectRepository = {
    list: async () => [...meta.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    load: async id => structuredClone(projects.get(id)) ?? null,
    save: async p => {
      if (fail.on) throw new Error('QuotaExceededError');
      projects.set(p.id, structuredClone(p));
      meta.set(p.id, { id: p.id, name: p.name, updatedAt: ++clock });
    },
    remove: async id => { projects.delete(id); meta.delete(id); },
  };
  const storage: AutosaveStorage = { repo, readSession: async () => session, writeSession: async s => { session = s; } };
  return { storage, projects, session: () => session };
}

const settle = () => new Promise(r => setTimeout(r, 0));

let stop = () => {};
beforeEach(() => {
  st().load(sampleSite());
  st().set({ started: false, view: 'site' });
  useSaved.setState({ restored: null });
});
afterEach(() => { stop(); vi.useRealTimers(); });

describe('autosave', () => {
  it('stores the project a moment after an edit, with the view it is seen in', async () => {
    const m = memory();
    stop = startAutosave({ storage: m.storage, boot: st().project });
    await settle();
    st().apply({ t: 'addItems', items: [mk('x1')] });
    st().set({ view: 'orbit' });
    expect(unsavedWork()).toBe(true);
    await new Promise(r => setTimeout(r, SAVE_DELAY + 20));
    await flushSave();
    const p = st().project;
    expect(m.projects.get(p.id)!.items.some(i => i.id === 'x1')).toBe(true);
    expect(m.session()).toEqual({ id: p.id, view: 'orbit' });
    expect(unsavedWork()).toBe(false);
  });

  it('does not store a project nobody has edited', async () => {
    const m = memory();
    stop = startAutosave({ storage: m.storage, boot: st().project });
    await settle();
    st().apply({ t: 'enterBuilding', id: 'b_assembly' });
    st().set({ view: 'orbit' });
    await flushSave();
    expect(m.projects.size).toBe(0);
  });

  it('brings the last project back after a reload, straight into its view', async () => {
    const m = memory();
    const edited = sampleSite();
    edited.items = edited.items.filter(i => i.id !== 'it_m1');
    await m.storage.repo.save(edited);
    await m.storage.writeSession({ id: edited.id, view: 'plan' });
    stop = startAutosave({ storage: m.storage, reload: true, boot: st().project });
    await settle();
    expect(st().project.items.some(i => i.id === 'it_m1')).toBe(false);
    expect(st().past).toHaveLength(0);
    expect(st().started).toBe(true);
    expect(st().view).toBe('plan');
    expect(useSaved.getState().restored).toMatchObject({ id: edited.id, view: 'plan' });
  });

  it('on a fresh visit the project waits behind the start screen', async () => {
    const m = memory();
    const blank = asSiteProject({ ...sampleWorkshop(), id: 'p_blank', name: 'Blank hall', items: [] });
    await m.storage.repo.save(blank);
    stop = startAutosave({ storage: m.storage, reload: false, boot: st().project });
    await settle();
    expect(st().project.id).toBe('p_blank');
    expect(st().started).toBe(false);
    expect(useSaved.getState().restored).toMatchObject({ id: 'p_blank', name: 'Blank hall' });
  });

  it('leaves a project opened in the meantime (a share link, the start screen) alone', async () => {
    const m = memory();
    await m.storage.repo.save(sampleWorkshop());
    const boot = st().project;
    stop = startAutosave({ storage: m.storage, reload: true, boot });
    st().load(sampleSite());
    await settle();
    expect(st().project).not.toBe(boot);
    expect(st().project.name).toBe('Aerostructures plant');
    expect(st().started).toBe(false);
  });

  it('ignores a stored project that no longer opens', async () => {
    const m = memory();
    await m.storage.repo.save({ id: 'bad', name: 'Bad' } as unknown as Project);
    expect(await readLast(m.storage).catch(() => 'threw')).toBe('threw');
    const boot = st().project;
    stop = startAutosave({ storage: m.storage, reload: true, boot });
    await settle();
    expect(st().project).toBe(boot);
  });

  it('reports unsaved work while the browser refuses to store it', async () => {
    const fail = { on: true };
    const m = memory(fail);
    stop = startAutosave({ storage: m.storage, boot: st().project });
    await settle();
    st().apply({ t: 'addItems', items: [mk('x1')] });
    await flushSave();
    expect(unsavedWork()).toBe(true);
    fail.on = false;
    st().apply({ t: 'addItems', items: [mk('x2')] });
    await flushSave();
    expect(unsavedWork()).toBe(false);
  });
});

describe('autosave: starting fresh never overwrites saved work', () => {
  it('keeps the continued project when a new copy of the same sample is started and edited', async () => {
    const m = memory();
    const mine = sampleSite();
    mine.items = mine.items.filter(i => i.id !== 'it_m1');
    await m.storage.repo.save(mine);
    await m.storage.writeSession({ id: mine.id, view: 'site' });
    stop = startAutosave({ storage: m.storage, reload: false, boot: st().project });
    await settle();
    expect(st().project.id).toBe(mine.id);
    // "Start building" on the start screen: a fresh sample, then an edit in it.
    st().replace(sampleSite(), 'Opened Aerostructures plant', true);
    st().apply({ t: 'addItems', items: [mk('x1')] });
    await flushSave();
    expect(st().project.id).not.toBe(mine.id);
    expect(m.projects.get(mine.id)!.items.some(i => i.id === 'it_m1')).toBe(false);
    expect(m.projects.get(st().project.id)!.items.some(i => i.id === 'x1')).toBe(true);
    // The work brought back is one undo away.
    st().undo(); st().undo();
    expect(st().project.id).toBe(mine.id);
  });
});
