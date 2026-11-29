import { useStore } from '../core/store';
import Safe from '../ui/Safe';
import EnvLayer from './env/EnvLayer';
import SimLayer from './sim/SimLayer';
import AirfieldLayer from './airfield/AirfieldLayer';
import LensDriver from './look/LensDriver';
import NavLayer from '../nav/NavLayer';
import HallEditLayer from './hall/HallEditLayer';
import LifeLayer from './life/LifeLayer';
import JigLayer from './jig/JigLayer';
import SiteDraw from './site/SiteDraw';
import LevelsLayer from './levels/LevelsLayer';
import BatchLayer from './batch/BatchLayer';
import { PilotCompanion } from '../jarvis/pilot';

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
      {(view === 'plan' || view === 'orbit') && <Safe name="HallEdit"><HallEditLayer /></Safe>}
      {(view === 'plan' || view === 'orbit') && <Safe name="Jig"><JigLayer /></Safe>}
      {(view === 'plan' || view === 'orbit' || view === 'walk') && <Safe name="Levels"><LevelsLayer /></Safe>}
      {view === 'site' && <Safe name="Airfield"><AirfieldLayer /></Safe>}
      {view === 'site' && <Safe name="SiteDraw"><SiteDraw /></Safe>}
      {view === 'site' && <Safe name="Environment"><EnvLayer /></Safe>}
      <Safe name="Pilot"><PilotCompanion /></Safe>
    </>
  );
}
