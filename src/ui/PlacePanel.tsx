import { useRef, useState, type FormEvent } from 'react';
import { create } from 'zustand';
import { Compass, LoaderCircle, MapPin, Search, X } from 'lucide-react';
import { useStore } from '../core/store';
import type { SiteLocation } from '../core/types';
import { geocodeDetailed, parseLatLon, type GeoResult } from '../env/geo';
import { useEnvStore } from '../env/envStore';
import s from './PlacePanel.module.css';

// World level: choose where on Earth the site sits and which way is north.

export interface Place { lat: number; lon: number; name: string }
export interface Draft extends Place { northDeg: number }
export interface PresetPin extends Place { id: string }

interface PlaceState {
  /** A place being considered but not yet applied to the site. */
  draft: Draft | null;
  /** Globe fly request; the globe animates whenever t changes. */
  fly: { lat: number; lon: number; zoom?: number; t: number } | null;
  /** Extra pins drawn on the globe, e.g. preset sites. */
  presets: PresetPin[];
}

export const usePlace = create<PlaceState>(() => ({ draft: null, fly: null, presets: [] }));

export const DEFAULT_LOCATION: SiteLocation = { lat: 58.41, lon: 15.62, name: 'Linköping', northDeg: 0 };

/** The site's location, or the sample location when none has been set. */
export const siteLocation = (): SiteLocation => useStore.getState().project.site.location ?? DEFAULT_LOCATION;

/** Open the world level (globe and place panel). */
export function openWorld() {
  useStore.getState().set({ view: 'world', placing: null });
}

export function flyTo(lat: number, lon: number, zoom?: number) {
  usePlace.setState({ fly: { lat, lon, zoom, t: performance.now() } });
}

export function setPresetPins(pins: PresetPin[]) {
  usePlace.setState({ presets: pins });
}

export const formatLatLon = (lat: number, lon: number) =>
  `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'} · ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`;

const samePlace = (a: Place, b: Place) => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6;

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function say(message: string) {
  const st = useStore.getState();
  st.set({ toast: message });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (useStore.getState().toast === message) useStore.getState().set({ toast: null }); }, 2600);
}

/** Apply a place to the site (one undo step), refresh its climate and fly the globe there. */
export function commitLocation(next: Draft) {
  const st = useStore.getState();
  const site = st.project.site;
  const prev = site.location;
  const moved = !prev || !samePlace(prev, next);
  const location: SiteLocation = moved
    ? { lat: next.lat, lon: next.lon, name: next.name, northDeg: next.northDeg }
    : { ...prev, name: next.name, northDeg: next.northDeg };
  st.apply({ t: 'setSite', site: { ...site, location } }, 'Place site');
  usePlace.setState({ draft: null });
  if (moved || !location.climate) useEnvStore.getState().loadClimate(location).catch(() => undefined);
  if (moved) { flyTo(location.lat, location.lon); say(`Site placed in ${location.name}`); }
}

const SEARCH_ERRORS: Record<string, string> = {
  offline: 'You are offline. Paste coordinates instead.',
  busy: 'Search is busy. Try again in a moment.',
  timeout: 'Search timed out. Try again.',
};

/** The part of the full address after the place name, e.g. "Östergötland County, Sweden". Postcodes are left out. */
const detailOf = (r: GeoResult) => {
  const parts = (r.detail ?? '').split(',').map(x => x.trim()).filter(x => x && !/^[\d\s-]+$/.test(x));
  const rest = parts[0] === r.name ? parts.slice(1) : parts;
  return rest.length ? rest.slice(-2).join(', ') : formatLatLon(r.lat, r.lon);
};

export default function PlacePanel() {
  const view = useStore(st => st.view);
  return view === 'world' ? <Panel /> : null;
}

