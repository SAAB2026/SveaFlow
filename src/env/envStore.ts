import { create } from 'zustand';
import type { ClimateSummary, Project, SiteLocation } from '../core/types';
import { useStore } from '../core/store';
import { fetchClimate } from './climate';
import { solarNoon } from './sun';

// Environment view state: the clock the sun follows, the active overlay and the site's climate.
// The climate summary is written into project.site.location.climate so it travels with the project.

export type EnvOverlay = 'sun' | 'wind' | 'solar' | 'climate' | null;
export type EnvStatus = 'idle' | 'loading' | 'ready' | 'offline';

interface EnvState {
  /** Instant the sun is shown for, ms since epoch (UTC). */
  timeUtc: number;
  playing: boolean;
  /** Simulated hours per real second while playing. */
  speed: number;
  overlay: EnvOverlay;
  climate: ClimateSummary | null;
  status: EnvStatus;
  /** Why the last climate load failed ('offline', 'timeout', 'busy', ...), null when it did not. */
  reason: string | null;

  setTime: (t: number) => void;
  setPlaying: (playing: boolean) => void;
  setSpeed: (hoursPerSecond: number) => void;
  /** Advance the clock by a real-time step while playing (call from a frame loop). */
  advance: (dtSec: number) => void;
  setOverlay: (o: EnvOverlay) => void;
  toggleOverlay: (o: Exclude<EnvOverlay, null>) => void;
  /** Jump to solar noon of today at the location (or at local clock noon without one). */
  resetTime: (location?: Pick<SiteLocation, 'lon'> | null) => void;
  /** Load the climate for a location: stored summary first, then cache, then network. Never throws. */
  loadClimate: (location: SiteLocation, opts?: { force?: boolean }) => Promise<void>;
}

/** Today's solar noon at a longitude, or local clock noon when no location is known. */
export function defaultTime(location?: Pick<SiteLocation, 'lon'> | null): number {
  if (location && Number.isFinite(location.lon)) return solarNoon(location.lon, Date.now());
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  return d.getTime();
}

const HOUR_MS = 3600000;
let inflight: AbortController | null = null;

const sameSpot = (a: Pick<SiteLocation, 'lat' | 'lon'> | undefined, b: Pick<SiteLocation, 'lat' | 'lon'>) =>
  !!a && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6;

/** Write the summary into the project's site location, after any drag in progress has finished. */
function persistClimate(location: SiteLocation, climate: ClimateSummary, meta?: { timeZone?: string; elevationM?: number }) {
  // Fetched data, not an edit: it joins every history step at this spot and never becomes an undo step of its own.
  const attach = (p: Project): Project => {
    const cur = p.site.location;
    if (!cur || !sameSpot(cur, location) || cur.climate === climate) return p;   // elsewhere (the site moved): no stale data
    const next: SiteLocation = { ...cur, climate, timeZone: cur.timeZone ?? meta?.timeZone, elevationM: cur.elevationM ?? meta?.elevationM };
    return { ...p, site: { ...p.site, location: next } };
  };
  const write = () => useStore.getState().amend(attach);
  if (!useStore.getState().gestureBase) return write();
  const unsub = useStore.subscribe(st => {
    if (st.gestureBase) return;
    unsub();
    write();
  });
}

function initialTime(): number {
  try { return defaultTime(useStore.getState().project.site.location); } catch { return defaultTime(null); }
}

export const useEnvStore = create<EnvState>((set, get) => ({
  timeUtc: initialTime(),
  playing: false,
  speed: 1.5,
  overlay: null,
  climate: null,
  status: 'idle',
  reason: null,

  setTime: (t) => { if (Number.isFinite(t)) set({ timeUtc: t }); },
  setPlaying: (playing) => set({ playing }),
  setSpeed: (hoursPerSecond) => set({ speed: Math.max(0.05, Math.min(48, hoursPerSecond)) }),
  advance: (dtSec) => {
    const s = get();
    if (!s.playing || !(dtSec > 0)) return;
    set({ timeUtc: s.timeUtc + Math.min(dtSec, 0.25) * s.speed * HOUR_MS });
  },
  setOverlay: (overlay) => set({ overlay }),
  toggleOverlay: (o) => set({ overlay: get().overlay === o ? null : o }),
  resetTime: (location) => set({ timeUtc: defaultTime(location ?? useStore.getState().project.site.location) }),

  loadClimate: async (location, opts = {}) => {
    if (location.climate && !opts.force) {
      inflight?.abort();
      inflight = null;
      set({ climate: location.climate, status: 'ready', reason: null });
      return;
    }
    inflight?.abort();
    const ctl = new AbortController();
    inflight = ctl;
    set({ status: 'loading', reason: null });
    let res;
    try {
      res = await fetchClimate(location.lat, location.lon, { signal: ctl.signal, force: opts.force });
    } catch {
      res = { climate: null, reason: 'offline', cached: false };
    }
    if (inflight !== ctl) return;                    // a newer request took over
    inflight = null;
    if (res.climate) {
      set({ climate: res.climate, status: 'ready', reason: null });
      persistClimate(location, res.climate, res.meta);
    } else {
      const fallback = location.climate ?? null;
      set({ climate: fallback, status: fallback ? 'ready' : 'offline', reason: res.reason });
    }
  },
}));

// A site in a new place (moved, opened from a file, a preset or a template) starts from its own summary,
// so the previous place's wind and climate never show under the new name.
useStore.subscribe((s, prev) => {
  const a = s.project.site.location, b = prev.project.site.location;
  if (a === b || (a && b && sameSpot(a, b))) return;
  inflight?.abort();
  inflight = null;
  useEnvStore.setState({ climate: a?.climate ?? null, status: a?.climate ? 'ready' : 'idle', reason: null });
});
