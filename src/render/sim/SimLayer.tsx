import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { useStore } from '../../core/store';
import { useWorld } from '../scene/world';
import { hallRaster, simActive, useSimStore } from './bridge';
import Piles from './Piles';
import Halos from './Halos';
import Movers from './Movers';
import Wear from './Wear';
import SiteSim from './Site';

export { simActive } from './bridge';

// The simulated working day drawn into the stage. Mounted always; draws only while the day is on.
// Renders on demand: a frame per scrub or setting change, and every frame only while the day plays.

/** The sim store advances its own clock while playing; every change it makes asks for one frame. */
function Clock() {
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => useSimStore.subscribe(() => invalidate()), [invalidate]);
  return null;
}

function HallSim() {
  const project = useStore(s => s.project);
  const result = useSimStore(s => s.result);
  const raster = useMemo(() => hallRaster(project, result), [project, result]);
  return (
    <group name="sim-hall">
      {raster && <Wear raster={raster} y={0.006} tone="hall" />}
      <Halos />
      <Piles />
      <Movers />
    </group>
  );
}

export default function SimLayer() {
  const on = useSimStore(s => s.on);
  const world = useWorld(s => s.world);
  const view = useStore(s => s.view);
  const show = on && view !== 'world';
  useEffect(() => { simActive.on = show; return () => { simActive.on = false; }; }, [show]);
  return (
    <>
      <Clock />
      {show && (world === 'site' ? <SiteSim /> : <HallSim />)}
    </>
  );
}
