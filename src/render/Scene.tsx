import { useEffect } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { useStore } from '../core/store';
import { sceneRef } from './sceneRef';
import Overlays from './Overlays';
import FlowLayer from './FlowLayer';
import MeasureLayer from './MeasureLayer';
import CameraRig from './scene/CameraRig';
import Floor from './scene/Floor';
import Zones from './scene/Zones';
import Walls from './scene/Walls';
import Items from './scene/Items';
import LayoutShadows from './scene/Shadows';

const LOOK = {
  light: {
    top: '#f9fafb', mid: '#f3f4f6', bottom: '#eae9e6',
    sky: '#ffffff', ground: '#d6d3cd', hemi: 1.35, key: 2.1, keyColor: '#fff2df', ambient: 0.12, env: 0.42, exposure: 1.12,
  },
  dark: {
    top: '#161b26', mid: '#10141c', bottom: '#0b0e14',
    sky: '#cfd8ff', ground: '#1b202b', hemi: 1.0, key: 1.5, keyColor: '#ffe8c8', ambient: 0.08, env: 0.28, exposure: 1.0,
  },
};

/** Renders on demand: any store change requests one frame. */
function StoreInvalidator() {
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => useStore.subscribe(() => invalidate()), [invalidate]);
  return null;
}

/** Offline image-based light (no network), studio backdrop gradient and a soft warm key. */
function Atmosphere({ dark }: { dark: boolean }) {
  const gl = useThree(s => s.gl);
  const scene = useThree(s => s.scene);
  const invalidate = useThree(s => s.invalidate);
  const look = LOOK[dark ? 'dark' : 'light'];

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const rt = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = rt.texture;
    invalidate();
    return () => {
      if (scene.environment === rt.texture) scene.environment = null;
      rt.dispose();
    };
  }, [gl, scene, invalidate]);

  useEffect(() => {
    const c = document.createElement('canvas');
    c.width = 2; c.height = 256;
    const ctx = c.getContext('2d')!;
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, look.top); g.addColorStop(0.5, look.mid); g.addColorStop(1, look.bottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 2, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    scene.background = tex;
    scene.environmentIntensity = look.env;
    gl.toneMappingExposure = look.exposure;
    invalidate();
    return () => {
      if (scene.background === tex) scene.background = null;
      tex.dispose();
    };
  }, [look, gl, scene, invalidate]);

  return (
    <>
      <hemisphereLight args={[look.sky, look.ground, look.hemi]} />
      <directionalLight position={[8, 18, 10]} color={look.keyColor} intensity={look.key} />
      <ambientLight intensity={look.ambient} />
    </>
  );
}

export default function Scene() {
  const dark = useStore(s => s.theme === 'dark');
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 1.5]}
      gl={{ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true, toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace }}
      onCreated={({ scene, invalidate }) => { sceneRef.scene = scene; sceneRef.invalidate = invalidate; }}
    >
      <Atmosphere dark={dark} />
      <CameraRig />
      <Floor />
      <LayoutShadows />
      <Zones />
      <Walls />
      <Items />
      <Overlays />
      <FlowLayer />
      <MeasureLayer />
      <StoreInvalidator />
    </Canvas>
  );
}
