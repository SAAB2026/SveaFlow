import { useStore } from './core/store';
import Scene from './render/Scene';
import TopBar from './ui/TopBar';
import Toolbar from './ui/Toolbar';
import StatusBar from './ui/StatusBar';
import Inspector from './ui/Inspector';
import Catalog from './ui/Catalog';
import StartScreen from './ui/StartScreen';
import Assistant from './ui/Assistant';
import ImportPlan from './ui/ImportPlan';
import Proposals from './ui/Proposals';
import FlowPanel from './ui/FlowPanel';
import WalkHud from './ui/WalkHud';
import StationCard from './ui/StationCard';
import { useShortcuts } from './ui/useShortcuts';
import { useAutosave } from './services/useAutosave';

export default function App() {
  const theme = useStore(s => s.theme);
  const started = useStore(s => s.started);
  const toast = useStore(s => s.toast);
  useShortcuts();
  useAutosave();
  return (
    <div className="app" data-theme={theme}>
      <div className="stage"><Scene /></div>
      <TopBar />
      <Catalog />
      <Toolbar />
      <Inspector />
      <Proposals />
      <FlowPanel />
      <StationCard />
      <WalkHud />
      <StatusBar />
      <Assistant />
      <ImportPlan />
      {!started && <StartScreen />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
