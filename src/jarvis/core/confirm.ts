import { words } from './text';

// The spoken confirmation after the brain's tools ran, when the model sent no words of its own:
// a few words, built from what each tool did ("Bench placed. Corridor kept.", "Two moved.").

export interface ToolOutcome { ok: boolean; line: string; edit?: boolean }

const COUNT = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;
/** A line reporting a shortfall ("Placed 2 of 4. North wall full."): the user hears it whole. */
const SHORT = /\b\d+ of \d+\b/;
/** How many things a line reports: its leading count ("Three mills placed."), else one. */
function countOf(line: string): number {
  const first = line.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const n = /^\d+$/.test(first) ? Number(first) : COUNT.findIndex(w => w.toLowerCase() === first);
  return n > 0 ? n : 1;
}

export function confirmTools(results: ToolOutcome[], hasCorridor = false): string {
  if (!results.length) return 'Say again.';
  const failed = results.find(r => !r.ok);
  if (failed) {
    // A compound request reports both halves: what ran, then what was blocked.
    const done = results.filter(r => r.ok);
    if (!done.length) return words(failed.line, 5);
    return `${words(confirmTools(done), 4).replace(/[.!]*$/, '.')} ${words(failed.line, 5)}`;
  }
  const lines = [...new Set(results.map(r => r.line.trim()).filter(Boolean))];
  let out: string;
  if (lines.length <= 1) out = lines[0] ?? 'Done.';
  else if (wc(lines.join(' ')) <= 5) out = lines.join(' ');
  else {
    // A shortfall is said whole; the rest group by verb, counting what each line reports:
    // "M4 moved. A2 moved. Three benches placed in Assembly." -> "Two moved. Three placed."
    const verbs = new Map<string, number>();
    for (const l of lines.filter(x => !SHORT.test(x))) {
      const plain = l.replace(/[.!]+$/, '').toLowerCase();
      const v = /\b(\w+ed|built|undid|redid|kept|set)\b/.exec(plain)?.[1] ?? plain.split(/\s+/).pop()!.replace(/[^a-z-]/g, '');
      verbs.set(v, (verbs.get(v) ?? 0) + countOf(l));
    }
    const short = lines.find(x => SHORT.test(x));
    out = [...(short ? [words(short, 8)] : []), ...[...verbs].slice(0, 2).map(([v, n]) => `${COUNT[n] ?? n} ${v}.`)].join(' ');
  }
  if (hasCorridor && results.some(r => r.edit && /\b(placed|moved)\.?$/i.test(r.line.trim())) && wc(out) <= 3) out = `${out.replace(/[.!]*$/, '.')} Corridor kept.`;
  // One outcome keeps its facts ("No room there. Three CNC mills placed in Machining."); several are folded to five words.
  const limit = lines.length <= 1 || lines.some(x => SHORT.test(x)) ? 12 : 5;
  return wc(out) <= limit ? out : words(out, limit);
}
