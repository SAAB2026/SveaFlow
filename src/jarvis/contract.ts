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

/** One action inside a conversation turn. */
export interface TurnStep { text: string; status: 'run' | 'done' | 'failed' }

/** One line of the visible conversation: what the user asked, or what the pilot said and did. */
export interface Turn {
  id: string;
  role: 'user' | 'pilot';
  text: string;
  steps: TurnStep[];
  /** Epoch ms. */
  at: number;
  /** The user typed it rather than spoke it. */
  typed?: boolean;
}

/** A long job's progress, set by the executor running it. */
export interface JobProgress { label: string; done: number; total: number }

export const MAX_TURNS = 40;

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
  /** The day's brain budget is used up (until the next UTC day): local commands only. */
  limit: boolean;
  /** Spoken replies on. */
  voiceOut: boolean;
  error: string | null;
  /** The conversation this page session, oldest first (last MAX_TURNS). */
  turns: Turn[];
  /** Model round within the current request (1 = first answer, 2+ = after seeing tool results); 0 when idle. */
  round: number;
  /** Progress of a long job in the current request, or null. */
  progress: JobProgress | null;
  /** Stop the current request and any running job. */
  cancel: () => void;
  set: (patch: Partial<Omit<JarvisState, 'set' | 'step' | 'turn' | 'cancel'>>) => void;
  /** Add or update a reasoning step by id. */
  step: (s: ReasonStep) => void;
  /** Add or update a conversation turn by id. */
  turn: (t: Turn) => void;
}

export const useJarvis = create<JarvisState>((set, get) => ({
  phase: 'idle', partial: '', heard: '', reply: '', steps: [], gesture: 'idle', target: null,
  latency: {}, route: null, enabled: true, smart: false, limit: false, voiceOut: true, error: null,
  turns: [], round: 0, progress: null,
  cancel: () => { job.abort(); reg.cancel?.(); },
  set: patch => set(patch),
  step: s => {
    const steps = get().steps.slice();
    const i = steps.findIndex(x => x.id === s.id);
    if (i >= 0) steps[i] = s; else steps.push(s);
    set({ steps: steps.slice(-6) });
  },
  turn: t => {
    const turns = get().turns.slice();
    const i = turns.findIndex(x => x.id === t.id);
    if (i >= 0) turns[i] = t; else turns.push(t);
    set({ turns: turns.slice(-MAX_TURNS) });
  },
}));

// ---- registries (implementations plug in here) ----

type Speak = (text: string, opts?: { interrupt?: boolean }) => Promise<void>;
type StopSpeaking = () => void;
/** `silent`: a typed request; the pilot shows his reply but does not speak it. */
export interface HeardOptions { silent?: boolean }
type Handle = (text: string, final: boolean, opts?: HeardOptions) => void;

const reg: {
  speak: Speak | null; stop: StopSpeaking | null; handle: Handle | null; level: (() => number | null) | null; cancel: (() => void) | null;
} = { speak: null, stop: null, handle: null, level: null, cancel: null };

/** core/ registers what `useJarvis().cancel()` stops. */
export function registerCancel(cancel: () => void) { reg.cancel = cancel; }

let job = new AbortController();
/** Aborted when the current request is cancelled or replaced: long jobs check it between chunks and stop early. */
export function jobSignal(): AbortSignal { return job.signal; }
/** core/ calls this as each request starts (and on cancel): aborts the previous request's jobs. */
export function newJob(): AbortSignal {
  job.abort();
  job = new AbortController();
  return job.signal;
}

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
// POST /api/jarvis/brain             body { text, messages, round, unlock? } (or one-shot { text, state, context? })
//                                    -> text/event-stream, one JSON object per `data:` line (BrainEvent)
// POST /api/jarvis/tts               body { text: string } -> audio/mpeg stream (ElevenLabs Flash), 204 when off
// GET  /api/jarvis/stt-token         -> { token: string } single-use token for ElevenLabs realtime speech-to-text, 204 when off

// POST /api/jarvis/brain carries the whole conversation: { text, messages: BrainMessage[], round, unlock? }.
// `text` is the request in the user's words, `messages` the session so far ending with the new user message,
// `round` 1 for a new request and 2+ when it returns tool results. The server keeps nothing between requests.

/** What the browser sends in a user message: tool results first (answering the last turn's calls), then text. */
export type UserBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: true };

/** The model's content blocks, kept exactly as returned and sent back unchanged. */
export type AssistantBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'fallback'; from: { model: string }; to: { model: string } };

export type BrainMessage = { role: 'user'; content: UserBlock[] } | { role: 'assistant'; content: AssistantBlock[] };

export type BrainEvent =
  | { type: 'step'; text: string }
  | { type: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'say'; text: string }
  /** The model's whole answer for this round, sent once it is complete; the browser appends it to the conversation. */
  | { type: 'turn'; content: AssistantBlock[]; stop: string | null }
  /** `model` and `costUsd` (this call's cost) only from a development or cost-debug server. */
  | { type: 'done'; ms: number; model?: string; costUsd?: number }
  | { type: 'error'; message: string };

export const JARVIS_UNLOCK_KEY = 'sveaflow.jarvis.unlock';

/** The access code saved from ?unlock=, sent on every pilot request so a locked deployment opens voice and brain alike. */
export function unlockHeaders(): Record<string, string> {
  try {
    const code = localStorage.getItem(JARVIS_UNLOCK_KEY);
    return code ? { 'x-jarvis-unlock': code } : {};
  } catch { return {}; }
}
