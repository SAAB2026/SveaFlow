import { create } from 'zustand';
import type { Spot } from './place';

/** Where the pilot's cam sits right now, published by the cam so the conversation can open beside it. */
export const useCamSpot = create<{ spot: Spot | null }>(() => ({ spot: null }));
