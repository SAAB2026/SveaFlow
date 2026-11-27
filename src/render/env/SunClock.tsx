import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import type { Building, SiteLocation } from '../../core/types';
import { buildingFootprint } from '../../core/site';
import { compassToSite } from '../../env/geo';
import { solsticeNoon, sunDirection, sunPath } from '../../env/sun';
import { useStore } from '../../core/store';
import { aboveRuns, fanGeometry, hull, lerpColor, smooth, tube } from './geom';
import { glowTex, letterTex, localMidnight, noRaycast } from './frame';

// Sun clock: today's sun path as a glowing arc over the compound, the sun at the chosen time, midsummer and
// midwinter ghost arcs, sun-driven scene lighting and cheap projected building shadows.

const RAD = Math.PI / 180;

export type V3 = [number, number, number];

function dirOf(elevationDeg: number, azimuthDeg: number, northDeg: number): THREE.Vector3 {
  const el = elevationDeg * RAD, az = azimuthDeg * RAD, h = Math.cos(el);
  const v = compassToSite(h * Math.sin(az), h * Math.cos(az), northDeg);
  return new THREE.Vector3(v.x, Math.sin(el), v.y);
}

function pathPoints(loc: SiteLocation, t: number, centre: THREE.Vector3, R: number): THREE.Vector3[] {
  const pts = sunPath(loc.lat, loc.lon, t).map(s => dirOf(s.elevationDeg, s.azimuthDeg, loc.northDeg ?? 0).multiplyScalar(R).add(centre));
  // Close the loop through solar midnight so arcs that cross it (midnight sun) stay continuous.
  if (pts.length) pts.push(pts[0].clone());
  return pts;
}

function arcGeos(points: THREE.Vector3[], centreY: number, radius: number): THREE.BufferGeometry[] {
  return aboveRuns(points, centreY - 0.01).map(r => tube(r, radius)).filter((g): g is THREE.BufferGeometry => !!g);
}

function useDisposeAll(geos: THREE.BufferGeometry[]) {
  useEffect(() => () => geos.forEach(g => g.dispose()), [geos]);
}

