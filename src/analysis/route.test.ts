import { describe, expect, it } from 'vitest';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { dist } from '../core/geometry';
import type { Item, Project } from '../core/types';
import { portPoint, routeFlows, routeFlowsMemo } from './route';

const itemById = (p: Project, id: string) => p.items.find(i => i.id === id)!;

describe('routeFlows', () => {
  it('routes every sample flow without blocked legs and with plausible lengths', () => {
    const p = sampleWorkshop();
    const res = routeFlows(p);
    expect(res).toHaveLength(p.flows.length);
    for (const r of res) {
      const flow = p.flows.find(f => f.id === r.flowId)!;
      expect(r.blockedCount).toBe(0);
      expect(r.legs).toHaveLength(flow.steps.length - 1);
      let straight = 0;
      for (const leg of r.legs) {
        const s = dist(portPoint(itemById(p, leg.from)), portPoint(itemById(p, leg.to)));
        straight += s;
        expect(leg.blocked).toBe(false);
        expect(leg.path.length).toBeGreaterThanOrEqual(2);
        expect(leg.length).toBeGreaterThan(s - 1.5);
        expect(leg.length).toBeLessThan(s * 2.5 + 3);
      }
      expect(r.total).toBeGreaterThan(straight * 0.9);
      expect(r.total).toBeLessThan(straight * 1.8);
      expect(r.perDay).toBeCloseTo(r.total * flow.batchesPerDay, 6);
    }
  });

  it('marks a leg blocked when a big box surrounds a station port', () => {
    const p = sampleWorkshop();
    const port = portPoint(itemById(p, 'it_a5'));
    const box: Item = {
      id: 'it_box', assetId: 'box', label: 'B', name: 'Box', position: port, rotation: 0, elevation: 0,
      size: { w: 6, d: 6, h: 1 }, props: {}, provenance: { source: 'user' },
    };
    const res = routeFlows({ ...p, items: [...p.items, box] });
    for (const r of res) {
      expect(r.blockedCount).toBeGreaterThan(0);
      for (const leg of r.legs.filter(l => l.from === 'it_a5' || l.to === 'it_a5')) {
        expect(leg.blocked).toBe(true);
        expect(leg.path).toHaveLength(2);
        expect(leg.length).toBeCloseTo(dist(leg.path[0], leg.path[1]), 6);
      }
    }
  });

  it('caches on project identity', () => {
    const p = sampleWorkshop();
    expect(routeFlowsMemo(p)).toBe(routeFlowsMemo(p));
  });
});
