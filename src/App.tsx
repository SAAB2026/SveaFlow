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
import Quests from './ui/Quests';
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
      <TopBar />
      <Toolbar />
      <UndoRedo />
      <Quests />
      <Inspector />
      <Proposals />
      <FlowPanel />
      <WalkHud />
      <Assistant />
      <ImportPlan />
      {!started && <StartScreen />}
      {toast && <div className="toast" role="status" key={toast}>{toast}</div>}
    </div>
  );
}
