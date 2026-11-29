// Server-only settings for the pilot assistant. Keys never leave this process: nothing here is
// exposed to the browser bundle, and nothing logs a key value.

export type Env = Record<string, string | undefined>;

export const CLAUDE_MODEL = 'claude-opus-5-5';

/**
 * Per-request model choice. Measured on the pilot's own tools and state (first event / total, median):
 * Opus 5.5 fast at low effort 1.4 s / 1.5 s, Sonnet 5.5 1.4 s / 1.9 s, Haiku 5.5 1.6 s / 2.1 s, with Opus the
 * only one that kept replies terse and tool use exact. On planning and analysis prompts medium effort was no
 * better (twice it pointed instead of answering) and slower at p90 (4.2 s against 2.7 s), so both tiers run
 * Opus fast at low effort. Live turns at low effort wrote at most ~740 output tokens; the deep tier keeps room for
 * long multi-tool plans and planning scripts, and the caps bound each call's worst-case cost.
 */
export type Tier = 'quick' | 'deep';
export const TIERS: Record<Tier, { model: string; effort: 'low' | 'medium' | 'high'; maxTokens: number }> = {
  quick: { model: CLAUDE_MODEL, effort: 'low', maxTokens: 1500 },
  deep: { model: CLAUDE_MODEL, effort: 'low', maxTokens: 3000 },
};

const DEEP = /\b(lay ?out|design|plan (a|the|an|my|out)|set up (a|an|the)|build (a|an|the) (full|whole|complete|new)|full|whole|complete|entire|from scratch|re-?arrange|re-?organi[sz]e|re-?design|optimi[sz]e|improve|better|best|recommend|suggest|advice|analy[sz]e|compare|explain|why|what should|how (can|could|should|do) (i|we)|what if|trade-?off)\b/i;

/** Quick for commands and edits; deep for open-ended planning or analysis. */
export function pickTier(text: string): Tier {
  const t = text.trim();
  if (DEEP.test(t)) return 'deep';
  return t.split(/\s+/).length > 22 ? 'deep' : 'quick';
}
/** ElevenLabs premade voice "Daniel" (steady British male, suits radio-style replies). */
export const DEFAULT_VOICE_ID = 'onwK4e9ZLuTAKqWW03F9';
export const TTS_MODEL = 'eleven_flash_v2_5';
export const TTS_FORMAT = 'mp3_44100_64';
export const NEBIUS_BASE_URL = 'https://api.tokenfactory.nebius.com/v1';
/** Fast DeepSeek Flash build on Nebius Token Factory: native tool calls, about 0.6 s per turn. */
export const NEBIUS_MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017-fast';
/** USD per token for the default Nebius model (input, output). */
export const NEBIUS_PRICE = { input: 0.6e-6, output: 2.4e-6 };

export interface JarvisConfig {
  off: boolean;
  anthropicKey: string | null;
  elevenKey: string | null;
  nebiusKey: string | null;
  voiceId: string;
  dailyCapUsd: number;
  ttsDailyChars: number;
  unlock: string | null;
  nebiusBase: string;
  nebiusModel: string;
  /** JARVIS_DEBUG_COST=1: brain events carry the model id and the cost of each call. */
  debugCost: boolean;
}

const str = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function readConfig(env: Env): JarvisConfig {
  // The kill switch fails closed: any value except empty, 0, false, no or off turns the assistant off,
  // including values that picked up whitespace or a newline on the way into the host's settings.
  const offValue = env.JARVIS_OFF?.trim().toLowerCase() ?? '';
  const off = offValue !== '' && !['0', 'false', 'no', 'off'].includes(offValue);
  return {
    off,
    anthropicKey: str(env.ANTHROPIC_API_KEY),
    elevenKey: str(env.ELEVENLABS_API_KEY),
    nebiusKey: str(env.NEBIUS_API_KEY),
    voiceId: str(env.JARVIS_VOICE_ID) ?? DEFAULT_VOICE_ID,
    dailyCapUsd: num(env.JARVIS_DAILY_CAP_USD, 5),
    ttsDailyChars: num(env.JARVIS_TTS_DAILY_CHARS, 20000),
    unlock: str(env.JARVIS_UNLOCK),
    nebiusBase: (str(env.NEBIUS_BASE_URL) ?? NEBIUS_BASE_URL).replace(/\/+$/, ''),
    nebiusModel: str(env.NEBIUS_MODEL) ?? NEBIUS_MODEL,
    debugCost: env.JARVIS_DEBUG_COST?.trim() === '1',
  };
}
