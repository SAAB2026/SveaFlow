import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { useStore } from './core/store';
import Scene from './render/Scene';
import TopBar from './ui/TopBar';
import Toolbar from './ui/Toolbar';
import UndoRedo from './ui/UndoRedo';
import Inspector from './ui/Inspector';
import Catalog from './ui/Catalog';
import StartScreen from './ui/StartScreen';
import Assistant from './ui/Assistant';
import ImportPlan from './ui/ImportPlan';
import Proposals from './ui/Proposals';
import FlowPanel from './ui/FlowPanel';
import WalkHud from './ui/WalkHud';
import Breadcrumb from './ui/Breadcrumb';
import TemplateGallery from './ui/TemplateGallery';
import DayReel from './ui/DayReel';
import Jump from './ui/Jump';
import LensSwitch from './ui/LensSwitch';
import Earth from './nav/Earth';
import PlacePanel from './ui/PlacePanel';
import AltitudeRail from './nav/AltitudeRail';
import PresetGallery from './ui/PresetGallery';
import EnvPanel from './ui/EnvPanel';
import Safe from './ui/Safe';
import { useShortcuts } from './ui/useShortcuts';
import { useAutosave } from './services/useAutosave';

export default function App() {
  const theme = useStore(s => s.theme);
  const started = useStore(s => s.started);
  const toast = useStore(s => s.toast);
  const [nav, setNav] = useState(false);
  useShortcuts();
  useAutosave();
  return (
    <div className="app" data-theme={theme} data-nav={nav ? 'open' : undefined}>
      <div className="stage"><Scene /></div>
      {nav && <div className="nav-scrim" onClick={() => setNav(false)} aria-hidden />}
      <Catalog />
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
      <Safe name="Assistant"><Assistant /></Safe>
      <Safe name="ImportPlan"><ImportPlan /></Safe>
      <Safe name="TemplateGallery"><TemplateGallery /></Safe>
      <Safe name="PresetGallery"><PresetGallery /></Safe>
      <Safe name="Earth"><Earth /></Safe>
      <Safe name="PlacePanel"><PlacePanel /></Safe>
      <Safe name="AltitudeRail"><AltitudeRail /></Safe>
      <Safe name="DayReel"><DayReel /></Safe>
      <Safe name="LensSwitch"><LensSwitch /></Safe>
      <Safe name="EnvPanel"><EnvPanel /></Safe>
      <Safe name="Jump"><Jump /></Safe>
      {!started && <StartScreen />}
      {toast && <div className="toast" role="status" key={toast}>{toast}</div>}
    </div>
  );
}