/** Glowing arcs and the sun sphere. */
export function SunClock({ loc, t, centre, R }: { loc: SiteLocation; t: number; centre: THREE.Vector3; R: number }) {
  const dayKey = localMidnight(t, loc.timeZone, loc.lon);
  const year = new Date(t).getUTCFullYear();
  const cx = centre.x, cy = centre.y, cz = centre.z;
  const today = useMemo(() => pathPoints(loc, t, centre, R), [loc.lat, loc.lon, loc.northDeg, dayKey, cx, cy, cz, R]); // eslint-disable-line react-hooks/exhaustive-deps
  const summer = useMemo(() => pathPoints(loc, solsticeNoon(loc.lon, year, 'june'), centre, R), [loc.lat, loc.lon, loc.northDeg, year, cx, cy, cz, R]); // eslint-disable-line react-hooks/exhaustive-deps
  const winter = useMemo(() => pathPoints(loc, solsticeNoon(loc.lon, year, 'december'), centre, R), [loc.lat, loc.lon, loc.northDeg, year, cx, cy, cz, R]); // eslint-disable-line react-hooks/exhaustive-deps

  const core = useMemo(() => arcGeos(today, cy, R * 0.006), [today, cy, R]);
  const halo = useMemo(() => arcGeos(today, cy, R * 0.02), [today, cy, R]);
  const ghosts = useMemo(() => [...arcGeos(summer, cy, R * 0.004), ...arcGeos(winter, cy, R * 0.004)], [summer, winter, cy, R]);
  useDisposeAll(core); useDisposeAll(halo); useDisposeAll(ghosts);

  // Hour beads along today's arc, on the full local hours.
  const beads = useMemo(() => {
    const m0 = localMidnight(t, loc.timeZone, loc.lon);
    const out: THREE.Vector3[] = [];
    for (let h = 0; h < 24; h++) {
      const [x, y, z] = sunDirection(loc.lat, loc.lon, m0 + h * 3600e3, loc.northDeg ?? 0);
      if (y > 0.005) out.push(new THREE.Vector3(x, y, z).multiplyScalar(R).add(centre));
    }
    return out;
  }, [loc.lat, loc.lon, loc.northDeg, loc.timeZone, dayKey, cx, cy, cz, R]); // eslint-disable-line react-hooks/exhaustive-deps

  const [sx, sy, sz] = sunDirection(loc.lat, loc.lon, t, loc.northDeg ?? 0);
  const up = sy > -0.02;
  const sunPos: V3 = [cx + sx * R, cy + Math.max(sy, 0) * R, cz + sz * R];

  const mats = useMemo(() => ({
    core: new THREE.MeshBasicMaterial({ color: '#ffd27a', transparent: true, opacity: 0.85, toneMapped: false, depthWrite: false }),
    halo: new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.16, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending }),
    ghost: new THREE.MeshBasicMaterial({ color: '#94a3b8', transparent: true, opacity: 0.32, toneMapped: false, depthWrite: false }),
    bead: new THREE.MeshBasicMaterial({ color: '#fff4dc', toneMapped: false }),
    sun: new THREE.MeshBasicMaterial({ color: '#fff1c1', toneMapped: false }),
    ring: new THREE.MeshBasicMaterial({ color: '#f59e0b', transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }),
  }), []);
  useEffect(() => () => Object.values(mats).forEach(m => m.dispose()), [mats]);
  const beadGeo = useMemo(() => new THREE.SphereGeometry(R * 0.011, 10, 8), [R]);
  const sunGeo = useMemo(() => new THREE.SphereGeometry(R * 0.045, 24, 16), [R]);
  const ringGeo = useMemo(() => new THREE.RingGeometry(R * 0.995, R * 1.005, 96).rotateX(-Math.PI / 2), [R]);
  useEffect(() => () => { beadGeo.dispose(); sunGeo.dispose(); ringGeo.dispose(); }, [beadGeo, sunGeo, ringGeo]);

  const north = compassToSite(0, 1, loc.northDeg ?? 0);
  const letters: [string, number, number][] = [['N', north.x, north.y], ['E', -north.y, north.x], ['S', -north.x, -north.y], ['W', north.y, -north.x]];

  return (
    <group>
      {ghosts.map((g, i) => <mesh key={`g${i}`} geometry={g} material={mats.ghost} raycast={noRaycast} />)}
      {halo.map((g, i) => <mesh key={`h${i}`} geometry={g} material={mats.halo} raycast={noRaycast} />)}
      {core.map((g, i) => <mesh key={`c${i}`} geometry={g} material={mats.core} raycast={noRaycast} />)}
      {beads.map((p, i) => <mesh key={`b${i}`} geometry={beadGeo} material={mats.bead} position={p} raycast={noRaycast} />)}
      <mesh geometry={ringGeo} material={mats.ring} position={[cx, 0.06, cz]} raycast={noRaycast} />
      {letters.map(([ch, x, y]) => (
        <sprite key={ch} position={[cx + x * R * 1.06, 1.2, cz + y * R * 1.06]} scale={[R * 0.06, R * 0.06, 1]} raycast={noRaycast}>
          <spriteMaterial map={letterTex(ch)} transparent depthWrite={false} toneMapped={false} />
        </sprite>
      ))}
      {up && (
        <group position={sunPos}>
          <mesh geometry={sunGeo} material={mats.sun} raycast={noRaycast} />
          <sprite scale={[R * 0.42, R * 0.42, 1]} raycast={noRaycast}>
            <spriteMaterial map={glowTex()} color="#ffbf5a" transparent opacity={0.85} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
          </sprite>
        </group>
      )}
    </group>
  );
}

/** Ground shadows: footprint extruded away from the sun by height / tan(elevation), as one merged mesh. */
export function BuildingShadows({ buildings, dir }: { buildings: Building[]; dir: V3 }) {
  const [dx, dy, dz] = dir;
  const elev = Math.asin(Math.max(-1, Math.min(1, dy))) / RAD;
  const key = buildings.map(b => `${b.id}:${b.origin.x},${b.origin.y},${b.rotation}:${b.doc.hall.width}x${b.doc.hall.depth}x${b.doc.hall.height}`).join('|');
  const geo = useMemo(() => {
    if (elev < 1.5) return null;
    const polys = buildings.map(b => {
      const base = buildingFootprint(b);
      const h = b.doc.hall.height + 0.3;
      // Clamp very long low-sun shadows to 8 × height (they fade out anyway).
      const len = Math.min(h / Math.tan(elev * RAD), h * 8);
      const flat = Math.hypot(dx, dz) || 1;
      const ox = (-dx / flat) * len, oy = (-dz / flat) * len;
      return hull([...base, ...base.map(p => ({ x: p.x + ox, y: p.y + oy }))]);
    });
    return fanGeometry(polys, 0.045);
  }, [key, dx, dz, elev >= 1.5 ? Math.round(elev * 20) : -1]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => geo?.dispose(), [geo]);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#0b1220', transparent: true, opacity: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), []);
  useEffect(() => () => mat.dispose(), [mat]);
  mat.opacity = 0.3 * smooth(1.5, 9, elev);
  if (!geo) return null;
  return <mesh geometry={geo} material={mat} raycast={noRaycast} renderOrder={2} />;
}

