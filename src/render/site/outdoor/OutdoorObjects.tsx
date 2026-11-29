import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { AssetDef, SiteObject } from '../../../core/types';
import { useStore } from '../../../core/store';
import { outdoorAsset } from '../../../outdoor/assets';
import { blobTex, noRaycast } from '../util';
import { OBJECT_Y, modelOf, partsOf, placeMatrix, shadowMatrix, type Part } from './models';

// Outdoor objects as instanced meshes: one draw per model part for every group that looks the same (asset, size,
// colour, highlight), plus one draw for all the soft contact shadows. Picking is done on the data, not the meshes.

const FALLBACK = '#94a3b8';
const BASE = { ghost: false, xray: false, selected: false, hovered: false };

function Inst({ part, mats }: { part: Part; mats: THREE.Matrix4[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  // A new geometry or material makes a new mesh, which needs its matrices again.
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    mats.forEach((x, i) => m.setMatrixAt(i, x));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [mats, part[0], part[1]]);
  if (!mats.length) return null;
  return <instancedMesh key={mats.length} ref={ref} args={[part[0], part[1], mats.length]} raycast={noRaycast} />;
}

interface Group { parts: Part[]; mats: THREE.Matrix4[] }

/** Draw objects; `lift` raises them (carried), `ghost` draws the placement preview. */
export function ObjectSet({ objects, library, look = 'n', lift = 0 }: { objects: SiteObject[]; library: AssetDef[]; look?: 'n' | 's' | 'h' | 'g'; lift?: number }) {
  const groups = useMemo(() => {
    const out = new Map<string, Group>();
    const tint = { ...BASE, ghost: look === 'g', selected: look === 's', hovered: look === 'h' };
    for (const o of objects) {
      const a = outdoorAsset(o.assetId, library);
      const color = o.color ?? a?.color ?? FALLBACK;
      const key = `${o.assetId}|${o.size.w}|${o.size.d}|${o.size.h}|${color}`;
      let g = out.get(key);
      if (!g) out.set(key, (g = { parts: partsOf(modelOf(a, o.assetId, o.size), color, tint), mats: [] }));
      g.mats.push(placeMatrix(o, OBJECT_Y + lift));
    }
    return [...out.values()];
  }, [objects, library, look, lift]);
  return <>{groups.map((g, i) => g.parts.map((p, k) => <Inst key={`${i}:${k}`} part={p} mats={g.mats} />))}</>;
}

/** Every outdoor object on the site, minus the ones in hand. */
export default function OutdoorObjects({ hidden }: { hidden: ReadonlySet<string> }) {
  const objects = useStore(s => s.project.site.objects);
  const library = useStore(s => s.project.library);
  const selection = useStore(s => s.selection);
  const hover = useStore(s => s.hover);
  const dark = useStore(s => s.theme === 'dark');

  const sets = useMemo(() => {
    const sel = new Set(selection.filter(k => k.startsWith('o:')).map(k => k.slice(2)));
    const hov = hover?.startsWith('o:') ? hover.slice(2) : null;
    const n: SiteObject[] = [], s: SiteObject[] = [], h: SiteObject[] = [];
    for (const o of objects ?? []) {
      if (hidden.has(o.id)) continue;
      (sel.has(o.id) ? s : o.id === hov ? h : n).push(o);
    }
    return { n, s, h, shadows: [...n, ...s, ...h].map(o => shadowMatrix(o, 0.09)) };
  }, [objects, selection, hover, hidden]);

  const blob = useMemo(() => ({
    geo: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    mat: new THREE.MeshBasicMaterial({
      color: '#0b1220', map: blobTex(), transparent: true, opacity: dark ? 0.35 : 0.26, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
    }),
  }), [dark]);
  useEffect(() => () => { blob.geo.dispose(); blob.mat.dispose(); }, [blob]);

  return (
    <group name="outdoor-objects">
      <Inst part={[blob.geo, blob.mat]} mats={sets.shadows} />
      <ObjectSet objects={sets.n} library={library} />
      <ObjectSet objects={sets.s} library={library} look="s" />
      <ObjectSet objects={sets.h} library={library} look="h" />
    </group>
  );
}
