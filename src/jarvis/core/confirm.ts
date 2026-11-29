import { words } from './text';

// The spoken confirmation after the brain's tools ran, when the model sent no words of its own:
// a few words, built from what each tool did ("Bench placed. Corridor kept.", "Two moved.").

export interface ToolOutcome { ok: boolean; line: string; edit?: boolean }

const COUNT = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;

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
    // Group by the verb: "M4 moved. A2 moved. Bench placed in Assembly." -> "Two moved. One placed."
    const verbs = new Map<string, number>();
    for (const l of lines) {
      const plain = l.replace(/[.!]+$/, '').toLowerCase();
      const v = /\b(\w+ed|built|undid|redid|kept|set)\b/.exec(plain)?.[1] ?? plain.split(/\s+/).pop()!;
      verbs.set(v, (verbs.get(v) ?? 0) + 1);
    }
    out = [...verbs].slice(0, 2).map(([v, n]) => `${COUNT[n] ?? n} ${v}.`).join(' ');
  }
  if (hasCorridor && results.some(r => r.edit && /\b(placed|moved)\.?$/i.test(r.line.trim())) && wc(out) <= 3) out = `${out.replace(/[.!]*$/, '.')} Corridor kept.`;
  // One outcome keeps its facts ("No room there. Three CNC mills placed in Machining."); several are folded to five words.
  const limit = lines.length <= 1 ? 12 : 5;
  return wc(out) <= limit ? out : words(out, limit);
}
