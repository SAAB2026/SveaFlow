// Every visit opens with default settings (the project itself is kept by autosave, in IndexedDB).
// Imported first in main.tsx so it runs before any module reads its saved flags.

/** Kept across visits: the assistant access code and rendered thumbnails (a cache, not a setting). */
const KEEP = (k: string) => k === 'sveaflow.jarvis.unlock' || k.startsWith('sveaflow.thumb.');

export function clearSession(stores: Storage[] = [localStorage, sessionStorage]) {
  for (const store of stores) {
    try {
      const drop: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && k.startsWith('sveaflow') && !KEEP(k)) drop.push(k);
      }
      drop.forEach(k => store.removeItem(k));
    } catch { /* storage unavailable */ }
  }
}

clearSession();

// Coming back with the browser's back button restores the old page from memory; reload it so it starts like any other load.
if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
}
