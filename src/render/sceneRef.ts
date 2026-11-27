import type { Scene, Camera } from 'three';
// Live Three.js scene and camera, set by Scene.tsx, read by exporters.
export const sceneRef: { scene: Scene | null; camera: Camera | null; invalidate: () => void } = { scene: null, camera: null, invalidate: () => {} };
