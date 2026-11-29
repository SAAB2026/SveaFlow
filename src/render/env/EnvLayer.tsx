import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { useStore } from '../../core/store';
import { resolvedBuildings } from '../../core/site';
import { sunDirection } from '../../env/sun';
import { useEnvStore } from '../../env/envStore';
import { useSimStore } from '../../sim/simStore';
import { BuildingShadows, SunClock, SunLight, type V3 } from './SunClock';
import WindRose from './WindCompass';
import { GateWind, RoofGlow } from './Facades';
import MapGround from './MapGround';
import { smooth } from './geom';

// Environment layer for the site view: map ground, sun clock with lighting and shadows, wind compass,
// cold-wind rose and roof solar glow. Draws nothing until the site has a location.

export default function EnvLayer() {
  const project = useStore(s => s.project);
  const panelOpen = useStore(s => s.panel === 'env');
  const overlay = useEnvStore(s => s.overlay);
  const envT = useEnvStore(s => s.timeUtc);
  // While the day reel plays, the sun follows its clock (minutes from local midnight, rounded to 2 min so the
  // light only recomputes when the sun has visibly moved).
  const reelMin = useSimStore(s => (s.on ? Math.round(s.t / 2) * 2 : null));
  const stored = useEnvStore(s => s.climate);
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => useEnvStore.subscribe(() => invalidate()), [invalidate]);

  const loc = project.site.location;
  const { width: W, depth: D } = project.site;
  const buildings = useMemo(() => resolvedBuildings(project), [project]);
  const maxH = useMemo(() => buildings.reduce((m, b) => Math.max(m, b.doc.hall.height), 6), [buildings]);
  const centre = useMemo(() => new THREE.Vector3(W / 2, 0, D / 2), [W, D]);
  const climate = stored ?? loc?.climate ?? null;

  const lat = loc?.lat ?? 0, lon = loc?.lon ?? 0, north = loc?.northDeg ?? 0;
  // Local solar time to UTC: the site's longitude shifts noon by 4 minutes per degree.
  const t = reelMin === null ? envT : Math.floor(envT / 86_400_000) * 86_400_000 + (reelMin - lon * 4) * 60_000;
  const [dx, dy, dz] = loc ? sunDirection(lat, lon, t, north) : [0, 1, 0];
  // Stable identity per rounded direction so lighting and shadows only recompute when the sun has moved.
  const k = (v: number) => Math.round(v * 2000) / 2000;
  const dir = useMemo<V3>(() => [dx, dy, dz], [k(dx), k(dy), k(dz)]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!loc) return null;
  // An overlay keeps the live sun only while it has something to draw (wind, solar and climate need the summary).
  const live = panelOpen || reelMin !== null || overlay === 'sun' || (overlay !== null && !!climate);
  const span = Math.max(W, D);
  const arcR = Math.max(40, span * 0.62);
  const roseR = Math.max(14, Math.min(60, Math.min(W, D) * 0.3));

  return (
    <group>
      <MapGround loc={loc} W={W} D={D} day={live ? smooth(-4, 6, Math.asin(Math.max(-1, Math.min(1, dir[1]))) * 180 / Math.PI) : 1} />
      {live && <SunLight dir={dir} centre={centre} />}
      {live && <BuildingShadows buildings={buildings} dir={dir} />}
      {overlay === 'sun' && <SunClock loc={loc} t={t} centre={centre} R={arcR} />}
      {overlay === 'wind' && climate && (
        <>
          <WindRose climate={climate} northDeg={north} centre={centre} R={roseR} y={maxH + 14} />
          <GateWind buildings={buildings} climate={climate} northDeg={north} />
        </>
      )}
      {overlay === 'climate' && climate?.coldWindRose && <WindRose climate={climate} northDeg={north} centre={centre} R={roseR} y={maxH + 14} cold />}
      {overlay === 'solar' && climate && <RoofGlow buildings={buildings} climate={climate} />}
    </group>
  );
}
