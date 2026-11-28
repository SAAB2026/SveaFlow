import { describe, expect, it } from 'vitest';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { parseCommand } from '../../ai/parse';
import { assetGrounded } from './grounded';

const P = sampleWorkshopProject();
const placed = (t: string) => { const i = parseCommand(t, P, { view: 'plan' }); return i.kind === 'place' ? i.assetId : null; };

describe('asset grounding', () => {
  it('accepts assets the request names, aliases and Swedish included', () => {
    for (const t of ['place a workbench near M4', 'put a cabinet near A5', 'add a pallet near H1', 'place a cnc mill near M4',
      'place a bench vise near M4', 'add a tool cabinet next to M4', 'placera en arbetsbänk nära M4', 'fit a band saw by the welding zone']) {
      const id = placed(t);
      expect(id, t).not.toBeNull();
      expect(assetGrounded(t, id!, P), t).toBe(true);
    }
  });
  it('rejects a catalogue match that rests on a small shared word', () => {
    const id = placed('place a crane on the roof');
    expect(id).not.toBeNull(); // the loose lookup still finds something
    expect(assetGrounded('place a crane on the roof', id!, P)).toBe(false);
    expect(assetGrounded('place a spaceship on the roof', 'bench', P)).toBe(false);
  });
});
