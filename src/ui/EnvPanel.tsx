import { useEffect, useRef, useState, type ComponentType } from 'react';
import {
  CloudSun, LoaderCircle, MapPin, Pause, Play, Snowflake, SolarPanel, Sun, Sunrise, Sunset,
  Thermometer, WifiOff, Wind, } from 'lucide-react';
import type { ClimateSummary } from '../core/types';
import { useStore } from '../core/store';
import { useEnvStore, type EnvOverlay } from '../env/envStore';
import { sunTimes } from '../env/sun';
import { heatingClass } from '../env/exposure';
import { OPEN_METEO_CREDIT, OSM_CREDIT, prevailingWind } from '../env/climate';
import { compass8 } from '../env/geo';
import { fmtClock, localMidnight, localMonth, useMapState, withMonth } from '../render/env/frame';
import s from './EnvPanel.module.css';
import CloseButton, { useEscClose } from './CloseButton';
import { envReturn } from './OverflowMenu';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 864e5;
const PLAY_HOURS_PER_SEC = 2.4; // a full day in 10 s

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;
const OVERLAYS: { id: Exclude<EnvOverlay, null>; label: string; icon: Icon }[] = [
  { id: 'sun', label: 'Sun', icon: Sun },
  { id: 'wind', label: 'Wind', icon: Wind },
  { id: 'solar', label: 'Solar', icon: SolarPanel },
  { id: 'climate', label: 'Climate', icon: Snowflake },
];

const fmt = (v: number, d = 0) => v.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });

// ---- categorical climate readings (numbers only in the details) ----

type TileId = 'cold' | 'snow' | 'wind' | 'sun';
interface Tile { id: TileId; name: string; icon: Icon; color: string; value: string; level: 0 | 1 | 2; arrow?: 'up' | 'down'; rows: [string, string][]; source: string }

const snowClass = (d: number) => (d >= 30 ? 'lots' : d >= 5 ? 'some' : 'rare');
const windyShare = (c: ClimateSummary) => c.windRose.reduce((a, r) => a + (r[2] ?? 0) + (r[3] ?? 0), 0);
const windClass = (sh: number) => (sh >= 0.25 ? 'windy' : sh >= 0.1 ? 'breezy' : 'calm');
const sunClass = (r: number) => (r >= 1150 ? 'great' : r >= 950 ? 'good' : 'low');
const LEVEL: Record<string, 0 | 1 | 2> = { mild: 0, cold: 1, harsh: 2, rare: 0, some: 1, lots: 2, calm: 0, breezy: 1, windy: 2, low: 0, good: 1, great: 2 };

function climateTiles(c: ClimateSummary, future: boolean): Tile[] {
  const f = future ? c.future : undefined;
  const hdd = f?.heatingDegreeDays ?? c.heatingDegreeDays;
  const snow = f?.snowDays ?? c.snowDays;
  const cold = heatingClass({ heatingDegreeDays: hdd });
  const sc = snowClass(snow);
  const wsh = windyShare(c);
  const wc = windClass(wsh);
  const pw = prevailingWind(c);
  const rc = sunClass(c.radiationKWhM2);
  const trend = (now: number, then: number | undefined) => (then === undefined || Math.abs(then - now) < 1e-6 ? undefined : then > now ? 'up' as const : 'down' as const);
  const pair = (now: string, then?: string) => (then ? `${now} → ${then}` : now);
  return [
    {
      id: 'cold', name: 'Winter', icon: Thermometer, color: '#3b82f6', value: cold, level: LEVEL[cold], arrow: f ? trend(c.heatingDegreeDays, f.heatingDegreeDays) : undefined,
      rows: [
        ['Heating degree-days', pair(`${fmt(c.heatingDegreeDays)} °C·d/yr`, f ? `${fmt(f.heatingDegreeDays)}` : undefined)],
        ['Mean temp', pair(`${fmt(c.tempMeanC, 1)} °C`, f ? `${fmt(f.tempMeanC, 1)} °C` : undefined)],
      ],
      source: f ? f.source : c.source,
    },
    {
      id: 'snow', name: 'Snow', icon: Snowflake, color: '#06b6d4', value: sc, level: LEVEL[sc], arrow: f ? trend(c.snowDays, f.snowDays) : undefined,
      rows: [['Snow days (≥ 1 cm)', pair(`${fmt(c.snowDays)} /yr`, f ? `${fmt(f.snowDays)} /yr` : undefined)]],
      source: f ? f.source : c.source,
    },
    {
      id: 'wind', name: 'Wind', icon: Wind, color: '#6366f1', value: wc, level: LEVEL[wc],
      rows: [
        ['Windy hours (≥ 5 m/s)', `${fmt(wsh * 100)}%`],
        ['Mostly from', `${compass8(pw.bearingDeg)} (${fmt(pw.share * 100)}%)`],
        ['Storm days (gusts ≥ 20 m/s)', `${fmt(c.stormDays)} /yr`],
      ],
      source: c.source,
    },
    {
      id: 'sun', name: 'Sun', icon: CloudSun, color: '#f59e0b', value: rc, level: LEVEL[rc],
      rows: [['Solar radiation', `${fmt(c.radiationKWhM2)} kWh/m²/yr`]],
      source: c.source,
    },
  ];
}

