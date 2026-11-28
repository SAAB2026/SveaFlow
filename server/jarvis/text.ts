import { JARVIS_TOOLS } from '../../src/jarvis/tools.js';

/** Cuts streamed text into whole sentences so speech can start before the reply is finished. */
export class SentenceSplitter {
  private buf = '';

  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    const end = /[.!?…]+["')\]]*(?=\s)|\n+/g;
    let last = 0;
    for (let m = end.exec(this.buf); m; m = end.exec(this.buf)) {
      const stop = m.index + m[0].length;
      const sentence = this.buf.slice(last, stop).trim();
      if (sentence) out.push(sentence);
      last = stop;
    }
    this.buf = this.buf.slice(last);
    return out;
  }

  flush(): string | null {
    const rest = this.buf.trim();
    this.buf = '';
    return rest || null;
  }
}

type Schema = Record<string, unknown>;

/** Checks a value against the small JSON Schema subset the tool definitions use. */
export function matchesSchema(schema: Schema, value: unknown): boolean {
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const obj = value as Record<string, unknown>;
      const props = (schema.properties ?? {}) as Record<string, Schema>;
      for (const key of (schema.required ?? []) as string[]) if (!(key in obj)) return false;
      for (const [key, v] of Object.entries(obj)) {
        const prop = props[key];
        if (!prop) {
          if (schema.additionalProperties === false) return false;
          continue;
        }
        if (!matchesSchema(prop, v)) return false;
      }
      return true;
    }
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value) && (!schema.items || value.every(v => matchesSchema(schema.items as Schema, v)));
    default: return true;
  }
}

/** Returns the cleaned input when it is valid for the named tool, otherwise null. */
export function checkToolInput(name: string, input: unknown): Record<string, unknown> | null {
  const tool = JARVIS_TOOLS.find(t => t.name === name);
  if (!tool || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null && v !== undefined));
  if (!matchesSchema(tool.input_schema, clean)) return null;
  if (typeof clean.why !== 'string' || !clean.why.trim()) return null;
  return clean;
}
