import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import type { SiteLocation } from '../../core/types';
import { lonLatToSite, lonLatToTile, siteAnchor, tileBounds, tileSizeM, tileUrl } from '../../env/geo';
import { noRaycast, useMapState } from './frame';

// OpenStreetMap raster tiles laid under the compound at true scale. Loaded lazily, cached for the session,
// failures are silent (the lawn simply stays). Tiles are chosen at roughly 1-2 m per pixel, at most 16.

const cache = new Map<string, Promise<THREE.Texture | null>>();
const loader = new THREE.TextureLoader();
loader.setCrossOrigin('anonymous');

function loadTile(url: string): Promise<THREE.Texture | null> {
  let hit = cache.get(url);
  if (!hit) {
    hit = new Promise(resolve => {
      loader.load(url, t => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; resolve(t); }, undefined, () => resolve(null));
    });
    cache.set(url, hit);
  }
  return hit;
}

interface Tile { key: string; url: string; geo: THREE.BufferGeometry }

function planTiles(loc: SiteLocation, W: number, D: number): Tile[] {
  const anchor = siteAnchor({ width: W, depth: D });
  const half = Math.max(W, D) * 0.75 + 120; // compound plus a ring of context
  let z = 17;
  // ~1-2 m per pixel (256 px tiles), then step out until the area fits in 16 tiles.
  while (z > 12 && tileSizeM(loc.lat, z) / 256 < 1) z--;
  for (; z >= 12; z--) {
    const size = tileSizeM(loc.lat, z);
    const n = Math.ceil((2 * half) / size) + 1;
    if (n * n <= 16) break;
  }
  const c = lonLatToTile(loc.lon, loc.lat, z);
  const size = tileSizeM(loc.lat, z);
  const r = half / size;
  const x0 = Math.floor(c.x - r), x1 = Math.floor(c.x + r), y0 = Math.floor(c.y - r), y1 = Math.floor(c.y + r);
  const out: Tile[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (out.length >= 16) break;
    const b = tileBounds(x, y, z);
    const nw = lonLatToSite(b.west, b.north, loc, anchor), ne = lonLatToSite(b.east, b.north, loc, anchor);
    const sw = lonLatToSite(b.west, b.south, loc, anchor), se = lonLatToSite(b.east, b.south, loc, anchor);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([nw.x, 0, nw.y, sw.x, 0, sw.y, se.x, 0, se.y, ne.x, 0, ne.y], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 1, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    out.push({ key: `${z}/${x}/${y}`, url: tileUrl(x, y, z), geo: g });
  }
  return out;
}

export default function MapGround({ loc, W, D, day = 1 }: { loc: SiteLocation; W: number; D: number; day?: number }) {
  const scene = useThree(s => s.scene);
  const invalidate = useThree(s => s.invalidate);
  const setCount = useMapState(s => s.set);
  const tiles = useMemo(() => planTiles(loc, W, D), [loc.lat, loc.lon, loc.northDeg, W, D]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tex, setTex] = useState<Record<string, THREE.Texture>>({});

  useEffect(() => {
    let live = true;
    setTex({});
    tiles.forEach(t => loadTile(t.url).then(x => {
      if (!live || !x) return;
      setTex(m => ({ ...m, [t.key]: x }));
    }));
    return () => { live = false; tiles.forEach(t => t.geo.dispose()); };
  }, [tiles]);

  const loaded = Object.keys(tex).length;
  const mat = useMemo(() => new Map<string, THREE.MeshBasicMaterial>(), [tiles]);
  useEffect(() => () => mat.forEach(m => m.dispose()), [mat]);

  // Hide the compound lawn under the map while tiles are showing; put it back on the way out.
  useEffect(() => {
    setCount(loaded);
    if (!loaded) return;
    const hidden: THREE.Object3D[] = [];
    scene.traverse(o => {
      const m = o as THREE.Mesh;
      if (m.isMesh && o.userData?.siteGround && m.geometry?.type === 'PlaneGeometry' && o.visible) { o.visible = false; hidden.push(o); }
    });
    invalidate();
    return () => { hidden.forEach(o => { o.visible = true; }); invalidate(); };
  }, [loaded, scene, invalidate, setCount]);
  useEffect(() => () => setCount(0), [setCount]);

  // Dim the map with the daylight so night reads as night.
  const tint = useMemo(() => new THREE.Color('#ffffff').lerp(new THREE.Color('#4a5672'), 1 - Math.max(0, Math.min(1, day))), [day]);
  useEffect(() => { mat.forEach(m => m.color.copy(tint)); invalidate(); }, [tint, mat, loaded, invalidate]);

  return (
    <group position={[0, 0.002, 0]}>
      {tiles.map(t => {
        const map = tex[t.key];
        if (!map) return null;
        let m = mat.get(t.key);
        if (!m) {
          m = new THREE.MeshBasicMaterial({ map, color: tint, transparent: true, opacity: 0.32, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
          mat.set(t.key, m);
        }
        return <mesh key={t.key} geometry={t.geo} material={m} raycast={noRaycast} renderOrder={-1} />;
      })}
    </group>
  );
}
