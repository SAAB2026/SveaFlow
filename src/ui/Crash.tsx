import { Component, type ReactNode } from 'react';

async function resetAndReload() {
  try { localStorage.clear(); } catch { /* ignore */ }
  try {
    const dbs = await indexedDB.databases?.();
    await Promise.all((dbs ?? [{ name: 'keyval-store' }]).map(d => d.name && new Promise(res => { const r = indexedDB.deleteDatabase(d.name!); r.onsuccess = r.onerror = r.onblocked = () => res(null); })));
  } catch { /* ignore */ }
  location.replace(location.pathname);
}

/** Last line of defence: if the planner cannot start, offer a clean restart instead of a blank page. */
export default class Crash extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error('SveaFlow could not start', error); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: '#f5f6f8', font: '14px Inter, system-ui, sans-serif', color: '#0f172a' }}>
        <div style={{ textAlign: 'center', maxWidth: 360, padding: 24 }}>
          <div style={{ fontSize: 20, fontWeight: 650, marginBottom: 8 }}>SveaFlow needs a fresh start</div>
          <div style={{ color: '#5b6a80', marginBottom: 18 }}>A saved layout from an earlier version could not be opened.</div>
          <button onClick={() => void resetAndReload()} style={{ height: 40, padding: '0 18px', borderRadius: 999, border: 0, background: '#0b5fff', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>Start fresh</button>
        </div>
      </div>
    );
  }
}
