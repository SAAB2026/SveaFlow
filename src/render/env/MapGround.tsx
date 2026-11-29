import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import type { SiteLocation, Vec2 } from '../../core/types';
import { useStore } from '../../core/store';
import { MAP_TILE_JSON, lonLatToSite, lonLatToTile, siteAnchor, siteToLonLat, tileSizeM, tileToLonLat, tileUrl } from '../../env/geo';
import { readVectorTile, type Layer, type Props, type VectorTile } from '../../env/mvt';
import { noRaycast, useMapState } from './frame';

// The real surroundings under the compound at true scale: land cover, water, runways, buildings and roads from
// OpenStreetMap vector tiles, painted in the scene's own palette and never with names. Loaded lazily, cached
// for the session; failures are silent (the lawn simply stays).

const MAX_TILES = 9;
const PALETTE = {
  light: { land: '#ebebe8', green: '#dde6d3', water: '#c6d3df', paved: '#dcdcd8', building: '#d6d6d2', rail: '#c2c2be', road: '#ffffff' },
  dark: { land: '#2a2e35', green: '#2c3830', water: '#1d2633', paved: '#353a41', building: '#383c44', rail: '#4a4f57', road: '#4d535d' },
};
type Palette = typeof PALETTE.light;
const GREEN = new Set(['grass', 'wood', 'wetland']);
// Road and rail widths in metres by OpenMapTiles class.
const RAIL: Record<string, number> = { rail: 1.6, transit: 1.4 };
const ROAD: Record<string, number> = {
  path: 1.5, track: 2.5, service: 4, minor: 6, raceway: 6, busway: 6, tertiary: 8, secondary: 10, primary: 12, trunk: 14, motorway: 16,
};
const RUNWAY: Record<string, number> = { runway: 45, taxiway: 18 };

let template: Promise<string | null> | null = null;
const cache = new Map<string, Promise<VectorTile | null>>();

function loadTile(x: number, y: number, z: number): Promise<VectorTile | null> {
  template ??= fetch(MAP_TILE_JSON)
    .then(r => (r.ok ? r.json() : null))
    .then((j: { tiles?: string[] } | null) => j?.tiles?.[0] ?? null)
    .catch(() => null)
    .then(t => { if (!t) template = null; return t; });
  return template.then(t => {
    if (!t) return null;
    const url = tileUrl(t, x, y, z);
    let hit = cache.get(url);
    if (!hit) {
      hit = fetch(url)
        .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then(readVectorTile)
        .catch(() => { cache.delete(url); return null; });
      cache.set(url, hit);
    }
    return hit;
  });
}

interface Area { loc: SiteLocation; anchor: Vec2; x0: number; y0: number; size: number; z: number; cells: { x: number; y: number }[] }

/** A square of site ground (compound plus a ring of context) and the fewest-detail-lost tiles that cover it. */
function planArea(loc: SiteLocation, W: number, D: number): Area {
  const half = Math.max(W, D) * 0.75 + 120;
  const x0 = W / 2 - half, y0 = D / 2 - half, size = 2 * half;
  const anchor = siteAnchor({ width: W, depth: D });
  const corners = [[x0, y0], [x0 + size, y0], [x0, y0 + size], [x0 + size, y0 + size]].map(([x, y]) => siteToLonLat({ x, y }, loc, anchor));
  for (let z = 14; ; z--) {
    const t = corners.map(c => lonLatToTile(c.lon, c.lat, z));
    const tx0 = Math.floor(Math.min(...t.map(p => p.x))), tx1 = Math.floor(Math.max(...t.map(p => p.x)));
    const ty0 = Math.floor(Math.min(...t.map(p => p.y))), ty1 = Math.floor(Math.max(...t.map(p => p.y)));
    if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > MAX_TILES && z > 10) continue;
    const cells: { x: number; y: number }[] = [];
    for (let y = ty0; y <= ty1; y++) for (let x = tx0; x <= tx1; x++) cells.push({ x, y });
    return { loc, anchor, x0, y0, size, z, cells };
  }
}

function addPaths(ctx: CanvasRenderingContext2D, layer: Layer | undefined, type: number, pick: (props: Props) => boolean) {
  if (!layer) return;
  const s = 1 / layer.extent;
  for (const f of layer.features) {
    if (f.type !== type || !pick(f.props)) continue;
    for (const g of f.geom) {
      ctx.moveTo(g[0] * s, g[1] * s);
      for (let i = 2; i < g.length; i += 2) ctx.lineTo(g[i] * s, g[i + 1] * s);
    }
  }
}

