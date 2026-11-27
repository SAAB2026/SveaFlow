import { useEffect } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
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

/** Renders on demand: any store change requests one frame. */
function StoreInvalidator() {
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => useStore.subscribe(() => invalidate()), [invalidate]);
  return null;
}

function Lights({ dark }: { dark: boolean }) {
  return (
    <>
      <hemisphereLight args={[dark ? '#c9d4ff' : '#ffffff', dark ? '#1c2230' : '#c3cad6', dark ? 1.4 : 1.9]} />
      <directionalLight position={[10, 24, 14]} intensity={dark ? 1.1 : 1.5} />
    </>
  );
}

export default function Scene() {
  const dark = useStore(s => s.theme === 'dark');
  const bg = dark ? '#0b0e14' : '#eef1f5';
  return (
    <Canvas
      flat
      frameloop="demand"
      dpr={[1, 1.5]}
      gl={{ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true }}
      onCreated={({ scene, invalidate }) => { sceneRef.scene = scene; sceneRef.invalidate = invalidate; }}
    >
      <color attach="background" args={[bg]} />
      <fog attach="fog" args={[bg, 60, 220]} />
      <Lights dark={dark} />
      <CameraRig />
      <Floor />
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
