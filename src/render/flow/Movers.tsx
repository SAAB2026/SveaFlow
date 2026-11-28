import { patchLookFlat } from '../look/patchLook';
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { CART_X, agvGeometry, blobTexture, cartGeometry, loadGeometry, personGeometry, ringMaterial } from './assets';
import { evalPlan, type CarrierState, type Plan } from './timeline';
import type { Pose } from './path';
import type { Coin } from './Stations';

export type CarrierKind = 'agv' | 'walker';
export interface MoverFlow { color: string; kind: CarrierKind; plan: Plan; carriers: number }

interface Carrier { plan: Plan; kind: CarrierKind; color: string; phase: number }

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const flatQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const I = new THREE.Quaternion();
const LOCAL = {
  loadAgv: new THREE.Matrix4().compose(new THREE.Vector3(0, 0.2, 0), I, new THREE.Vector3(0.46, 0.3, 0.38)),
  loadCart: new THREE.Matrix4().compose(new THREE.Vector3(CART_X + 0.02, 0.195, 0), I, new THREE.Vector3(0.42, 0.28, 0.36)),
  blobAgv: new THREE.Matrix4().compose(new THREE.Vector3(0, 0.045, 0), flatQ, new THREE.Vector3(1.05, 0.8, 1)),
  blobWalker: new THREE.Matrix4().compose(new THREE.Vector3(CART_X - 0.28, 0.045, 0), flatQ, new THREE.Vector3(1.7, 0.85, 1)),
};
const M = new THREE.Matrix4(), W = new THREE.Matrix4(), B = new THREE.Matrix4();
const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), sc = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const col = new THREE.Color();
const st: CarrierState = { x: 0, y: 0, yaw: 0, scale: 1, moving: false, progress: -1, coin: -1, stuck: false, walk: 0 };
const pose: Pose = { x: 0, y: 0, dx: 1, dy: 0 };
const RING_SIZE = 0.62;

/** AGVs and operators with hand carts riding the routed legs; one instanced mesh per part. */
export default function Movers({ flows, coins, clock }: { flows: MoverFlow[]; coins: Coin[]; clock: RefObject<number> }) {
  const list = useMemo<Carrier[]>(() => flows
    .filter(f => f.plan.cycle > 0)
    .flatMap(f => Array.from({ length: f.carriers }, (_, k) => ({ plan: f.plan, kind: f.kind, color: f.color, phase: (k * f.plan.cycle) / f.carriers }))), [flows]);
  const nA = list.filter(c => c.kind === 'agv').length;
  const nW = list.length - nA;
  const n = list.length;

  const agvRef = useRef<THREE.InstancedMesh>(null);
  const personRef = useRef<THREE.InstancedMesh>(null);
  const cartRef = useRef<THREE.InstancedMesh>(null);
  const loadRef = useRef<THREE.InstancedMesh>(null);
  const blobRef = useRef<THREE.InstancedMesh>(null);
  const ringRef = useRef<THREE.InstancedMesh>(null);

  const mats = useMemo(() => ({
    body: patchLookFlat(new THREE.MeshLambertMaterial({ vertexColors: true })),
    load: patchLookFlat(new THREE.MeshLambertMaterial({ emissive: '#ffffff', emissiveIntensity: 0.08 })),
    blob: new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false }),
    ring: ringMaterial(),
  }), []);
  const blobGeo = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const ringGeo = useMemo(() => {
    const g = new THREE.PlaneGeometry(RING_SIZE, RING_SIZE);
    g.setAttribute('aProgress', new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n)), 1));
    return g;
  }, [n]);

  useLayoutEffect(() => {
    const l = loadRef.current, r = ringRef.current;
    if (!l || !r) return;
    list.forEach((c, i) => { col.set(c.color); l.setColorAt(i, col); r.setColorAt(i, col); });
    if (l.instanceColor) l.instanceColor.needsUpdate = true;
    if (r.instanceColor) r.instanceColor.needsUpdate = true;
  }, [list, n]);

  useFrame(({ camera }) => {
    const agv = agvRef.current, person = personRef.current, cart = cartRef.current;
    const load = loadRef.current, blob = blobRef.current, ring = ringRef.current;
    if (!load || !blob || !ring) return;
    const time = clock.current ?? 0;
    const prog = ringGeo.getAttribute('aProgress') as THREE.InstancedBufferAttribute;
    let ia = 0, iw = 0;
    list.forEach((c, i) => {
      evalPlan(c.plan, time + c.phase, st, pose);
      quat.setFromAxisAngle(UP, st.yaw);
      M.compose(pos.set(st.x, 0, st.y), quat, sc.setScalar(Math.max(0.0001, st.scale)));
      if (c.kind === 'agv') {
        agv?.setMatrixAt(ia++, M);
        load.setMatrixAt(i, W.multiplyMatrices(M, LOCAL.loadAgv));
        blob.setMatrixAt(i, B.multiplyMatrices(M, LOCAL.blobAgv));
      } else {
        cart?.setMatrixAt(iw, M);
        const bob = st.moving ? Math.abs(Math.sin((st.walk * Math.PI) / 0.75)) * 0.04 : 0;
        W.makeTranslation(0, bob, 0);
        person?.setMatrixAt(iw++, B.multiplyMatrices(M, W));
        load.setMatrixAt(i, W.multiplyMatrices(M, LOCAL.loadCart));
        blob.setMatrixAt(i, B.multiplyMatrices(M, LOCAL.blobWalker));
      }
      const coin = st.coin >= 0 ? coins[st.coin] : undefined;
      if (coin && st.progress >= 0) {
        ring.setMatrixAt(i, W.compose(pos.set(coin.at.x, coin.y, coin.at.y), camera.quaternion, one));
        prog.setX(i, st.progress);
      } else ring.setMatrixAt(i, ZERO);
    });
    for (const m of [agv, person, cart, load, blob, ring]) if (m) m.instanceMatrix.needsUpdate = true;
    prog.needsUpdate = true;
  });

  if (!n) return null;
  return (
    <group name="flow-movers">
      {nA > 0 && <instancedMesh key={`a${nA}`} ref={agvRef} args={[agvGeometry(), mats.body, nA]} frustumCulled={false} />}
      {nW > 0 && <instancedMesh key={`w${nW}`} ref={personRef} args={[personGeometry(), mats.body, nW]} frustumCulled={false} />}
      {nW > 0 && <instancedMesh key={`k${nW}`} ref={cartRef} args={[cartGeometry(), mats.body, nW]} frustumCulled={false} />}
      <instancedMesh key={`l${n}`} ref={loadRef} args={[loadGeometry(), mats.load, n]} frustumCulled={false} />
      <instancedMesh key={`b${n}`} ref={blobRef} args={[blobGeo, mats.blob, n]} frustumCulled={false} renderOrder={4} />
      <instancedMesh key={`r${n}`} ref={ringRef} args={[ringGeo, mats.ring, n]} frustumCulled={false} renderOrder={6} />
    </group>
  );
}
