// Thin wrapper over the browser's SpeechRecognition (webkitSpeechRecognition in Chrome and Edge).

interface SRAlternative { transcript: string }
interface SRResult { readonly isFinal: boolean; readonly length: number; [i: number]: SRAlternative }
interface SRResultList { readonly length: number; [i: number]: SRResult }
interface SREvent { readonly resultIndex: number; readonly results: SRResultList }
interface SRErrorEvent { readonly error: string }
interface SR {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onresult: ((e: SREvent) => void) | null;
  onerror: ((e: SRErrorEvent) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SRCtor = new () => SR;

export function speechRecognitionCtor(): SRCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface Segment { index: number; text: string; final: boolean }

export interface RecognizerHandlers {
  /** Every result event: the changed segments plus the whole transcript so far. */
  onResult: (changed: Segment[], all: { text: string; final: boolean }) => void;
  onError?: (error: string) => void;
  onEnd?: () => void;
}

/** One recognition run. A fresh instance per run keeps browser state from leaking between runs. */
export class Recognizer {
  private rec: SR | null = null;
  private ended = false;
  private finals = new Map<number, string>();

  private readonly h: RecognizerHandlers;

  constructor(h: RecognizerHandlers) { this.h = h; }

  get running() { return !!this.rec && !this.ended; }

  start(): boolean {
    const Ctor = speechRecognitionCtor();
    if (!Ctor) return false;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.maxAlternatives = 1;
    rec.onresult = e => {
      const changed: Segment[] = [];
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = (r[0]?.transcript ?? '').trim();
        if (r.isFinal) this.finals.set(i, text);
        changed.push({ index: i, text, final: r.isFinal });
      }
      const parts: string[] = [];
      let final = true;
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (!r.isFinal) final = false;
        const t = (r[0]?.transcript ?? '').trim();
        if (t) parts.push(t);
      }
      this.h.onResult(changed, { text: parts.join(' '), final });
    };
    rec.onerror = e => this.h.onError?.(e.error);
    rec.onend = () => { if (this.ended) return; this.ended = true; this.h.onEnd?.(); };
    this.rec = rec;
    try { rec.start(); } catch { this.ended = true; return false; }
    return true;
  }

  /** Finish listening; pending speech is still delivered as final results before the end event. */
  stop() { try { this.rec?.stop(); } catch { /* not running */ } }

  /** Drop everything now, no further results. */
  abort() {
    const rec = this.rec;
    if (!rec || this.ended) return;
    this.ended = true;
    rec.onresult = rec.onerror = null;
    rec.onend = null;
    try { rec.abort(); } catch { /* not running */ }
  }

  /** Finished text so far. */
  get finalText() { return [...this.finals.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]).filter(Boolean).join(' '); }
}
