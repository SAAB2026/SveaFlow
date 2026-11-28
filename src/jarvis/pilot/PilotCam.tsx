import { useEffect, useRef, useState, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Vector3, type PerspectiveCamera } from 'three';
import { useJarvis, voiceLevel } from '../contract';
import { applyFace, applyPose } from './model';
import { HEAD_H, effectiveGesture, stepRig } from './pose';
import { stepFace } from './face';
import { pilotLink, readJarvis, reducedMotion } from './link';
import { useFigure } from './useFigure';

// The pilot as a streamer cam: head and shoulders on a small transparent canvas, seen at three quarters from just
// below eye level. He breathes and drifts at rest, leans in to listen, looks up and aside to think, and talks with
// his whole head. Renders at full rate only while something moves; at rest a slow tick keeps him breathing.

const FOV = 22;
const UP = new Vector3(0, 1, 0);
/** What the camera frames: mid chest to just over the helmet, with room for him to lean in and look up. */
const FRAME = { centreY: 1.655, height: 0.71, minWidth: 0.54 } as const;
/** Camera height under the frame centre (a touch below eye level). */
const CAM_DROP = 0.04;
/** How far he turns from the camera, for the three-quarter view. */
const TURN = 0.5;
/** Frame interval at rest, for breathing and drift. */
const IDLE_MS = 50;

/** Which way he turns: toward the middle of the window ('auto'), or toward the left or right edge. */
export type PilotCamFacing = 'auto' | 'left' | 'right';
export interface PilotCamProps { width: number; height: number; facing?: PilotCamFacing }

export default function PilotCam({ width, height, facing = 'auto' }: PilotCamProps) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} aria-hidden style={{ width, height, pointerEvents: 'none' }}>
      <Canvas
        frameloop="demand"
        dpr={[1, 1.5]}
        flat
        gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}
        camera={{ fov: FOV, near: 0.1, far: 20, position: [0, FRAME.centreY - CAM_DROP, 1.8] }}
        style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
      >
        <Bust box={box} facing={facing} />
      </Canvas>
    </div>
  );
}

function Bust({ box, facing }: { box: RefObject<HTMLDivElement | null>; facing: PilotCamFacing }) {
  const { model, rig, inp, face } = useFigure();
  const camera = useThree(s => s.camera) as PerspectiveCamera;
  const gl = useThree(s => s.gl);
  const size = useThree(s => s.size);
  const invalidate = useThree(s => s.invalidate);
  const [side, setSide] = useState<1 | -1>(1);
  const aim = useRef(new Vector3());

  // Frame the bust whatever the panel's shape, and turn him toward the middle of the screen.
  useEffect(() => {
    const t = Math.tan((FOV * Math.PI) / 360);
    const aspect = size.width / Math.max(1, size.height);
    const dist = Math.max(FRAME.height / (2 * t), FRAME.minWidth / (2 * t * aspect));
    camera.fov = FOV;
    camera.position.set(0, FRAME.centreY - CAM_DROP, dist);
    camera.lookAt(0, FRAME.centreY, 0);
    camera.updateProjectionMatrix();
    const measure = () => {
      if (facing !== 'auto') setSide(facing === 'right' ? 1 : -1);
      else {
        const r = box.current?.getBoundingClientRect();
        if (r) setSide(r.left + r.width / 2 <= window.innerWidth / 2 ? 1 : -1);
      }
      invalidate();
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [size.width, size.height, camera, box, invalidate, facing]);

  useEffect(() => { gl.setClearColor(0x000000, 0); invalidate(); }, [gl, invalidate]);

  useEffect(() => {
    const unsub = useJarvis.subscribe(() => invalidate());
    const tick = window.setInterval(() => { if (!document.hidden && !reducedMotion()) invalidate(); }, IDLE_MS);
    return () => { unsub(); window.clearInterval(tick); };
  }, [invalidate]);

  useFrame((_, delta) => {
    const s = useJarvis.getState();
    readJarvis(inp, s);
    let active = stepFace(face, { phase: inp.phase, t: inp.t, still: inp.still, voice: voiceLevel() }, delta);
    inp.level = face.level;
    inp.energy = face.energy;
    const yaw = side * TURN;
    model.root.rotation.y = yaw;
    inp.look.set(0, camera.position.y - HEAD_H, camera.position.z).applyAxisAngle(UP, -yaw).normalize();
    const g = effectiveGesture(s.gesture, s.phase, inp.since);
    inp.aim = g === 'point' || g === 'place' ? screenAim(box.current, s.target, yaw, aim.current) : null;
    inp.walk = 0;
    active = stepRig(rig, inp, delta) || active;
    applyFace(model, face);
    applyPose(model, rig.shown);
    if (active) invalidate();
  });

  return (
    <>
      <hemisphereLight args={['#eef3ff', '#4b513c', 1.0]} />
      <directionalLight position={[-1.4 * side, 2.4, 2.8]} intensity={2.0} color="#fff3e2" />
      <directionalLight position={[2.2 * side, 1.4, -2.4]} intensity={1.6} color="#d2e8ff" />
      <primitive object={model.root} />
    </>
  );
}

/**
 * Direction toward the assistant's target as drawn in the main view (or the middle of the screen when it is not
 * on view), from the figure's shoulder on screen, in the figure frame. He turns his head and body toward it.
 */
function screenAim(el: HTMLDivElement | null, target: { x: number; y: number } | null, yaw: number, out: Vector3): Vector3 | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.6;
  const pt = (target && pilotLink.project?.(target)) || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const dx = pt.x - cx, dy = pt.y - cy, L = Math.hypot(dx, dy);
  if (L < 1) return out.set(0, -0.2, 1).normalize();
  return out.set(dx / L, (-dy / L) * 0.9, 0.6).normalize().applyAxisAngle(UP, -yaw);
}
