// Ears and mouth of the pilot assistant.
//
// initVoice()      speaker registered and the hold-to-talk key bound; no microphone yet. Safe at app start.
// startVoice()     also opens the microphone (call from a click), turns on wake-word listening and picks the engine.
// pushToTalk(d)    hold V or hold the cam: true while pressed, false on release. Opens the mic on first use.
// setWake(on)      continuous listening for "pilot" / "jarvis".
// stopVoice()      closes the microphone.

import { registerSpeaker } from '../contract';
import * as ears from './ears';
import { bindPushToTalkKey, PTT_KEY, PTT_LABEL } from './keys';
import { initMouth, speak, stop } from './mouth';

export { useVoice, type VoiceProvider, type VoiceState } from './store';
export { PTT_KEY, PTT_LABEL };
export const stopVoice = ears.stopVoice;

let unbindKey: (() => void) | null = null;

export function initVoice() {
  registerSpeaker(speak, stop);
  initMouth();
  if (!unbindKey && typeof window !== 'undefined') unbindKey = bindPushToTalkKey(pushToTalk);
}

/** Register the mouth, bind the key, open the microphone. Resolves true when the microphone is open. */
export function startVoice(): Promise<boolean> {
  initVoice();
  return ears.startVoice();
}

/** Hold to talk: true when pressed, false when released. */
export function pushToTalk(down: boolean) {
  if (down) initVoice();
  ears.pushToTalk(down);
}

/** Continuous listening for "pilot" / "jarvis"; remembered per browser. */
export function setWake(on: boolean) {
  if (on) initVoice();
  ears.setWake(on);
}
