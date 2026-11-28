import { JARVIS_SYSTEM, JARVIS_TOOLS } from '../../src/jarvis/tools.js';
import type { Meter } from './claude.js';
import { NEBIUS_PRICE } from './config.js';
import { linkSignals, type Emit } from './http.js';
import { SentenceSplitter, checkToolInput } from './text.js';

// Backup brain on Nebius Token Factory (OpenAI-compatible chat completions with tools).
// One non-streamed call, mapped onto the same BrainEvent stream as Claude.

export interface NebiusRun {
  apiKey: string;
  base: string;
  model: string;
  fetch?: typeof fetch;
  userContent: string;
  emit: Emit;
  signal: AbortSignal;
  meter: Meter;
  log: (line: string) => void;
}

interface ChatCompletion {
  model?: string;
  choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

const TOOLS = JARVIS_TOOLS.map(t => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.input_schema } }));

export async function runNebius(run: NebiusRun): Promise<{ model: string }> {
  const ctl = linkSignals(run.signal);
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await (run.fetch ?? fetch)(`${run.base}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${run.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: run.model,
        max_tokens: 600,
        tool_choice: 'auto',
        tools: TOOLS,
        messages: [
          { role: 'system', content: JARVIS_SYSTEM },
          { role: 'user', content: run.userContent },
        ],
      }),
      signal: ctl.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error(`Nebius returned ${res.status}.`), { status: res.status });
    }
    const data = (await res.json()) as ChatCompletion;
    const prompt = data.usage?.prompt_tokens ?? 0;
    const completion = data.usage?.completion_tokens ?? 0;
    run.meter.usd = prompt * NEBIUS_PRICE.input + completion * NEBIUS_PRICE.output;

    const message = data.choices?.[0]?.message;
    (message?.tool_calls ?? []).forEach((call, i) => {
      const name = call.function?.name ?? '';
      let input: unknown;
      try {
        input = JSON.parse(call.function?.arguments || '{}');
      } catch {
        run.log(`nebius tool ${name} input unparseable, skipped`);
        return;
      }
      const clean = checkToolInput(name, input);
      if (!clean) {
        run.log(`nebius tool ${name} input invalid, skipped`);
        return;
      }
      run.emit({ type: 'step', text: String(clean.why) });
      run.emit({ type: 'tool', id: call.id || `nebius_${i}`, name, input: clean });
    });

    const text = (message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    const split = new SentenceSplitter();
    for (const s of split.push(text)) run.emit({ type: 'say', text: s });
    const rest = split.flush();
    if (rest) run.emit({ type: 'say', text: rest });
    return { model: data.model || run.model };
  } finally {
    clearTimeout(timer);
  }
}
