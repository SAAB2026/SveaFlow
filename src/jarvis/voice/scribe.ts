// ElevenLabs realtime speech-to-text over WebSocket.
// Protocol: wss://api.elevenlabs.io/v1/speech-to-text/realtime with the single-use token as the `token` query
// parameter. The client sends {message_type:'input_audio_chunk', audio_base_64, commit, sample_rate} with 16 kHz
// mono PCM16 (little-endian); the server answers session_started, partial_transcript {text},
// committed_transcript {text}, or an error message {message_type, error}.

import { STT_RATE, pcm16ToBase64 } from './pcm';

export const SCRIBE_MODEL = 'scribe_v2_realtime';

export function scribeUrl(token: string, opts: { language?: string | null } = {}): string {
  const q = new URLSearchParams({ model_id: SCRIBE_MODEL, audio_format: 'pcm_16000', commit_strategy: 'manual' });
  if (opts.language) q.set('language_code', opts.language);
  q.set('token', token);
  return `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${q.toString()}`;
}

export type ScribeEvent =
  | { kind: 'started' }
  | { kind: 'partial'; text: string }
  | { kind: 'committed'; text: string }
  | { kind: 'error'; code: string; message: string }
  | { kind: 'other' };

const ERRORS = new Set([
  'error', 'auth_error', 'quota_exceeded', 'commit_throttled', 'unaccepted_terms', 'rate_limited', 'queue_overflow',
  'resource_exhausted', 'session_time_limit_exceeded', 'input_error', 'invalid_request', 'chunk_size_exceeded',
  'insufficient_audio_activity', 'transcriber_error',
]);

export function parseScribeMessage(raw: unknown): ScribeEvent {
  let m: { message_type?: unknown; text?: unknown; error?: unknown };
  try { m = typeof raw === 'string' ? JSON.parse(raw) : (raw as typeof m); } catch { return { kind: 'other' }; }
  if (!m || typeof m !== 'object') return { kind: 'other' };
  const type = String(m.message_type ?? '');
  const text = typeof m.text === 'string' ? m.text : '';
  if (type === 'session_started') return { kind: 'started' };
  if (type === 'partial_transcript') return { kind: 'partial', text };
  if (type === 'committed_transcript' || type === 'committed_transcript_with_timestamps') return { kind: 'committed', text };
  if (ERRORS.has(type) || type.endsWith('_error')) return { kind: 'error', code: type, message: typeof m.error === 'string' ? m.error : type };
  return { kind: 'other' };
}

export function audioChunk(pcm: Int16Array, commit: boolean): string {
  return JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: pcm16ToBase64(pcm), commit, sample_rate: STT_RATE });
}

/** Samples per message: 100 ms, inside the documented 0.1 to 1 s range. */
const CHUNK = STT_RATE / 10;
/** The service starts transcribing after about 2 s of audio, so a short command is padded with silence before the commit. */
const MIN_SAMPLES = Math.round(STT_RATE * 2.1);

export interface ScribeHandlers {
  onPartial: (text: string) => void;
  onCommitted: (text: string) => void;
  onError: (code: string) => void;
}

/** One push-to-talk utterance: open, stream audio, commit once, read the committed text, close. */
export class ScribeSession {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private committed = false;
  private pending: Int16Array[] = [];
  private pendingLen = 0;
  private sent = 0;
  private wantCommit = false;
  private gotPartial = false;

  private readonly h: ScribeHandlers;

  constructor(h: ScribeHandlers) { this.h = h; }

  /** True once any transcript text came back. */
  get heardSomething() { return this.gotPartial; }

  open(token: string, language: string | null) {
    let ws: WebSocket;
    try { ws = new WebSocket(scribeUrl(token, { language })); } catch { this.fail('connect'); return; }
    this.ws = ws;
    ws.onmessage = e => {
      const ev = parseScribeMessage(e.data);
      if (ev.kind === 'started') { this.ready = true; this.flush(); if (this.wantCommit) this.sendCommit(); }
      else if (ev.kind === 'partial') { if (ev.text) this.gotPartial = true; this.h.onPartial(ev.text); }
      else if (ev.kind === 'committed') { if (ev.text) this.gotPartial = true; this.h.onCommitted(ev.text); this.close(); }
      else if (ev.kind === 'error') this.fail(ev.code);
    };
    ws.onerror = () => this.fail('socket');
    ws.onclose = () => { if (!this.closed) this.fail('closed'); };
  }

  /** Queue 16 kHz PCM16; sent in 100 ms messages once the session has started. */
  send(pcm: Int16Array) {
    if (this.closed || this.committed || !pcm.length) return;
    this.pending.push(pcm);
    this.pendingLen += pcm.length;
    if (this.ready) this.flush();
  }

  /** End of speech: send what is left (padded to the minimum) with commit set. */
  commit() {
    if (this.closed || this.wantCommit) return;
    this.wantCommit = true;
    if (this.ready) this.sendCommit();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onmessage = ws.onerror = ws.onclose = null;
    try { if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000); } catch { /* already gone */ }
  }

  private fail(code: string) {
    if (this.closed) return;
    this.close();
    this.h.onError(code);
  }

  private take(n: number): Int16Array {
    const out = new Int16Array(n);
    let filled = 0;
    while (filled < n && this.pending.length) {
      const head = this.pending[0];
      const k = Math.min(head.length, n - filled);
      out.set(head.subarray(0, k), filled);
      filled += k;
      if (k === head.length) this.pending.shift(); else this.pending[0] = head.subarray(k);
    }
    this.pendingLen -= filled;
    return filled === n ? out : out.subarray(0, filled);
  }

  private flush() {
    while (this.ws && this.pendingLen >= CHUNK) this.write(this.take(CHUNK), false);
  }

  private sendCommit() {
    if (this.committed || !this.ws) return;
    this.flush();
    const tail = this.take(this.pendingLen);
    const pad = Math.max(0, MIN_SAMPLES - this.sent - tail.length);
    const last = new Int16Array(tail.length + Math.max(pad, tail.length ? 0 : STT_RATE / 50));
    last.set(tail);
    // Silence goes out in 100 ms messages so no message exceeds the chunk size the service expects.
    let off = 0;
    while (last.length - off > CHUNK) { this.write(last.subarray(off, off + CHUNK), false); off += CHUNK; }
    this.write(last.subarray(off), true);
    this.committed = true;
  }

  private write(pcm: Int16Array, commit: boolean) {
    try { this.ws?.send(audioChunk(pcm, commit)); this.sent += pcm.length; } catch { this.fail('send'); }
  }
}
