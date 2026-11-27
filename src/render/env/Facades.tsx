import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { Building, ClimateSummary } from '../../core/types';
import { toSite } from '../../core/site';
import { bestGateSide, gateExposure, roofSolarYield, type Exposure, type FacadeSide, type SolarClass } from '../../env/exposure';
import { badgeTex, facades, fadeTex, glowTex, openingFrame, noRaycast, type Glyph } from './frame';
import { fanGeometry } from './geom';

// Building-level readings drawn in place: a categorical badge over every opening (cold-wind exposure),
// a green glow along the calmest facade for a new gate, and roofs tinted by their solar yield.

export const EXPOSURE_STYLE: Record<Exposure, { color: string; glyph: Glyph }> = {
  sheltered: { color: '#16a34a', glyph: 'check' },
  exposed: { color: '#f59e0b', glyph: 'half' },
  blasted: { color: '#e11d48', glyph: 'cross' },
};

export const SOLAR_COLOR: Record<SolarClass, string> = { low: '#93a4bd', good: '#fbbf24', great: '#fb7a1c' };

const SIDE_KEY: Record<FacadeSide, 'n' | 'e' | 's' | 'w'> = { top: 'n', right: 'e', bottom: 's', left: 'w' };

/** Wind overlay: exposure badges over openings and the best facade glowing green. */
export function GateWind({ buildings, climate, northDeg }: { buildings: Building[]; climate: ClimateSummary; northDeg: number }) {
  const data = useMemo(() => buildings.map(b => {
    const H = b.doc.hall.height;
    const badges = b.doc.hall.openings.flatMap(o => {
      const f = openingFrame(b, o.a, o.b);
      if (!f) return [];
      const ex = gateExposure(o, b, climate, northDeg);
      const y = Math.min(o.height, H - 0.6) + 1.4;
      return [{ id: o.id, ex, pos: [f.mid.x + f.out.x * 1.2, y, f.mid.y + f.out.y * 1.2] as [number, number, number] }];
    });
    const best = bestGateSide(b, climate, northDeg);
    const face = facades(b).find(f => f.key === SIDE_KEY[best.side])!;
    const len = Math.hypot(face.b.x - face.a.x, face.b.y - face.a.y);
    const mid = { x: (face.a.x + face.b.x) / 2 + face.out.x * 0.35, y: (face.a.y + face.b.y) / 2 + face.out.y * 0.35 };
    const yaw = Math.atan2(face.out.x, face.out.y); // plane normal (+Z) turned to face outward
    return { id: b.id, badges, glow: { mid, len, yaw, h: Math.max(3, H * 0.75) } };
  }), [buildings, climate, northDeg]);

  const glowMat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#22c55e', map: fadeTex(), transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false }), []);
  const stripMat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#16a34a', transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }), []);
  const plane = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  useEffect(() => () => { glowMat.dispose(); stripMat.dispose(); plane.dispose(); }, [glowMat, stripMat, plane]);

  return (
    <group>
      {data.map(d => (
        <group key={d.id}>
          <group position={[d.glow.mid.x, 0, d.glow.mid.y]} rotation={[0, d.glow.yaw, 0]}>
            <mesh geometry={plane} material={glowMat} position={[0, d.glow.h / 2 + 0.05, 0]} scale={[d.glow.len, d.glow.h, 1]} raycast={noRaycast} renderOrder={3} />
            <mesh geometry={plane} material={stripMat} position={[0, 0.06, 0.9]} rotation={[-Math.PI / 2, 0, 0]} scale={[d.glow.len, 1.2, 1]} raycast={noRaycast} />
          </group>
          {d.badges.map(bd => (
            <sprite key={bd.id} position={bd.pos} scale={[0.026, 0.026, 1]} raycast={noRaycast} renderOrder={10}>
              <spriteMaterial map={badgeTex(EXPOSURE_STYLE[bd.ex].color, EXPOSURE_STYLE[bd.ex].glyph)} sizeAttenuation={false} transparent depthTest={false} depthWrite={false} toneMapped={false} />
            </sprite>
          ))}
        </group>
      ))}
    </group>
  );
}

/** Solar overlay: roofs tinted by yield class with a soft glow and a small sun badge. */
export function RoofGlow({ buildings, climate }: { buildings: Building[]; climate: ClimateSummary }) {
  const data = useMemo(() => buildings.map(b => {
    const { width: W, depth: D, height: H } = b.doc.hall;
    const o = 0.45, pad = 1.6;
    const corners = (e: number) => [toSite(b, { x: -e, y: -e }), toSite(b, { x: W + e, y: -e }), toSite(b, { x: W + e, y: D + e }), toSite(b, { x: -e, y: D + e })];
    const y = H + 0.34;
    const centre = toSite(b, { x: W / 2, y: D / 2 });
    const cls = roofSolarYield(b, climate).class;
    return { id: b.id, cls, roof: fanGeometry([corners(o)], y), halo: fanGeometry([corners(o + pad)], y - 0.02), badge: [centre.x, H + 3.2, centre.y] as [number, number, number] };
  }), [buildings, climate]);
  useEffect(() => () => data.forEach(d => { d.roof.dispose(); d.halo.dispose(); }), [data]);

  const mats = useMemo(() => {
    const m = {} as Record<SolarClass, { roof: THREE.MeshBasicMaterial; halo: THREE.MeshBasicMaterial }>;
    (Object.keys(SOLAR_COLOR) as SolarClass[]).forEach(k => {
      m[k] = {
        roof: new THREE.MeshBasicMaterial({ color: SOLAR_COLOR[k], transparent: true, opacity: 0.62, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
        halo: new THREE.MeshBasicMaterial({ color: SOLAR_COLOR[k], transparent: true, opacity: 0.22, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending }),
      };
    });
    return m;
  }, []);
  useEffect(() => () => Object.values(mats).forEach(v => { v.roof.dispose(); v.halo.dispose(); }), [mats]);

  return (
    <group>
      {data.map(d => (
        <group key={d.id}>
          <mesh geometry={d.halo} material={mats[d.cls].halo} raycast={noRaycast} renderOrder={4} />
          <mesh geometry={d.roof} material={mats[d.cls].roof} raycast={noRaycast} renderOrder={5} />
          <sprite position={d.badge} scale={[0.032, 0.032, 1]} raycast={noRaycast} renderOrder={10}>
            <spriteMaterial map={badgeTex(SOLAR_COLOR[d.cls], 'sun')} sizeAttenuation={false} transparent depthTest={false} depthWrite={false} toneMapped={false} />
          </sprite>
          <sprite position={d.badge} scale={[14, 14, 1]} raycast={noRaycast}>
            <spriteMaterial map={glowTex()} color={SOLAR_COLOR[d.cls]} transparent opacity={0.35} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
          </sprite>
        </group>
      ))}
    </group>
  );
}
