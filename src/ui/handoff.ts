import { create } from 'zustand';
import type { Mover } from '../core/types';

/** One-shot hand-offs between panels: whoever opens next reads the value and clears it. */
export interface Handoff {
  assistantText?: string;
  routeDraft?: { mover: Mover; fromLabel?: string; toLabel?: string };
  compareLatest?: boolean;
}

export const useHandoff = create<Handoff>(() => ({}));
export const handoff = (p: Handoff) => useHandoff.setState(p);
export const clearHandoff = (k: keyof Handoff) => useHandoff.setState({ [k]: undefined });
