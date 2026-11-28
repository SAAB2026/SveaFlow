// Ranks the browser's speech-synthesis voices for the pilot: a natural-sounding English male voice.

export interface VoiceLike { name: string; lang: string; localService?: boolean; default?: boolean }

const MALE = /\b(ryan|guy|christopher|eric|davis|andrew|brian|roger|steffan|thomas|william|liam|connor|mitchell|david|mark|george|daniel|arthur|oliver|alex|aaron|fred|tom|james|jason|tony|ethan|elliot|male)\b/i;
const FEMALE = /\b(aria|jenny|sonia|libby|maisie|michelle|emma|ava|natasha|clara|zira|hazel|susan|samantha|karen|moira|tessa|fiona|victoria|allison|serena|kate|catherine|linda|heera|jane|nancy|sara|female)\b/i;

export function scoreVoice(v: VoiceLike): number {
  const lang = v.lang.replace('_', '-').toLowerCase();
  if (!lang.startsWith('en')) return -1000;
  let s = lang === 'en-gb' ? 30 : lang === 'en-us' ? 28 : 15;
  const name = v.name;
  if (/natural/i.test(name)) s += 40;
  if (/online|neural|premium|enhanced/i.test(name)) s += 10;
  if (/google/i.test(name)) s += 8;
  if (MALE.test(name)) s += 25;
  if (FEMALE.test(name)) s -= 25;
  // Google's plain US voice is female though its name does not say so.
  if (/^google us english$/i.test(name.trim())) s -= 20;
  return s;
}

/** Best English voice, or null when none is English. */
export function pickVoice<T extends VoiceLike>(voices: readonly T[]): T | null {
  let best: T | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const s = scoreVoice(v);
    if (s > bestScore) { best = v; bestScore = s; }
  }
  return best && bestScore > -1000 ? best : null;
}

/** Slightly brisk, so replies keep pace with the work. */
export const SYNTH_RATE = 1.08;
