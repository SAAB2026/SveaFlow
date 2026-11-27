import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useStore } from '../../core/store';
import { toPlan } from '../../core/geometry';
import { CRATE, crateGeometry } from './assets';
import { stationsAt, useSimStore } from './bridge';

// Work waiting at each station: crates in the flow colour stacked 2 x 2 beside the input port.

const PER_STATION = 24;
const TOTAL = 600;
const STEP = CRATE.w + CRATE.gap;
const LAYER = CRATE.h + 0.012;

const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const col = new THREE.Color();

export default function Piles() {
  const items = useStore(s => s.project.items);
  const flows = useStore(s => s.project.flows);
  const ref = useRef<THREE.InstancedMesh>(null);
  const last = useRef<{ t: number; r: unknown; items: unknown }>({ t: NaN, r: null, items: null });
  const mat = useMemo(() => new THREE.MeshLambertMaterial({ vertexColors: true }), []);

  // Pile anchor per station: left of the input port, turned with the station.
  const anchors = useMemo(() => {
    const colorOf = new Map<string, string>();
    for (const f of flows) for (const s of f.steps) if (!colorOf.has(s.itemId)) colorOf.set(s.itemId, f.color);
    return new Map(items.map(it => {
      const at = toPlan(it, -Math.min(it.size.w / 2, 0.45) - 0.42, it.size.d / 2 + 0.42);
      return [it.id, { at, yaw: (it.rotation * Math.PI) / 180, color: colorOf.get(it.id) ?? '#64748b' }];
    }));
  }, [items, flows]);

  useFrame(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const { t, result } = useSimStore.getState();
    const l = last.current;
    if (l.t === t && l.r === result && l.items === anchors) return;
    l.t = t; l.r = result; l.items = anchors;
    let n = 0;
    for (const [id, st] of stationsAt(t)) {
      const a = anchors.get(id);
      if (!a || st.queue <= 0) continue;
      const q = Math.min(PER_STATION, Math.round(st.queue));
      Q.setFromAxisAngle(UP, a.yaw);
      const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
      col.set(a.color);
      for (let k = 0; k < q && n < TOTAL; k++, n++) {
        const lx = (k & 1 ? 0.5 : -0.5) * STEP, ly = (k & 2 ? 0.5 : -0.5) * STEP;
        const layer = k >> 2;
        // Each layer turns a little so the stack reads as loose crates, not a block.
        const jig = layer & 1 ? 0.012 : -0.012;
        P.set(a.at.x + lx * c + ly * s + jig, layer * LAYER, a.at.y - lx * s + ly * c - jig);
        mesh.setMatrixAt(n, M.compose(P, Q, S));
        mesh.setColorAt(n, col);
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  return <instancedMesh ref={ref} args={[crateGeometry(), mat, TOTAL]} frustumCulled={false} raycast={() => null} />;
}