/** Paints the decoded tiles onto a square canvas whose top-left is site point (x0, y0). */
function paint(canvas: HTMLCanvasElement, area: Area, data: (VectorTile | null)[], pal: Palette) {
  const { loc, anchor } = area, px = canvas.width, k = px / area.size;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = pal.land;
  ctx.fillRect(0, 0, px, px);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const toPx = (lon: number, lat: number) => { const p = lonLatToSite(lon, lat, loc, anchor); return [(p.x - area.x0) * k, (p.y - area.y0) * k]; };
  const tileM = tileSizeM(loc.lat, area.z);
  const fill = (colour: string, draw: () => void) => { ctx.beginPath(); draw(); ctx.fillStyle = colour; ctx.fill(); };
  const stroke = (colour: string, metres: number, draw: () => void) => { ctx.beginPath(); draw(); ctx.strokeStyle = colour; ctx.lineWidth = metres / tileM; ctx.stroke(); };
  const notTunnel = (p: Props) => p.brunnel !== 'tunnel';

  area.cells.forEach((c, i) => {
    const t = data[i];
    if (!t) return;
    // Tile unit square -> canvas pixels (Web Mercator is locally conformal, so one affine map per tile is exact enough).
    const ll = (u: number, v: number) => tileToLonLat(c.x + u, c.y + v, area.z);
    const o = toPx(ll(0, 0).lon, ll(0, 0).lat), ex = toPx(ll(1, 0).lon, ll(1, 0).lat), ey = toPx(ll(0, 1).lon, ll(0, 1).lat);
    ctx.save();
    ctx.setTransform(ex[0] - o[0], ex[1] - o[1], ey[0] - o[0], ey[1] - o[1], o[0], o[1]);
    ctx.beginPath(); ctx.rect(0, 0, 1, 1); ctx.clip();
    fill(pal.green, () => { addPaths(ctx, t.landcover, 3, p => GREEN.has(String(p.class))); addPaths(ctx, t.park, 3, () => true); });
    fill(pal.water, () => addPaths(ctx, t.water, 3, notTunnel));
    for (const [cls, w] of [['stream', 2], ['canal', 6], ['river', 8]] as const) stroke(pal.water, w, () => addPaths(ctx, t.waterway, 2, p => p.class === cls && notTunnel(p)));
    fill(pal.paved, () => addPaths(ctx, t.aeroway, 3, p => p.class === 'runway' || p.class === 'taxiway' || p.class === 'apron'));
    for (const [cls, w] of Object.entries(RUNWAY)) stroke(pal.paved, w, () => addPaths(ctx, t.aeroway, 2, p => p.class === cls));
    fill(pal.building, () => addPaths(ctx, t.building, 3, () => true));
    for (const [cls, w] of Object.entries(RAIL)) stroke(pal.rail, w, () => addPaths(ctx, t.transportation, 2, p => p.class === cls && notTunnel(p)));
    for (const [cls, w] of Object.entries(ROAD)) stroke(pal.road, w, () => addPaths(ctx, t.transportation, 2, p => p.class === cls && notTunnel(p)));
    ctx.restore();
  });

  // Fade the square's edge into the meadow.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const g = ctx.createRadialGradient(px / 2, px / 2, px * 0.42, px / 2, px / 2, px / 2);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, px, px);
}

export default function MapGround({ loc, W, D, day = 1 }: { loc: SiteLocation; W: number; D: number; day?: number }) {
  const scene = useThree(s => s.scene);
  const invalidate = useThree(s => s.invalidate);
  const setCount = useMapState(s => s.set);
  const dark = useStore(s => s.theme === 'dark');
  const area = useMemo(() => planArea(loc, W, D), [loc.lat, loc.lon, loc.northDeg, W, D]); // eslint-disable-line react-hooks/exhaustive-deps
  const [data, setData] = useState<{ area: Area; tiles: (VectorTile | null)[] } | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    Promise.all(area.cells.map(c => loadTile(c.x, c.y, area.z))).then(t => { if (live && t.some(Boolean)) setData({ area, tiles: t }); });
    return () => { live = false; };
  }, [area]);

  const tex = useMemo(() => {
    if (!data) return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = data.area.size > 1024 ? 2048 : 1024;
    paint(canvas, data.area, data.tiles, dark ? PALETTE.dark : PALETTE.light);
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }, [data, dark]);
  useEffect(() => () => tex?.dispose(), [tex]);

  const geo = useMemo(() => new THREE.PlaneGeometry(area.size, area.size).rotateX(-Math.PI / 2), [area]);
  useEffect(() => () => geo.dispose(), [geo]);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0.32, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }), []);
  useEffect(() => () => mat.dispose(), [mat]);

  // Hide the compound lawn under the map while it is showing; put it back on the way out.
  const current = data?.area === area ? data : null;
  const shown = current ? current.tiles.filter(Boolean).length : 0;
  useEffect(() => {
    setCount(shown);
    if (!shown) return;
    const hidden: THREE.Object3D[] = [];
    scene.traverse(o => {
      const m = o as THREE.Mesh;
      if (m.isMesh && o.userData?.siteGround && m.geometry?.type === 'PlaneGeometry' && o.visible) { o.visible = false; hidden.push(o); }
    });
    invalidate();
    return () => { hidden.forEach(o => { o.visible = true; }); invalidate(); };
  }, [shown, scene, invalidate, setCount]);
  useEffect(() => () => setCount(0), [setCount]);

  // Dim the map with the daylight so night reads as night.
  const tint = useMemo(() => new THREE.Color('#ffffff').lerp(new THREE.Color('#4a5672'), 1 - Math.max(0, Math.min(1, day))), [day]);
  useEffect(() => { mat.map = tex; mat.color.copy(tint); mat.needsUpdate = true; invalidate(); }, [tex, tint, mat, invalidate]);

  if (!tex || !current) return null;
  return <mesh geometry={geo} material={mat} position={[area.x0 + area.size / 2, 0.002, area.y0 + area.size / 2]} raycast={noRaycast} renderOrder={-1} />;
}
