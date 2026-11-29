import { lazy, Suspense } from 'react';
import { useStore } from '../core/store';
import Safe from '../ui/Safe';
import EnvLayer from './env/EnvLayer';
import SimLayer from './sim/SimLayer';
import LensDriver from './look/LensDriver';
import NavLayer from '../nav/NavLayer';
import LifeLayer from './life/LifeLayer';
import SiteDraw from './site/SiteDraw';
import BatchLayer from './batch/BatchLayer';
import { PilotCompanion } from '../jarvis/pilot';

// Layers only some views or buildings need load when first shown.
const HallEditLayer = lazy(() => import('./hall/HallEditLayer'));
const JigLayer = lazy(() => import('./jig/JigLayer'));
const LevelsLayer = lazy(() => import('./levels/LevelsLayer'));
const AirfieldLayer = lazy(() => import('./airfield/AirfieldLayer'));

// Mount points for independent world systems. Scene.tsx renders <WorldExtras/> inside the Canvas once;
// each layer decides for itself which view it draws in.
export default function WorldExtras() {
  const view = useStore(s => s.view);
  return (
    <>
      <Safe name="LensDriver"><LensDriver /></Safe>
      <Safe name="Batch"><BatchLayer /></Safe>
      <Safe name="NavLayer"><NavLayer /></Safe>
      <Safe name="SimLayer"><SimLayer /></Safe>
      {view !== 'world' && <Safe name="Life"><LifeLayer /></Safe>}
      {(view === 'plan' || view === 'orbit') && <Safe name="HallEdit"><Suspense fallback={null}><HallEditLayer /></Suspense></Safe>}
      {(view === 'plan' || view === 'orbit') && <Safe name="Jig"><Suspense fallback={null}><JigLayer /></Suspense></Safe>}
      {(view === 'plan' || view === 'orbit' || view === 'walk') && <Safe name="Levels"><Suspense fallback={null}><LevelsLayer /></Suspense></Safe>}
      {view === 'site' && <Safe name="Airfield"><Suspense fallback={null}><AirfieldLayer /></Suspense></Safe>}
      {view === 'site' && <Safe name="SiteDraw"><SiteDraw /></Safe>}
      {view === 'site' && <Safe name="Environment"><EnvLayer /></Safe>}
      <Safe name="Pilot"><PilotCompanion /></Safe>
    </>
  );
}
