import { describe, expect, it } from 'vitest';
import { useStore } from '../../core/store';
import { enterBuilding } from '../../core/site';
import { sampleSite } from '../../data/sampleSite';
import { pickAsk, revertPilot, runPilot } from './pilot';

describe('tour pilot', () => {
  it('reads a placement locally in the busiest sample hall', async () => {
    const p = sampleSite();
    useStore.getState().load(enterBuilding(p, 'b_assembly'));
    useStore.getState().set({ view: 'orbit' });
    const pick = await pickAsk();
    expect(pick).not.toBeNull();
    expect(pick!.act.count ?? 1).toBeGreaterThan(1);
  });

  it('places as one step and takes it back out without a redo, ending in the given building', async () => {
    const p = sampleSite();
    useStore.getState().load(enterBuilding(p, 'b_assembly'));
    useStore.getState().set({ view: 'orbit' });
    const before = useStore.getState().project.items.length;
    const pick = (await pickAsk())!;
    const run = await runPilot(pick.ask, pick.act);
    expect(run.items.length).toBeGreaterThan(1);
    expect(useStore.getState().past.length).toBe(1);
    useStore.setState(s => ({ project: enterBuilding(s.project, p.activeBuildingId) }));
    revertPilot(run, p.activeBuildingId);
    const st = useStore.getState();
    expect(st.past.length + st.future.length).toBe(0);
    expect(st.project.activeBuildingId).toBe(p.activeBuildingId);
    useStore.setState(s => ({ project: enterBuilding(s.project, 'b_assembly') }));
    expect(useStore.getState().project.items.length).toBe(before);
  });
});
