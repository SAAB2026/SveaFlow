// Wake word handling for continuous listening. An utterance counts only when it opens with the
// assistant's name; the name (and a short greeting before it) is removed so the rest reads as a command.

const WAKE_RE = /^[\s,.!?-]*(?:(?:hey|hi|ok|okay|um|uh|so)[\s,.!?-]+)?(pilot|jarvis|jervis)(?![\w'’])[\s,.!?:;-]*/i;

export interface WakeMatch {
  /** The utterance opened with the wake word. */
  woke: boolean;
  /** The command after the wake word (or the whole text when it did not wake). */
  rest: string;
}

export function stripWake(text: string): WakeMatch {
  const m = WAKE_RE.exec(text);
  if (!m) return { woke: false, rest: text.trim() };
  return { woke: true, rest: text.slice(m[0].length).trim() };
}

/** Text to act on: the command without the wake word if it has one, otherwise the text as spoken. */
export const commandText = (text: string) => stripWake(text).rest;
