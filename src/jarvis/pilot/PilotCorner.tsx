import { useEffect, useRef, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PMREMGenerator, Vector3, type PerspectiveCamera } from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { useStore } from '../../core/store';
import { useJarvis } from '../contract';
import { applyPose } from './model';
import { HEAD_H, effectiveGesture, stepRig } from './pose';
import { pilotLink, readJarvis, reducedMotion } from './link';
import { useFigure } from './useFigure';

// The pilot on his own small transparent canvas, for the assistant's corner panel. Renders only while he
// moves; at rest a slow tick keeps him breathing.

const FOV = 24;
const UP = new Vector3(0, 1, 0);

export default function PilotCorner({ width, height }: { width: number; height: number }) {
  const view = useStore(s => s.view);
  const box = useRef<HTMLDivElement>(null);
  if (view === 'walk') return null;
  return (
    <div ref={box} aria-hidden style={{ width, height, pointerEvents: 'none' }}>
      <Canvas
        frameloop="demand"
        dpr={1}
        gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}
        camera={{ fov: FOV, near: 0.5, far: 30, position: [0, 0.93, 4.6] }}
        style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
      >
        <CornerStage box={box} />
      </Canvas>
    </div>
  );
}

function CornerStage({ box }: { box: RefObject<HTMLDivElement | null> }) {
  const { model, rig, inp } = useFigure();
  const camera = useThree(s => s.camera) as PerspectiveCamera;
  const gl = useThree(s => s.gl);
  const scene = useThree(s => s.scene);
  const size = useThree(s => s.size);
  const invalidate = useThree(s => s.invalidate);
  const facing = useRef(1);
  const aim = useRef(new Vector3());

  // Fit the whole figure, arms out, whatever the panel's shape; turn him toward the middle of the screen.
  useEffect(() => {
    const t = Math.tan((FOV * Math.PI) / 360);
    const aspect = size.width / Math.max(1, size.height);
    const dist = Math.max(1.98 / (2 * t), 1.55 / (2 * t * aspect));
    camera.fov = FOV;
    camera.position.set(0, 0.93, dist);
    camera.lookAt(0, 0.91, 0);
    camera.updateProjectionMatrix();
    const measure = () => {
      const r = box.current?.getBoundingClientRect();
      if (r) facing.current = r.left + r.width / 2 <= window.innerWidth / 2 ? 1 : -1;
      invalidate();
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [size.width, size.height, camera, box, invalidate]);

  // Soft studio reflections for the visor and a transparent background.
  useEffect(() => {
    gl.setClearColor(0x000000, 0);
    const pmrem = new PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const rt = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = rt.texture;
    scene.environmentIntensity = 0.55;
    invalidate();
    return () => {
      if (scene.environment === rt.texture) scene.environment = null;
      rt.dispose();
    };
  }, [gl, scene, invalidate]);

  useEffect(() => {
    const unsub = useJarvis.subscribe(() => invalidate());
    const tick = window.setInterval(() => { if (!document.hidden && !reducedMotion()) invalidate(); }, 66);
    return () => { unsub(); window.clearInterval(tick); };
  }, [invalidate]);

  useFrame((_, delta) => {
    const s = useJarvis.getState();
    readJarvis(inp, s);
    const yaw = facing.current * 0.38;
    model.root.rotation.y = yaw;
    inp.look.set(0, camera.position.y - HEAD_H, camera.position.z).applyAxisAngle(UP, -yaw).normalize();
    const g = effectiveGesture(s.gesture, s.phase, inp.since);
    inp.aim = g === 'point' || g === 'place' ? screenAim(box.current, s.target, yaw, aim.current) : null;
    inp.walk = 0;
    const active = stepRig(rig, inp, delta);
    applyPose(model, rig.shown);
    if (active) invalidate();
  });

  return (
    <>
      <hemisphereLight args={['#f1f4ff', '#3b4034', 1.15]} />
      <directionalLight position={[2.2, 3.5, 3]} intensity={2} color="#fff4e6" />
      <directionalLight position={[-2.5, 2.5, -2]} intensity={0.8} color="#cfe3ff" />
      <ambientLight intensity={0.15} />
      <primitive object={model.root} />
    </>
  );
}

/**
 * Direction for the corner figure's arm: from his shoulder on screen toward the target as drawn in the main
 * view (or toward the middle of the screen when it is not on view), in the figure frame.
 */
function screenAim(el: HTMLDivElement | null, target: { x: number; y: number } | null, yaw: number, out: Vector3): Vector3 | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.3;
  const pt = (target && pilotLink.project?.(target)) || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const dx = pt.x - cx, dy = pt.y - cy, L = Math.hypot(dx, dy);
  if (L < 1) return out.set(0, -0.2, 1).normalize();
  return out.set(dx / L, (-dy / L) * 0.9, 0.6).normalize().applyAxisAngle(UP, -yaw);
}
