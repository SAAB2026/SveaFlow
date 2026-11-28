import { unlockHeaders } from '../contract';

// Server capability check, cached briefly so the ears and the mouth share one request.

export interface VoiceStatus { smart: boolean; tts: boolean; stt: boolean }

let cache: { at: number; p: Promise<VoiceStatus | null> } | null = null;

export async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 3000): Promise<Response | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try { return await fetch(url, { cache: 'no-store', ...init, headers: { ...unlockHeaders(), ...(init.headers as Record<string, string> | undefined) }, signal: ctrl.signal }); }
  catch { return null; }
  finally { clearTimeout(t); }
}

export function getStatus(maxAgeMs = 60_000): Promise<VoiceStatus | null> {
  const now = Date.now();
  if (cache && now - cache.at < maxAgeMs) return cache.p;
  const p = fetchJson('/api/jarvis/status').then(async res => {
    if (!res || !res.ok) return null;
    try {
      const b = (await res.json()) as Partial<VoiceStatus>;
      return { smart: !!b.smart, tts: !!b.tts, stt: !!b.stt };
    } catch { return null; }
  });
  cache = { at: now, p };
  return p;
}
