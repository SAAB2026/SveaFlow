import { it } from 'vitest';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { parseCommand } from './parse';
import { propose } from './planner';
it('probe', () => {
  const p = sampleWorkshop();
  for (const cmd of ['Fit a sub-assembly jig near storage without reducing the corridor', 'Fit an assembly jig near the tool store', 'Fit a 15 m jig near storage', 'Move M4 next to M3', 'Shorten the flow', 'What blocks the corridor?', 'Rotate M4 90', 'Align A2 V4 A3', 'Fit a robot near M5', 'Fit a workbench in zone 4', 'Delete P3', 'Move P3']) {
    const t0 = performance.now();
    const i = parseCommand(cmd, p);
    const r = propose(i, p);
    console.log(`\n## ${cmd}  (${(performance.now() - t0).toFixed(0)} ms)\n intent: ${JSON.stringify(i)}`);
    for (const pr of r.proposals) console.log(`  [${pr.score}${pr.feasible ? '' : ' X'}] ${pr.title} :: ${pr.checks.map(c => c.status[0] + ':' + c.text).join(' | ')} :: ${pr.ghostItems.map(g => `${g.label}@${g.position.x},${g.position.y} r${g.rotation}`).join(' ')}`);
    if (r.infeasible) console.log('  INFEASIBLE', r.infeasible);
  }
});
