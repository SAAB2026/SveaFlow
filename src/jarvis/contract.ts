import { create } from 'zustand';

// Shared contract for the pilot assistant. Every jarvis module talks through this file only:
// voice (ears and mouth), core (reflex, context, brain client, tool executor), pilot (3D figure), ui (panel).
// Modules register their implementations at startup, so nothing imports another module directly.

export type JarvisPhase = 'idle' | 'listening' | 'thinking' | 'acting' | 'speaking';
/** What the pilot's body is doing. 'place' = hand reaches to the target and drops the item. */
export type PilotGesture = 'idle' | 'listen' | 'think' | 'talk' | 'point' | 'place' | 'nod' | 'shake';

/** One visible reasoning line shown beside the pilot while he works (short, no filler). */
export interface ReasonStep { id: string; text: string; status: 'doing' | 'done' | 'failed' }

/** Plan coordinates in metres in the active building (x right, y down), or null. */
export interface PlanPoint { x: number; y: number }

export interface JarvisState {
  phase: JarvisPhase;
  /** Live words while the user speaks. */
  partial: string;
  /** Last finished utterance. */
  heard: string;
  /** What the pilot says (also spoken). */
  reply: string;
  steps: ReasonStep[];
  gesture: PilotGesture;
  /** Where the pilot looks, points or places. */
  target: PlanPoint | null;
  /** ms per stage of the last request: stt, route, brain_first, brain_total, act, tts_first. */
  latency: Partial<Record<'stt' | 'route' | 'brain_first' | 'brain_total' | 'act' | 'tts_first' | 'total', number>>;
  /** 'reflex' = local parser handled it, 'brain' = model, 'none' = not understood. */
  route: 'reflex' | 'brain' | 'none' | null;
  /** Assistant panel and voice on. */
  enabled: boolean;
  /** Server reports keys configured and caps not hit. */
  smart: boolean;
  /** Spoken replies on. */
  voiceOut: boolean;
  error: string | null;
  set: (patch: Partial<Omit<JarvisState, 'set' | 'step'>>) => void;
  /** Add or update a reasoning step by id. */
  step: (s: ReasonStep) => void;
}

export const useJarvis = create<JarvisState>((set, get) => ({
  phase: 'idle', partial: '', heard: '', reply: '', steps: [], gesture: 'idle', target: null,
  latency: {}, route: null, enabled: true, smart: false, voiceOut: true, error: null,
  set: patch => set(patch),
  step: s => {
    const steps = get().steps.slice();
    const i = steps.findIndex(x => x.id === s.id);
    if (i >= 0) steps[i] = s; else steps.push(s);
    set({ steps: steps.slice(-6) });
  },
}));

// ---- registries (implementations plug in here) ----

type Speak = (text: string, opts?: { interrupt?: boolean }) => Promise<void>;
type StopSpeaking = () => void;
/** `silent`: a typed request; the pilot shows his reply but does not speak it. */
export interface HeardOptions { silent?: boolean }
type Handle = (text: string, final: boolean, opts?: HeardOptions) => void;

const reg: { speak: Speak | null; stop: StopSpeaking | null; handle: Handle | null; level: (() => number | null) | null } = { speak: null, stop: null, handle: null, level: null };

/** voice/ registers the mouth. */
export function registerSpeaker(speak: Speak, stop: StopSpeaking) { reg.speak = speak; reg.stop = stop; }
/** voice/ registers a reader for the loudness of the speech playing now. */
export function registerVoiceLevel(read: () => number | null) { reg.level = read; }
/** Loudness 0..1 of the pilot's speech this moment, or null when it cannot be measured (browser voice, silence). */
export function voiceLevel(): number | null { return reg.level?.() ?? null; }
/** core/ registers the utterance handler (reflex first, brain second). */
export function registerHandler(handle: Handle) { reg.handle = handle; }

/** Say a short line. Resolves when playback ends (or at once when voice is off or no speaker is registered). */
export function say(text: string, opts?: { interrupt?: boolean }): Promise<void> {
  useJarvis.getState().set({ reply: text });
  if (!useJarvis.getState().voiceOut || !reg.speak) return Promise.resolve();
  return reg.speak(text, opts);
}
/** Barge-in: stop talking now. */
export function stopSpeaking() { reg.stop?.(); }
/** voice/ calls this with live (final=false) and finished (final=true) transcripts. */
export function heard(text: string, final: boolean, opts?: HeardOptions) { reg.handle?.(text, final, opts); }

// ---- server API (same origin; Vite dev middleware locally, serverless functions when deployed) ----
//
// GET  /api/jarvis/status            -> { smart: boolean, tts: boolean, stt: boolean, brain: 'claude' | 'nebius' | null }
// POST /api/jarvis/brain             body { text: string, state: string, unlock?: string }
//                                    -> text/event-stream, one JSON object per `data:` line (BrainEvent)
// POST /api/jarvis/tts               body { text: string } -> audio/mpeg stream (ElevenLabs Flash), 204 when off
// GET  /api/jarvis/stt-token         -> { token: string } single-use token for ElevenLabs realtime speech-to-text, 204 when off

export type BrainEvent =
  | { type: 'step'; text: string }
  | { type: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'say'; text: string }
  | { type: 'done'; ms: number; model: string; costUsd?: number }
  | { type: 'error'; message: string };

export const JARVIS_UNLOCK_KEY = 'sveaflow.jarvis.unlock';

/** The access code saved from ?unlock=, sent on every pilot request so a locked deployment opens voice and brain alike. */
export function unlockHeaders(): Record<string, string> {
  try {
    const code = localStorage.getItem(JARVIS_UNLOCK_KEY);
    return code ? { 'x-jarvis-unlock': code } : {};
  } catch { return {}; }
}
