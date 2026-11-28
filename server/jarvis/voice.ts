import { TTS_FORMAT, TTS_MODEL, type JarvisConfig } from './config.js';
import { json } from './http.js';

const ELEVEN = 'https://api.elevenlabs.io/v1';
export const TTS_MAX_CHARS = 300;

/** Streams ElevenLabs Flash speech straight through as audio/mpeg, without buffering. */
export async function speak(cfg: JarvisConfig, text: string, f: typeof fetch, log: (line: string) => void): Promise<Response> {
  const t0 = Date.now();
  const url = `${ELEVEN}/text-to-speech/${encodeURIComponent(cfg.voiceId)}/stream?output_format=${TTS_FORMAT}`;
  const up = await f(url, {
    method: 'POST',
    headers: { 'xi-api-key': cfg.elevenKey ?? '', 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: TTS_MODEL }),
  });
  log(`tts ${up.status} headers=${Date.now() - t0}ms chars=${text.length}`);
  if (!up.ok || !up.body) {
    await up.body?.cancel().catch(() => undefined);
    return json(502, { error: 'Speech unavailable.' });
  }
  return new Response(up.body, { status: 200, headers: { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' } });
}

/** Single-use token (15 minutes, consumed on use) for the browser's realtime speech-to-text socket. */
export async function sttToken(cfg: JarvisConfig, f: typeof fetch, log: (line: string) => void): Promise<Response> {
  const t0 = Date.now();
  const up = await f(`${ELEVEN}/single-use-token/realtime_scribe`, { method: 'POST', headers: { 'xi-api-key': cfg.elevenKey ?? '' } });
  log(`stt-token ${up.status} ${Date.now() - t0}ms`);
  if (!up.ok) {
    await up.body?.cancel().catch(() => undefined);
    return json(502, { error: 'Speech recognition unavailable.' });
  }
  const data = (await up.json().catch(() => ({}))) as { token?: unknown };
  if (typeof data.token !== 'string' || !data.token) return json(502, { error: 'Speech recognition unavailable.' });
  return json(200, { token: data.token });
}
