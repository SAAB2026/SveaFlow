import { create } from 'zustand';

export type VoiceProvider = 'scribe' | 'webspeech' | 'none';

export interface VoiceState {
  /** Which engine turns speech into text right now. */
  provider: VoiceProvider;
  /** A command is being captured: push-to-talk held, or the wake word was just heard. */
  listening: boolean;
  /** Microphone input level, 0..1, for a meter. */
  level: number;
  /** Continuous listening for "pilot" / "jarvis" is on. */
  wake: boolean;
  /** Hold-to-talk is pressed (key or cam). */
  held: boolean;
}

export const useVoice = create<VoiceState>(() => ({ provider: 'none', listening: false, level: 0, wake: false, held: false }));
