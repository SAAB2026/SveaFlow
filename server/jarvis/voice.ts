import { TTS_FORMAT, TTS_MODEL, type JarvisConfig } from './config.js';
import { json } from './http.js';

const ELEVEN = 'https://api.elevenlabs.io/v1';
export const TTS_MAX_CHARS = 300;
/** ElevenLabs must answer within this window; speech audio may keep streaming after the headers arrive. */
export const UPSTREAM_MS = 10_000;

/** Fetch that gives up if no response headers arrive in time. Network failures come back as null. */
async function fetchWithin(f: typeof fetch, url: string, init: RequestInit, ms: number, log: (line: string) => void, what: string): Promise<Response | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await f(url, { ...init, signal: ctl.signal });
  } catch (err) {
    log(`${what} failed ${(err as Error)?.name ?? 'error'}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Streams ElevenLabs Flash speech straight through as audio/mpeg, without buffering. */
export async function speak(cfg: JarvisConfig, text: string, f: typeof fetch, log: (line: string) => void, timeoutMs = UPSTREAM_MS): Promise<Response> {
  const t0 = Date.now();
  const url = `${ELEVEN}/text-to-speech/${encodeURIComponent(cfg.voiceId)}/stream?output_format=${TTS_FORMAT}`;
  const up = await fetchWithin(f, url, {
    method: 'POST',
    headers: { 'xi-api-key': cfg.elevenKey ?? '', 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: TTS_MODEL }),
  }, timeoutMs, log, 'tts');
  if (!up) return json(502, { error: 'Speech unavailable.' });
  log(`tts ${up.status} headers=${Date.now() - t0}ms chars=${text.length}`);
  if (!up.ok || !up.body) {
    await up.body?.cancel().catch(() => undefined);
    return json(502, { error: 'Speech unavailable.' });
  }
  return new Response(up.body, { status: 200, headers: { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' } });
}

/** Single-use token (15 minutes, consumed on use) for the browser's realtime speech-to-text socket. */
export async function sttToken(cfg: JarvisConfig, f: typeof fetch, log: (line: string) => void, timeoutMs = UPSTREAM_MS): Promise<Response> {
  const t0 = Date.now();
  const up = await fetchWithin(f, `${ELEVEN}/single-use-token/realtime_scribe`, { method: 'POST', headers: { 'xi-api-key': cfg.elevenKey ?? '' } }, timeoutMs, log, 'stt-token');
  if (!up) return json(502, { error: 'Speech recognition unavailable.' });
  log(`stt-token ${up.status} ${Date.now() - t0}ms`);
  if (!up.ok) {
    await up.body?.cancel().catch(() => undefined);
    return json(502, { error: 'Speech recognition unavailable.' });
  }
  const data = (await up.json().catch(() => ({}))) as { token?: unknown };
  if (typeof data.token !== 'string' || !data.token) return json(502, { error: 'Speech recognition unavailable.' });
  return json(200, { token: data.token });
}
