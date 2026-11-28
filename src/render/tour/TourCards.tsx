import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun, Wind, type LucideIcon } from 'lucide-react';
import { useStore } from '../../core/store';
import { outdoorVerdict, skyOf, useWeather, type OutdoorStatus } from '../../env/weather';
import Helmet from '../../jarvis/ui/Helmet';
import type { TourCard } from './script';
import styles from '../../ui/PresentButton.module.css';

// The small card above the tour caption: the site's live weather, or the pilot's request and reply.

const SKY: Record<ReturnType<typeof skyOf>['kind'], LucideIcon> = {
  clear: Sun, partly: CloudSun, cloud: Cloud, fog: CloudFog, rain: CloudRain, snow: CloudSnow, storm: CloudLightning,
};
const WORD: Record<OutdoorStatus, string> = { ready: 'Outdoor ready', tight: 'Outdoor tight', blocked: 'Outdoor blocked' };
const COLOR: Record<OutdoorStatus, string> = { ready: '#16a34a', tight: '#f59e0b', blocked: '#e11d48' };
const deg = (v: number) => `${Number(v.toFixed(0)) || 0} °C`;

function WeatherCard() {
  const weather = useWeather(s => s.weather);
  const place = useStore(s => s.project.site.location?.name);
  if (!weather) return null;
  const now = weather.now;
  const sky = skyOf(now.code);
  const Icon = SKY[sky.kind];
  const v = outdoorVerdict(now).status;
  return (
    <div className={styles.card} key="weather">
      <Icon size={18} aria-hidden />
      <span className="sr-only">{sky.label}</span>
      <b>{deg(now.tempC)}</b>
      <span className={styles.sep} aria-hidden />
      <Wind size={14} aria-hidden />
      <span>{Number(now.windMs.toFixed(0))} m/s</span>
      <span className={styles.sep} aria-hidden />
      <i className={styles.dot} style={{ background: COLOR[v] }} aria-hidden />
      <span>{WORD[v]}</span>
      {place && <span className="sr-only">{place}</span>}
    </div>
  );
}

function PilotCard({ ask, reply }: { ask: string; reply: string }) {
  return (
    <div className={styles.card} key="pilot">
      <span className={styles.helmet}><Helmet size={16} /></span>
      <span className={styles.ask}>“{ask}”</span>
      {reply && <span className="sr-only" aria-live="polite">{reply}</span>}
    </div>
  );
}

export default function TourCards({ card }: { card: TourCard | null }) {
  if (!card) return null;
  return card.kind === 'weather' ? <WeatherCard /> : <PilotCard ask={card.ask} reply={card.reply} />;
}
