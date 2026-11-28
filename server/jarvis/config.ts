// Server-only settings for the pilot assistant. Keys never leave this process: nothing here is
// exposed to the browser bundle, and nothing logs a key value.

export type Env = Record<string, string | undefined>;

export const CLAUDE_MODEL = 'claude-opus-5-5';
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
}

const str = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function readConfig(env: Env): JarvisConfig {
  const off = env.JARVIS_OFF === '1' || env.JARVIS_OFF?.toLowerCase() === 'true';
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
  };
}
