import { create } from 'zustand';
import type { Dir } from './scale';

// Live state of scale navigation: the zoom pressure building at a limit, and the room under the camera.
interface NavState {
  pressure: number;        // 0..1, how far a push past the zoom limit has gone
  dir: Dir | null;         // which limit is being pushed
  target: string | null;   // building the portal opens into (zooming in on the site)
  anchor: [number, number, number] | null; // where on that building the portal sits (site coordinates)
  zoomAt: number;          // performance.now() of the latest zoom input over the stage
  room: string | null;     // zone id under the camera in building views
  inRoom: boolean;         // the camera is framed closely enough on that room to count as room level
  set: (patch: Partial<Omit<NavState, 'set'>>) => void;
}

export const useNav = create<NavState>(set => ({
  pressure: 0, dir: null, target: null, anchor: null, zoomAt: 0, room: null, inRoom: false,
  set: patch => set(patch),
}));
