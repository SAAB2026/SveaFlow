import { Suspense, lazy, useEffect, type ComponentType } from 'react';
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
import { useWorld, veil } from './scene/world';
import WorldExtras from './extras';
import { XR } from '@react-three/xr';
import { xrStore } from './xr/xrStore';
import VRRig from './xr/VRRig';
import AdaptiveQuality, { dprRange, useQuality } from './scene/AdaptiveQuality';

// The compound renderer and its interaction load on demand, so the building views never wait for them.
const siteModules = import.meta.glob<{ default: ComponentType }>('./site/Site{Scene,Interaction}.tsx');
const siteModule = (name: string) => {
  const load = siteModules[`./site/${name}.tsx`];
  return load ? lazy(load) : null;
};
const SiteScene = siteModule('SiteScene');
const SiteInteraction = siteModule('SiteInteraction');

const bindVeil = (el: HTMLDivElement | null) => { veil.el = el; veil.shown = -1; };

interface Look {
  top: string; mid: string; bottom: string; fog?: string;
  sky: string; ground: string; hemi: number; key: number; keyColor: string; keyPos: [number, number, number];
  ambient: number; env: number; exposure: number;
}

const LOOK: Record<'site' | 'building', Record<'light' | 'dark', Look>> = {
  building: {
    light: {
      top: '#f9fafb', mid: '#f3f4f6', bottom: '#eae9e6',
      sky: '#ffffff', ground: '#d6d3cd', hemi: 1.35, key: 2.1, keyColor: '#fff2df', keyPos: [8, 18, 10], ambient: 0.12, env: 0.42, exposure: 1.12,
    },
    dark: {
      top: '#161b26', mid: '#10141c', bottom: '#0b0e14',
      sky: '#cfd8ff', ground: '#1b202b', hemi: 1.0, key: 1.5, keyColor: '#ffe8c8', keyPos: [8, 18, 10], ambient: 0.08, env: 0.28, exposure: 1.0,
    },
  },
  // A bright architectural model: cool sky overhead, warm low sun from the west, the far ground melting into the horizon.
  site: {
    light: {
      top: '#eef2f7', mid: '#f7f5f2', bottom: '#f7f5f2', fog: '#f7f5f2',
      sky: '#dbe7fb', ground: '#efe6d6', hemi: 1.25, key: 2.5, keyColor: '#ffe6c2', keyPos: [-80, 140, 45], ambient: 0.08, env: 0.36, exposure: 1.08,
    },
    dark: {
      top: '#141a25', mid: '#0f131b', bottom: '#0f131b', fog: '#0f131b',
      sky: '#b9c8ea', ground: '#1b202a', hemi: 0.95, key: 1.6, keyColor: '#ffe0b5', keyPos: [-80, 140, 45], ambient: 0.06, env: 0.26, exposure: 1.0,
    },
  },
};

/** Renders on demand: any store change requests one frame. */
function StoreInvalidator() {
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => useStore.subscribe(() => invalidate()), [invalidate]);
  return null;
}

/** Offline image-based light (no network), backdrop gradient and a soft warm key, per world and theme. */
function Atmosphere({ look }: { look: Look }) {
  const gl = useThree(s => s.gl);
  const scene = useThree(s => s.scene);
  const invalidate = useThree(s => s.invalidate);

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

  // Distance haze for the site only (the camera rig scales it with the view distance). The building views stay crisp.
  // A haze set by the site renderer itself takes precedence; a leftover one never leaks into the hall.
  useEffect(() => {
    if (!look.fog) { scene.fog = null; invalidate(); return; }
    if (scene.fog) return;
    const fog = new THREE.Fog(look.fog, 200, 900);
    scene.fog = fog;
    invalidate();
    return () => { if (scene.fog === fog) scene.fog = null; };
  }, [look, scene, invalidate]);

  return (
    <>
      <hemisphereLight args={[look.sky, look.ground, look.hemi]} />
      <directionalLight position={look.keyPos} color={look.keyColor} intensity={look.key} />
      <ambientLight intensity={look.ambient} />
    </>
  );
}

/** The active building's hall with everything placed in it. */
function BuildingLayers() {
  return (
    <>
      <Floor />
      <LayoutShadows />
      <Zones />
      <Walls />
      <Items />
      <Overlays />
      <FlowLayer />
      <MeasureLayer />
    </>
  );
}

function SiteLayers() {
  return (
    <Suspense fallback={null}>
      {SiteScene && <SiteScene />}
      {SiteInteraction && <SiteInteraction />}
    </Suspense>
  );
}

export default function Scene() {
  const dark = useStore(s => s.theme === 'dark');
  const world = useWorld(s => s.world);
  const look = LOOK[world][dark ? 'dark' : 'light'];
  const step = useQuality(s => s.step);
  return (
    <>
      <Canvas
        frameloop="demand"
        dpr={dprRange(step)}
        gl={{ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true, toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace }}
        onCreated={({ scene, invalidate }) => { sceneRef.scene = scene; sceneRef.invalidate = invalidate; }}
      >
        <XR store={xrStore}>
          <Atmosphere look={look} />
          <CameraRig />
          {world === 'site' ? <SiteLayers /> : <BuildingLayers />}
          <WorldExtras />
          <StoreInvalidator />
          <AdaptiveQuality />
          <VRRig />
        </XR>
      </Canvas>
      <div
        ref={bindVeil}
        aria-hidden
        style={{
          position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0, visibility: 'hidden',
          background: dark ? 'rgba(15, 19, 27, 0.72)' : 'rgba(247, 245, 242, 0.72)',
          backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
        }}
      />
    </>
  );
}
