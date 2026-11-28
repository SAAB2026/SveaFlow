import { createXRStore } from '@react-three/xr';

// One immersive session store for the stage. Sessions start only from the VR button, so the
// building view is always set up first; the browser never offers a session of its own.
export const xrStore = createXRStore({
  emulate: false,
  offerSession: false,
  hand: { teleportPointer: true },
  controller: { teleportPointer: true },
});
