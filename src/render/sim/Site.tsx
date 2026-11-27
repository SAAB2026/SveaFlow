import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useStore } from '../../core/store';
import { haloTexture, rippleMaterial, siteKindOf, siteMoverGeometry, type SiteKind } from './assets';
import { conflictsAt, moversAt, siteRaster, useSimStore, yawOfHeading } from './bridge';
import Wear from './Wear';

// The compound through the simulated day: trucks, forklifts and people on their site routes, roads worn
// where traffic concentrates, and ripples at crossings while two routes meet at the same moment.

const KINDS: SiteKind[] = ['truck', 'forklift', 'small', 'person'];
const CAP = { truck: 24, forklift: 32, small: 32, person: 96 } as const;
const BLOOMS = 32;
const DOTS = 184;      // one marker ring per mover, so small movers still read from high up
const DOT_D: Record<SiteKind, number> = { truck: 7, forklift: 3.6, small: 3, person: 2.2 };
const BLOOM_D = 9;     // m, ripple diameter
const Y_WEAR = 0.04;
const Y_BLOOM = 0.09;

const M = new THREE.Matrix4(), P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3(1, 1, 1);
const ONE = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const col = new THREE.Color();
const none = () => null;

function SiteMovers() {
  const flows = useStore(s => s.project.site.flows);
  const colorOf = useMemo(() => new Map(flows.map(f => [f.id, f.color])), [flows]);
  const refs = useRef<Partial<Record<SiteKind, THREE.InstancedMesh | null>>>({});
  const last = useRef<{ t: number; r: unknown; c: unknown }>({ t: NaN, r: null, c: null });
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.1 }), []);
  const dots = useRef<THREE.InstancedMesh>(null);
  const dotGeo = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const dotMat = useMemo(() => new THREE.MeshBasicMaterial({ map: haloTexture(), transparent: true, depthWrite: false, toneMapped: false }), []);

  useFrame(() => {
    const { t, result } = useSimStore.getState();
    const l = last.current;
    if (l.t === t && l.r === result && l.c === colorOf) return;
    l.t = t; l.r = result; l.c = colorOf;
    const n: Record<SiteKind, number> = { truck: 0, forklift: 0, small: 0, person: 0 };
    const d = dots.current;
    let nd = 0;
    for (const m of moversAt(t)) {
      if (m.scope !== 'site') continue; // hall traffic is drawn inside the building
      const c = colorOf.get(m.flowId) ?? '#64748b';
      const k = siteKindOf(m.mover);
      const mesh = refs.current[k];
      if (!mesh || n[k] >= CAP[k]) continue;
      Q.setFromAxisAngle(UP, yawOfHeading(m.heading));
      mesh.setMatrixAt(n[k], M.compose(P.set(m.pos.x, 0, m.pos.y), Q, ONE));
      mesh.setColorAt(n[k]++, col.set(c));
      if (d && nd < DOTS) {
        d.setMatrixAt(nd, M.compose(P.set(m.pos.x, 0.085, m.pos.y), flat, S.set(DOT_D[k], DOT_D[k], 1)));
        d.setColorAt(nd++, col);
      }
    }
    if (d) {
      d.count = nd;
      d.instanceMatrix.needsUpdate = true;
      if (d.instanceColor) d.instanceColor.needsUpdate = true;
    }
    for (const k of KINDS) {
      const mesh = refs.current[k];
      if (!mesh) continue;
      mesh.count = n[k];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  });

  return (
    <group name="sim-site-movers">
      {KINDS.map(k => (
        <instancedMesh key={k} ref={m => { refs.current[k] = m; }} args={[siteMoverGeometry(k), mat, CAP[k]]} frustumCulled={false} raycast={none} />
      ))}
      <instancedMesh ref={dots} args={[dotGeo, dotMat, DOTS]} frustumCulled={false} renderOrder={5} raycast={none} />
    </group>
  );
}

function ConflictBlooms() {
  const ref = useRef<THREE.InstancedMesh>(null);
  const mat = useMemo(() => rippleMaterial(), []);
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    const ph = new Float32Array(BLOOMS);
    for (let i = 0; i < BLOOMS; i++) ph[i] = (i * 0.618) % 1;
    g.setAttribute('aPhase', new THREE.InstancedBufferAttribute(ph, 1));
    return g;
  }, []);

  useFrame(({ clock }) => {
    const mesh = ref.current;
    if (!mesh) return;
    const { t, playing } = useSimStore.getState();
    if (playing) mat.uniforms.uTime.value = clock.elapsedTime;
    const hits = conflictsAt(t);
    let n = 0;
    for (const h of hits) {
      if (n >= BLOOMS) break;
      mesh.setMatrixAt(n, M.compose(P.set(h.at.x, Y_BLOOM, h.at.y), flat, S.set(BLOOM_D, BLOOM_D, 1)));
      mesh.setColorAt(n++, col.set(h.severity === 'tight' ? '#f59e0b' : '#e11d48'));
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  return <instancedMesh ref={ref} args={[geo, mat, BLOOMS]} frustumCulled={false} renderOrder={7} raycast={none} />;
}

export default function SiteSim() {
  const project = useStore(s => s.project);
  const result = useSimStore(s => s.result);
  const raster = useMemo(() => siteRaster(project, result), [project, result]);
  return (
    <group name="sim-site">
      {raster && <Wear raster={raster} y={Y_WEAR} tone="site" />}
      <SiteMovers />
      <ConflictBlooms />
    </group>
  );
}
