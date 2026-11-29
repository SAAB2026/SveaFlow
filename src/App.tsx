import { Suspense, lazy, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { useStore } from './core/store';
import Scene from './render/Scene';
import TopBar from './ui/TopBar';
import Toolbar from './ui/Toolbar';
import UndoRedo from './ui/UndoRedo';
import Inspector from './ui/Inspector';
import Catalog from './ui/Catalog';
import StartScreen from './ui/StartScreen';
import Proposals from './ui/Proposals';
import FlowPanel from './ui/FlowPanel';
import WalkHud from './ui/WalkHud';
import Breadcrumb from './ui/Breadcrumb';
import DayReel from './ui/DayReel';
import WeatherChip from './ui/WeatherChip';
import LensSwitch from './ui/LensSwitch';
import LevelBar from './ui/LevelBar';
import AltitudeRail from './nav/AltitudeRail';
import Safe from './ui/Safe';
import HallEditor from './ui/HallEditor';
import HistoryStrip from './ui/HistoryStrip';
import VRButton from './ui/VRButton';
import JigFocus from './ui/JigFocus';
import Coach from './ui/Coach';
import Insights from './ui/Insights';
import ViewCube from './ui/ViewCube';
import MiniMap from './ui/MiniMap';
import UndoToast from './ui/UndoToast';
import SiteTools from './ui/SiteTools';
import HelpSheet from './ui/HelpSheet';
import BuildingCard from './ui/BuildingCard';
import { useShortcuts } from './ui/useShortcuts';
import { useShareLink } from './services/useShareLink';
import PresetHint from './ui/PresetHint';
const ImportPlan = lazy(() => import('./ui/ImportPlan'));
const PresetGallery = lazy(() => import('./ui/PresetGallery'));
const TemplateGallery = lazy(() => import('./ui/TemplateGallery'));
const Earth = lazy(() => import('./nav/Earth'));
const PlacePanel = lazy(() => import('./ui/PlacePanel'));
const Jump = lazy(() => import('./ui/Jump'));
const EnvPanel = lazy(() => import('./ui/EnvPanel'));
const Assistant = lazy(() => import('./ui/Assistant'));
const JarvisPanel = lazy(() => import('./jarvis/ui/JarvisPanel'));

export default function App() {
  const theme = useStore(s => s.theme);
  const started = useStore(s => s.started);
  const toast = useStore(s => s.toast);
  const [nav, setNav] = useState(false);
  const [rail, setRail] = useState(true);
  useShortcuts();
  useShareLink();
  return (
    <div className="app" data-theme={theme} data-nav={nav ? 'open' : undefined} data-rail={rail ? undefined : 'closed'}>
      <div className="stage"><Safe name="Scene"><Scene /></Safe></div>
      {nav && <div className="nav-scrim" onClick={() => setNav(false)} aria-hidden />}
      <Catalog rail={rail} onRail={() => setRail(r => !r)} />
      <button className="nav-toggle icon-btn float" aria-label={nav ? 'Close library' : 'Open library'} aria-expanded={nav} onClick={() => setNav(n => !n)}>
        {nav ? <X size={18} aria-hidden /> : <Menu size={18} aria-hidden />}
      </button>
      <Safe name="Breadcrumb"><Breadcrumb /></Safe>
      <TopBar />
      <Toolbar />
      <UndoRedo />
      <Safe name="Inspector"><Inspector /></Safe>
      <Safe name="Proposals"><Proposals /></Safe>
      <Safe name="FlowPanel"><FlowPanel /></Safe>
      <Safe name="WalkHud"><WalkHud /></Safe>
      <Safe name="Assistant"><Suspense fallback={null}><Assistant /></Suspense></Safe>
      <Safe name="ImportPlan"><Suspense fallback={null}><ImportPlan /></Suspense></Safe>
      <Safe name="TemplateGallery"><Suspense fallback={null}><TemplateGallery /></Suspense></Safe>
      <Safe name="PresetGallery"><Suspense fallback={null}><PresetGallery /></Suspense></Safe>
      <Safe name="Earth"><Suspense fallback={null}><Earth /></Suspense></Safe>
      <Safe name="PlacePanel"><Suspense fallback={null}><PlacePanel /></Suspense></Safe>
      <Safe name="AltitudeRail"><AltitudeRail /></Safe>
      <Safe name="DayReel"><DayReel /></Safe>
      <Safe name="WeatherChip"><WeatherChip /></Safe>
      <Safe name="LensSwitch"><LensSwitch /></Safe>
      <Safe name="LevelBar"><LevelBar /></Safe>
      <Safe name="EnvPanel"><Suspense fallback={null}><EnvPanel /></Suspense></Safe>
      <Safe name="HallEditor"><HallEditor /></Safe>
      <Safe name="HistoryStrip"><HistoryStrip /></Safe>
      <Safe name="VRButton"><VRButton /></Safe>
      <Safe name="JigFocus"><JigFocus /></Safe>
      <Safe name="Coach"><Coach /></Safe>
      <Safe name="PresetHint"><PresetHint /></Safe>
      <Safe name="Insights"><Insights /></Safe>
      <Safe name="ViewCube"><ViewCube /></Safe>
      <Safe name="MiniMap"><MiniMap /></Safe>
      <Safe name="Jarvis"><Suspense fallback={null}><JarvisPanel /></Suspense></Safe>
      <Safe name="UndoToast"><UndoToast /></Safe>
      <Safe name="SiteTools"><SiteTools /></Safe>
      <Safe name="HelpSheet"><HelpSheet /></Safe>
      <Safe name="BuildingCard"><BuildingCard /></Safe>
      <Safe name="Jump"><Suspense fallback={null}><Jump /></Suspense></Safe>
      {!started && <StartScreen />}
      {toast && <div className="toast" role="status" key={toast}>{toast}</div>}
    </div>
  );
}
