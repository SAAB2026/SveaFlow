import { Undo2, Redo2, Waypoints, Upload, Sparkles, Moon, Sun, ScanLine, History } from 'lucide-react';
import { useStore } from '../core/store';
import type { ViewMode } from '../core/types';
import ExportMenu from './ExportMenu';

const views: { id: ViewMode; label: string; tip: string }[] = [
  { id: 'plan', label: 'Plan', tip: 'Plan view' },
  { id: 'orbit', label: '3D', tip: '3D view' },
  { id: 'walk', label: 'Walk', tip: 'Walk through the hall' },
];

function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="6" fill="var(--accent)" />
      <path d="M7 15.5 12 7l5 8.5" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12" cy="16" r="1.6" fill="#fff" />
    </svg>
  );
}

export default function TopBar() {
  const name = useStore(s => s.project.name);
  const view = useStore(s => s.view);
  const xray = useStore(s => s.xray);
  const showFlow = useStore(s => s.showFlow);
  const panel = useStore(s => s.panel);
  const theme = useStore(s => s.theme);
  const canUndo = useStore(s => s.past.length > 0);
  const canRedo = useStore(s => s.future.length > 0);
  const { apply, undo, redo, set } = useStore.getState();
  const flowOn = panel === 'flow' && showFlow;

  return (
    <header className="topbar panel">
      <div className="left">
        <div className="brand"><Logo /><span className="brand-text">SveaFlow</span></div>
        <input
          className="proj-name"
          aria-label="Project name"
          title="Rename project"
          key={name}
          defaultValue={name}
          onBlur={e => { const v = e.target.value.trim(); if (v && v !== name) apply({ t: 'rename', name: v }); else e.target.value = name; }}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = name; e.currentTarget.blur(); } }}
        />
      </div>

      <div className="seg" role="tablist" aria-label="View">
        {views.map(v => (
          <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? 'on' : ''} title={v.tip} onClick={() => set({ view: v.id })}>{v.label}</button>
        ))}
      </div>

      <div className="right">
        <button className="icon-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo} onClick={undo}><Undo2 size={16} /></button>
        <button className="icon-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!canRedo} onClick={redo}><Redo2 size={16} /></button>
        <span className="divider" />
        <button className={`icon-btn${xray ? ' active' : ''}`} title="X-ray: see through machines" aria-label="X-ray" aria-pressed={xray} onClick={() => set({ xray: !xray })}><ScanLine size={16} /></button>
        <button className={`icon-btn${flowOn ? ' active' : ''}`} title="Material flow" aria-label="Flow" aria-pressed={flowOn} onClick={() => set(flowOn ? { panel: 'none', showFlow: false } : { panel: 'flow', showFlow: true })}><Waypoints size={16} /></button>
        <button className={`btn${panel === 'proposals' ? ' active' : ''}`} title="Versions and proposals" aria-pressed={panel === 'proposals'} onClick={() => set({ panel: panel === 'proposals' ? 'none' : 'proposals' })}><History size={16} /><span className="label">Versions</span></button>
        <button className="btn" title="Import a plan or CAD file" onClick={() => set({ modal: 'import' })}><Upload size={16} /><span className="label">Import</span></button>
        <ExportMenu />
        <button className="btn primary" title="Ask the assistant (/)" onClick={() => set({ modal: 'assistant' })}><Sparkles size={16} /><span className="label">Ask</span><span className="kbd label" style={{ background: 'rgba(255,255,255,.2)', borderColor: 'transparent', color: '#fff' }}>/</span></button>
        <button className="icon-btn" title={theme === 'dark' ? 'Light theme' : 'Dark theme'} aria-label="Toggle theme" onClick={() => set({ theme: theme === 'dark' ? 'light' : 'dark' })}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>
      </div>
    </header>
  );
}