/** Advances the clock while playing: one local day in 10 s, looping within the chosen day. */
function usePlayer(active: boolean, timeZone: string | undefined, lon: number) {
  const playing = useEnvStore(st => st.playing);
  useEffect(() => {
    if (!active || !playing) return;
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const { timeUtc, setTime } = useEnvStore.getState();
      const m0 = localMidnight(timeUtc, timeZone, lon);
      let next = timeUtc + dt * PLAY_HOURS_PER_SEC * 3600e3;
      if (next >= m0 + DAY_MS) next -= DAY_MS;
      setTime(next);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [active, playing, timeZone, lon]);
}

/**
 * OpenStreetMap credit in the stage corner whenever map tiles are on screen: a small "©" that shows the full line on
 * hover, focus or click. The line is always in the page, so screen readers read it and Tab reaches its link.
 */
function MapCredit() {
  const view = useStore(st => st.view);
  const tiles = useMapState(st => st.tiles);
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const shut = () => { pinned.current = false; setOpen(false); };

  // A click elsewhere closes it.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) shut(); };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [open]);

  if (view !== 'site' || !tiles) return null;
  const inside = (n: EventTarget | null) => !!n && !!root.current?.contains(n as Node);
  return (
    <div
      ref={root}
      className={s.credit}
      data-open={open || undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { if (!pinned.current && !inside(document.activeElement)) setOpen(false); }}
      onFocus={() => setOpen(true)}
      onBlur={e => { if (!pinned.current && !inside(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); shut(); } }}
    >
      <button
        type="button" className={s.creditBtn} aria-label="Map credits" aria-expanded={open}
        onClick={() => { if (open && pinned.current) shut(); else { pinned.current = true; setOpen(true); } }}
      >©</button>
      <a className={s.osm} href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{OSM_CREDIT}</a>
    </div>
  );
}

export default function EnvPanel() {
  const panel = useStore(st => st.panel);
  const project = useStore(st => st.project);
  const set = useStore(st => st.set);
  const env = useEnvStore();
  const loc = project.site.location;
  const open = panel === 'env';
  const [detail, setDetail] = useState<TileId | null>(null);
  const [future, setFuture] = useState(false);

  usePlayer(open, loc?.timeZone, loc?.lon ?? 0);

  useEscClose(open, () => set({ panel: 'none' }));
  // Stop the day animation when the drawer closes.
  useEffect(() => { if (!open && useEnvStore.getState().playing) useEnvStore.getState().setPlaying(false); }, [open]);
  // Closing goes back into the building it was opened from, unless the user has moved on since.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const back = envReturn.view;
    envReturn.view = null;
    const st = useStore.getState();
    if (back && st.view === 'site' && st.project.activeBuildingId === envReturn.building) st.set({ view: back });
  }, [open]);

  // Load the climate (stored summary, cache, then network) once the drawer opens for a placed site.
  const lat = loc?.lat, lon = loc?.lon;
  useEffect(() => {
    if (!open || !loc) return;
    void useEnvStore.getState().loadClimate(loc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lat, lon]);

  const climate = env.climate ?? loc?.climate ?? null;

  if (!open) return <MapCredit />;

  const close = () => set({ panel: 'none' });
  const head = (
    <div className={s.head}>
      <div className={s.place}><MapPin size={16} aria-hidden /><span>{loc?.name ?? 'Site'}</span></div>
      {loc && <button type="button" className={s.link} onClick={() => set({ view: 'world' })}>Change</button>}
      <CloseButton onClick={close} />
    </div>
  );

  if (!loc) {
    return (
      <>
        <MapCredit />
        <aside className={s.drawer} aria-label="Sun and climate">
          {head}
          <div className={s.empty}>
            <MapPin size={22} aria-hidden />
            <button type="button" className={s.primary} onClick={() => set({ view: 'world' })}>Place on map</button>
          </div>
        </aside>
      </>
    );
  }

  const tz = loc.timeZone, t = env.timeUtc;
  const m0 = localMidnight(t, tz, loc.lon);
  const minutes = Math.round((t - m0) / 60000);
  const st = sunTimes(loc.lat, loc.lon, t);
  const pct = (x: number | null) => (x === null ? null : ((x - m0) / DAY_MS) * 100);
  const rise = pct(st.sunrise), setP = pct(st.sunset);
  const inDay = (p: number | null): p is number => p !== null && p >= 0 && p <= 100;
  const night = '#334155', dawn = '#fdba74', day = '#fde68a';
  const track = st.polar === 'day' ? day : st.polar === 'night' ? night
    : inDay(rise) && inDay(setP)
      ? `linear-gradient(90deg, ${night} 0%, ${night} ${Math.max(0, rise - 4)}%, ${dawn} ${rise}%, ${day} ${Math.min(setP, rise + 6)}%, ${day} ${Math.max(rise, setP - 6)}%, ${dawn} ${setP}%, ${night} ${Math.min(100, setP + 4)}%, ${night} 100%)`
      : '#e5e7eb';
  const month = localMonth(t, tz, loc.lon);
  const tiles = climate ? climateTiles(climate, future && !!climate.future) : [];
  const open_ = tiles.find(x => x.id === detail);

  return (
    <>
      <aside className={s.drawer} aria-label="Sun and climate">
        {head}
        <div className={s.body}>
          <section aria-label="Time of day">
            <div className={s.clockRow}>
              <span className={s.clock}>{fmtClock(t, tz, loc.lon)}</span>
              <span className={s.date} />
              <button type="button" className={s.play} aria-pressed={env.playing} aria-label={env.playing ? 'Pause day' : 'Play day'}
                title={env.playing ? 'Pause' : 'Play a day'} onClick={() => env.setPlaying(!env.playing)}>
                {env.playing ? <Pause size={15} /> : <Play size={15} />}
              </button>
            </div>
            <div className={s.sliderWrap}>
              <input className={s.slider} type="range" min={0} max={1439} step={5} value={Math.max(0, Math.min(1439, minutes))}
                style={{ ['--track' as string]: track }} aria-label="Time of day" aria-valuetext={fmtClock(t, tz, loc.lon)}
                onChange={e => env.setTime(m0 + Number(e.target.value) * 60000)} />
              {inDay(rise) && <span className={s.tick} style={{ left: `${rise}%` }}><Sunrise size={12} aria-hidden />{fmtClock(st.sunrise!, tz, loc.lon)}</span>}
              {inDay(setP) && <span className={s.tick} style={{ left: `${setP}%` }}><Sunset size={12} aria-hidden />{fmtClock(st.sunset!, tz, loc.lon)}</span>}
            </div>
            <div className={s.months} role="group" aria-label="Month">
              {MONTHS.map((m, i) => (
                <button key={m} type="button" className={s.chip} aria-pressed={i === month} onClick={() => env.setTime(withMonth(t, i, tz, loc.lon))}>{m}</button>
              ))}
            </div>
          </section>

          <div className={s.overlays} role="group" aria-label="Show on site">
            {OVERLAYS.map(o => {
              const I = o.icon;
              // Wind, solar and climate are drawn from the climate summary; without it they would show nothing.
              const blank = o.id !== 'sun' && !climate;
              return (
                <button key={o.id} type="button" className={s.ov} aria-pressed={env.overlay === o.id && !blank} disabled={blank}
                  title={blank ? 'Needs climate data' : undefined} onClick={() => env.toggleOverlay(o.id)}>
                  <I size={18} aria-hidden />{o.label}
                </button>
              );
            })}
          </div>

          <section aria-label="Climate">
            <div className={s.label}>
              <span />
              {climate?.future && (
                <button type="button" className={s.switch} aria-pressed={future} onClick={() => setFuture(v => !v)}><i aria-hidden />2050</button>
              )}
            </div>
            {!climate && env.status !== 'offline' && <div className={s.note}><LoaderCircle size={14} aria-hidden className={s.spin} />Loading…</div>}
            {!climate && env.status === 'offline' && (
              <div className={s.note}>{env.reason === 'offline' ? <><WifiOff size={14} aria-hidden />Offline: no climate data</> : 'No climate data'}</div>
            )}
            {climate && (
              <div className={s.tiles} style={{ marginTop: 6 }}>
                {tiles.map(tile => {
                  const I = tile.icon;
                  return (
                    <button key={tile.id} type="button" className={s.tile} style={{ ['--c' as string]: tile.color }}
                      aria-expanded={detail === tile.id} onClick={() => setDetail(detail === tile.id ? null : tile.id)}>
                      <span className={s.ico}><I size={16} aria-hidden /></span>
                      <span>
                        <span className={s.tname} style={{ display: 'block' }}>{tile.name}</span>
                        <span className={s.tval}>{tile.value}</span>
                        {tile.arrow && <span className={`${s.arrow} ${tile.arrow === 'up' ? s.up : s.down}`}> {tile.arrow === 'up' ? '↑' : '↓'}<span className={s.sr}>{tile.arrow === 'up' ? 'rising' : 'falling'} by 2050</span></span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {open_ && (
              <div className={s.detail} style={{ marginTop: 6 }}>
                {open_.rows.map(([k, v]) => <div key={k} className={s.drow}><span>{k}</span><span>{v}</span></div>)}
                <div className={s.src}>{open_.source}</div>
              </div>
            )}
          </section>

        </div>
        <div className={s.credits}>
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">{OPEN_METEO_CREDIT}</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{OSM_CREDIT}</a>
        </div>
      </aside>
    </>
  );
}
