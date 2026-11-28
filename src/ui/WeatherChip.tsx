import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, LoaderCircle, Navigation, RefreshCw, Sun, X } from 'lucide-react';
import { useStore } from '../core/store';
import { compass8 } from '../env/geo';
import { OPEN_METEO_CREDIT } from '../env/climate';
import { nextChange, outdoorVerdict, skyOf, useWeather, type OutdoorStatus } from '../env/weather';
import s from './WeatherChip.module.css';

// Live weather on the site: one status chip (Ready, Tight, Blocked for outdoor work), and the numbers behind it
// on demand. Refreshes every 15 minutes while the site is on screen.

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean; className?: string }>;
const SKY: Record<ReturnType<typeof skyOf>['kind'], Icon> = {
  clear: Sun, partly: CloudSun, cloud: Cloud, fog: CloudFog, rain: CloudRain, snow: CloudSnow, storm: CloudLightning,
};
const WORD: Record<OutdoorStatus, string> = { ready: 'Ready', tight: 'Tight', blocked: 'Blocked' };
const COLOR: Record<OutdoorStatus, string> = { ready: '#16a34a', tight: '#f59e0b', blocked: '#e11d48' };
const fmt = (v: number, d = 0) => v.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });

export default function WeatherChip() {
  const view = useStore(st => st.view);
  const loc = useStore(st => st.project.site.location);
  const { weather, status, load } = useWeather();
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const onSite = view === 'site';
  const lat = loc?.lat, lon = loc?.lon;

  useEffect(() => {
    if (!onSite || lat === undefined || lon === undefined) return;
    void load(lat, lon);
    const id = setInterval(() => void useWeather.getState().load(lat, lon), 15 * 60 * 1000);
    return () => clearInterval(id);
  }, [onSite, lat, lon, load]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    const down = (e: PointerEvent) => { if (!card.current?.parentElement?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', down, true);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('pointerdown', down, true); };
  }, [open]);

  if (!onSite || !loc) return null;
  if (!weather) {
    if (status === 'offline') return null;
    return <div className={s.chip} aria-busy="true"><LoaderCircle size={15} aria-hidden className={s.spin} />Weather</div>;
  }

  const v = outdoorVerdict(weather.now);
  const sky = skyOf(weather.now.code);
  const SkyIcon = SKY[sky.kind];
  const change = nextChange(weather);
  const now = weather.now;

  return (
    <div className={s.wrap} data-chrome>
      <button type="button" className={s.chip} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(o => !o)}
        title={`Outdoor work: ${WORD[v.status]}${v.reasons.length ? ` · ${v.reasons[0]}` : ''}`}>
        <SkyIcon size={16} aria-hidden />
        <span className={s.dot} style={{ background: COLOR[v.status] }} aria-hidden />
        <span>Outdoor {WORD[v.status]}</span>
      </button>
      {open && (
        <div ref={card} className={s.card} role="dialog" aria-label="Weather at the site">
          <div className={s.head}>
            <SkyIcon size={22} aria-hidden />
            <div className={s.headText}>
              <b>{fmt(now.tempC)} °C · {sky.label}</b>
              <span>{loc.name ?? 'Site'} · now</span>
            </div>
            <button type="button" className={s.icon} aria-label="Refresh" title="Refresh"
              onClick={() => void load(loc.lat, loc.lon, { force: true })}>
              <RefreshCw size={14} className={status === 'loading' ? s.spin : undefined} />
            </button>
            <button type="button" className={s.icon} aria-label="Close" onClick={() => setOpen(false)}><X size={15} /></button>
          </div>

          <div className={s.status} style={{ ['--c' as string]: COLOR[v.status] }}>
            <span className={s.badge}>{WORD[v.status]}</span>
            <span className={s.what}>Outdoor work</span>
          </div>
          {v.reasons.length > 0 && <ul className={s.reasons}>{v.reasons.map(r => <li key={r}>{r}</li>)}</ul>}
          {change && <div className={s.warn} style={{ ['--c' as string]: COLOR[change.status] }}>{WORD[change.status]} from {change.at}</div>}

          <div className={s.rows}>
            <div><span>Wind</span><span className={s.wind}>
              {now.windFromDeg !== undefined && <Navigation size={12} aria-hidden style={{ transform: `rotate(${(now.windFromDeg + 180) % 360}deg)` }} />}
              {fmt(now.windMs)} m/s{now.windFromDeg !== undefined ? ` from ${compass8(now.windFromDeg)}` : ''}
            </span></div>
            <div><span>Gusts</span><span>{fmt(now.gustMs)} m/s</span></div>
            <div><span>{now.snowCm > 0 ? 'Snow' : 'Rain'}</span><span>{now.snowCm > 0 ? `${fmt(now.snowCm, 1)} cm/h` : `${fmt(now.precipMm, 1)} mm/h`}</span></div>
          </div>

          <div className={s.strip} role="img" aria-label="Outdoor status for the next hours">
            {weather.hours.map(h => {
              const st = outdoorVerdict(h).status;
              return (
                <span key={h.time} className={s.hour} title={`${h.time.slice(11, 16)} · ${WORD[st]} · ${fmt(h.tempC)} °C · gusts ${fmt(h.gustMs)} m/s`}>
                  <i style={{ background: COLOR[st] }} />
                  <small>{h.time.slice(11, 13)}</small>
                </span>
              );
            })}
          </div>
          <a className={s.credit} href="https://open-meteo.com/" target="_blank" rel="noreferrer">{OPEN_METEO_CREDIT}</a>
        </div>
      )}
    </div>
  );
}