function Panel() {
  const saved = useStore(st => st.project.site.location);
  const loc = saved ?? DEFAULT_LOCATION;
  const draft = usePlace(st => st.draft);
  const shown: Draft = draft ?? { lat: loc.lat, lon: loc.lon, name: loc.name, northDeg: loc.northDeg ?? 0 };
  const changed = !saved || (draft !== null && (!samePlace(draft, loc) || draft.northDeg !== loc.northDeg || draft.name !== loc.name));

  const [q, setQ] = useState('');
  const [results, setResults] = useState<GeoResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const req = useRef<AbortController | null>(null);

  const clear = () => { req.current?.abort(); req.current = null; setQ(''); setResults([]); setError(null); setBusy(false); };

  const pick = (p: Place) => {
    usePlace.setState({ draft: { lat: p.lat, lon: p.lon, name: p.name, northDeg: shown.northDeg } });
    flyTo(p.lat, p.lon);
    clear();
  };

  const search = async (e: FormEvent) => {
    e.preventDefault();
    const text = q.trim();
    if (!text) return;
    const ll = parseLatLon(text);
    if (ll) { pick({ lat: ll.lat, lon: ll.lon, name: formatLatLon(ll.lat, ll.lon) }); return; }
    req.current?.abort();
    const ctl = new AbortController();
    req.current = ctl;
    setBusy(true); setError(null); setResults([]);
    const { results: found, error: why } = await geocodeDetailed(text, ctl.signal);
    if (req.current !== ctl) return;
    req.current = null;
    setBusy(false);
    setResults(found.slice(0, 5));
    if (why) setError(SEARCH_ERRORS[why] ?? 'Search failed. Try again.');
    else if (!found.length) setError('No places found');
  };

  const setNorth = (deg: number) => usePlace.setState({ draft: { ...shown, northDeg: deg } });

  return (
    <section id="place-panel" className={s.card} aria-label="Place on map">
      <form className={s.search} role="search" onSubmit={search}>
        <Search size={15} className={s.searchIcon} aria-hidden />
        <input
          value={q}
          onChange={e => setQ(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') clear(); }}
          placeholder="Place or coordinates"
          aria-label="Search a place or paste coordinates"
          spellCheck={false}
        />
        {busy
          ? <LoaderCircle size={15} className={s.spin} aria-label="Searching" />
          : q && <button type="button" className={s.clear} aria-label="Clear search" onClick={clear}><X size={14} aria-hidden /></button>}
        {(results.length > 0 || error) && (
          <ul className={s.results}>
            {results.map((r, i) => (
              <li key={`${r.lat},${r.lon},${i}`}>
                <button type="button" className={s.result} onClick={() => pick(r)}>
                  <MapPin size={14} aria-hidden />
                  <span className={s.rName}>{r.name}</span>
                  <span className={s.rDetail}>{detailOf(r)}</span>
                </button>
              </li>
            ))}
            {error && <li className={s.empty} role="status">{error}</li>}
          </ul>
        )}
      </form>

      <div className={s.place}>
        <button type="button" className={s.where} onClick={() => flyTo(shown.lat, shown.lon)} title="Show on globe">
          <span className={s.name}>{shown.name}</span>
          {shown.name !== formatLatLon(shown.lat, shown.lon) && <span className={s.coords}>{formatLatLon(shown.lat, shown.lon)}</span>}
        </button>
        {draft && saved && changed && (
          <button type="button" className={s.discard} aria-label="Keep current location" title="Keep current location"
            onClick={() => { usePlace.setState({ draft: null }); flyTo(loc.lat, loc.lon); }}>
            <X size={14} aria-hidden />
          </button>
        )}
        <button type="button" className={s.use} disabled={!changed} onClick={() => commitLocation(shown)}>Use location</button>
      </div>

      <label className={s.north}>
        <Compass size={15} className={s.compass} style={{ transform: `rotate(${-shown.northDeg}deg)` }} aria-hidden />
        <span>North</span>
        <input type="range" min={-180} max={180} step={1} value={shown.northDeg} onChange={e => setNorth(Number(e.target.value))} aria-label="North rotation in degrees" />
        <output className={s.deg}>{Math.round(shown.northDeg)}°</output>
      </label>

      <p className={s.note}>Only the place you search is sent to OpenStreetMap.</p>
    </section>
  );
}