interface Saved {
  key: THREE.DirectionalLight | null; own: boolean; keyI: number; keyC: THREE.Color;
  hemi: THREE.HemisphereLight | null; hemiI: number; hemiSky: THREE.Color; hemiGround: THREE.Color;
  exposure: number; envI: number; dark: boolean | null;
}

/** Drives the scene's key light, sky light and exposure from the sun; restores them on unmount. */
export function SunLight({ dir, centre }: { dir: V3; centre: THREE.Vector3 }) {
  const scene = useThree(s => s.scene);
  const gl = useThree(s => s.gl);
  const invalidate = useThree(s => s.invalidate);
  const dark = useStore(s => s.theme === 'dark');
  const moon = useRef<THREE.AmbientLight>(null);
  const saved = useRef<Saved | null>(null);

  useEffect(() => {
    let s = saved.current;
    const stale = !s || !s.key?.parent || (s.hemi && !s.hemi.parent) || s.dark !== dark;
    if (stale) {
      if (s?.own && s.key) s.key.parent?.remove(s.key);
      let key: THREE.DirectionalLight | null = null, hemi: THREE.HemisphereLight | null = null;
      scene.traverse(o => {
        if (!key && (o as THREE.DirectionalLight).isDirectionalLight) key = o as THREE.DirectionalLight;
        if (!hemi && (o as THREE.HemisphereLight).isHemisphereLight) hemi = o as THREE.HemisphereLight;
      });
      let own = false;
      if (!key) { key = new THREE.DirectionalLight('#ffffff', 2.2); scene.add(key); own = true; }
      const k = key as THREE.DirectionalLight, hm = hemi as THREE.HemisphereLight | null;
      s = saved.current = {
        key: k, own, keyI: k.intensity, keyC: k.color.clone(),
        hemi: hm, hemiI: hm?.intensity ?? 0, hemiSky: hm?.color.clone() ?? new THREE.Color(), hemiGround: hm?.groundColor.clone() ?? new THREE.Color(),
        exposure: gl.toneMappingExposure, envI: scene.environmentIntensity, dark,
      };
    }
    const sv = s!;
    const [x, y, z] = dir;
    const elev = Math.asin(Math.max(-1, Math.min(1, y))) / RAD;
    const day = smooth(-4, 6, elev);           // 0 at night, 1 in daylight
    const high = smooth(2, 35, elev);          // warm near the horizon, white overhead
    const k = sv.key!;
    k.position.set(centre.x + x * 300, Math.max(y, 0.02) * 300, centre.z + z * 300);
    k.target.position.set(centre.x, 0, centre.z);
    k.target.updateMatrixWorld();
    k.intensity = sv.keyI * smooth(-0.8, 4, elev) * (0.55 + 0.45 * high);
    k.color.copy(lerpColor('#ff9a4d', '#fff0dc', high)).lerp(sv.keyC, high * 0.5);
    if (sv.hemi) {
      sv.hemi.intensity = sv.hemiI * (0.3 + 0.7 * day);
      sv.hemi.color.copy(sv.hemiSky).lerp(new THREE.Color('#8ea5dd'), 1 - day);
      sv.hemi.groundColor.copy(sv.hemiGround).lerp(new THREE.Color('#2a3348'), (1 - day) * 0.6);
    }
    gl.toneMappingExposure = sv.exposure * (0.62 + 0.38 * day);
    scene.environmentIntensity = sv.envI * (0.3 + 0.7 * day);
    if (moon.current) moon.current.intensity = (1 - day) * 0.3;
    invalidate();
  }, [dir, centre, dark, scene, gl, invalidate]);

  useEffect(() => () => {
    const sv = saved.current;
    if (!sv) return;
    if (sv.own && sv.key) sv.key.parent?.remove(sv.key);
    else if (sv.key) { sv.key.intensity = sv.keyI; sv.key.color.copy(sv.keyC); }
    if (sv.hemi) { sv.hemi.intensity = sv.hemiI; sv.hemi.color.copy(sv.hemiSky); sv.hemi.groundColor.copy(sv.hemiGround); }
    gl.toneMappingExposure = sv.exposure;
    scene.environmentIntensity = sv.envI;
    saved.current = null;
    invalidate();
  }, [gl, scene, invalidate]);

  return <ambientLight ref={moon} color="#9db4ff" intensity={0} />;
}
