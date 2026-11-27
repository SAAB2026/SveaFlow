import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useStore } from '../../core/store';
import { PRESSURE_COLOR, haloTexture } from './assets';
import { stationsAt, useSimStore } from './bridge';

// Flat glow under each station: none when idle, green flowing, amber backing up, red overflowing.
// A gentle breathing pulse while the day plays; faster when the station overflows.

const Y = 0.014;
const PULSE = { idle: 0, flowing: 1.4, backing: 2.2, overflow: 3.6 } as const;

const M = new THREE.Matrix4(), P = new THREE.Vector3(), S = new THREE.Vector3();
const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const col = new THREE.Color();

export default function Halos() {
  const items = useStore(s => s.project.items);
  const ref = useRef<THREE.InstancedMesh>(null);
  const geo = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({
    map: haloTexture(), transparent: true, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }), []);
  const n = Math.max(1, items.length);

  useFrame(({ clock }) => {
    const mesh = ref.current;
    if (!mesh) return;
    const { t, playing } = useSimStore.getState();
    const now = playing ? clock.elapsedTime : 0;
    const states = stationsAt(t);
    items.forEach((it, i) => {
      const st = states.get(it.id);
      if (!st || st.pressure === 'idle') { mesh.setMatrixAt(i, ZERO); return; }
      const r = Math.min(4.5, Math.hypot(it.size.w, it.size.d) / 2 + 0.55) * 2;
      const k = 1 + 0.045 * Math.sin(now * PULSE[st.pressure] + i * 0.7);
      P.set(it.position.x, Y, it.position.y);
      mesh.setMatrixAt(i, M.compose(P, flat, S.set(r * k, r * k, 1)));
      col.set(PRESSURE_COLOR[st.pressure]).multiplyScalar(0.92 + 0.08 * Math.sin(now * PULSE[st.pressure] + i));
      mesh.setColorAt(i, col);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  if (!items.length) return null;
  return <instancedMesh key={n} ref={ref} args={[geo, mat, n]} frustumCulled={false} renderOrder={1} raycast={() => null} />;
}
