import { get as idbGet, set as idbSet } from 'idb-keyval';
import type { ClimateSummary } from '../core/types';

// Site climate from Open-Meteo: five years of observed weather (2021-2025) summarised into the few
// numbers the site view needs, plus a mid-century projection applied as a change to the observed values.
// Results are cached in IndexedDB by rounded coordinates and stored in the project, so a shared layout
// opens offline with the same values. Nothing here throws: failures come back as { climate: null, reason }.

export { OSM_CREDIT } from './geo';
export const OPEN_METEO_CREDIT = 'Weather data by Open-Meteo.com (CC BY 4.0)';

export const OBS_START = '2021-01-01';
export const OBS_END = '2025-12-31';
// The climate API covers 1950-2050, so the future window is the last decade it serves.
export const FUTURE_START = '2041-01-01';
export const FUTURE_END = '2050-12-31';
export const BASE_START = '2015-01-01';
export const BASE_END = '2024-12-31';
export const CLIMATE_MODEL = 'EC_Earth3P_HR';

/** Wind-rose speed classes, m/s: [<1.5, 1.5-5, 5-10, >=10]. */
export const SPEED_CLASSES = [1.5, 5, 10] as const;
export const SECTORS = 16;
const HDD_BASE = 18, HDD_LIMIT = 15;   // heating degree-days: sum of (18 - Tm) on days with Tm <= 15 °C
const SNOW_DAY_CM = 1;
const STORM_GUST = 20;                  // m/s
const COLD_C = 5, WINDY = 5;            // cold windy hour: T < 5 °C and wind >= 5 m/s

export interface ClimateMeta { timeZone?: string; elevationM?: number }
export interface ClimateResult { climate: ClimateSummary | null; reason: string | null; cached: boolean; meta?: ClimateMeta }

type Num = number | null;
export interface ArchivePayload {
  timezone?: string;
  elevation?: number;
  hourly: { wind_speed_10m: Num[]; wind_direction_10m: Num[]; temperature_2m: Num[] };
  daily: { time: (string | number)[]; temperature_2m_mean: Num[]; snowfall_sum: Num[]; shortwave_radiation_sum: Num[]; wind_gusts_10m_max?: Num[] };
}
export interface ProjectionPayload {
  daily: { time: string[]; temperature_2m_mean: Num[]; snowfall_sum: Num[] };
}

const ok = (v: Num | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** Wind-rose sector (0 = N, clockwise) for a meteorological direction (where the wind comes from). */
export function sectorOf(dirDeg: number): number {
  const d = ((dirDeg % 360) + 360) % 360;
  return Math.floor((d + 360 / SECTORS / 2) / (360 / SECTORS)) % SECTORS;
}

export function speedClass(ws: number): number {
  return ws < SPEED_CLASSES[0] ? 0 : ws < SPEED_CLASSES[1] ? 1 : ws < SPEED_CLASSES[2] ? 2 : 3;
}

function heatingDegreeDays(temps: number[], shift = 0): number {
  let s = 0;
  for (const t0 of temps) {
    const t = t0 + shift;
    if (t <= HDD_LIMIT) s += HDD_BASE - t;
  }
  return s;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r0 = (v: number) => Math.round(v);
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** Summarise an Open-Meteo archive response (pure; exported for tests). */
export function summarizeArchive(a: ArchivePayload, fetched = new Date().toISOString().slice(0, 10)): ClimateSummary | null {
  const d = a.daily, h = a.hourly;
  const temps = d.temperature_2m_mean.filter(ok);
  if (temps.length < 300) return null;
  const nDays = d.time.length;
  const years = nDays / 365.25;

  const snowDays = d.snowfall_sum.filter(v => ok(v) && v >= SNOW_DAY_CM).length / years;
  const gusts = d.wind_gusts_10m_max ?? [];
  const stormDays = gusts.filter(v => ok(v) && v >= STORM_GUST).length / years;
  const radiation = d.shortwave_radiation_sum.filter(ok).reduce((s, v) => s + v, 0) / 3.6 / years;

  const rose = Array.from({ length: SECTORS }, () => [0, 0, 0, 0]);
  const cold = Array.from({ length: SECTORS }, () => 0);
  let hours = 0;
  const n = Math.min(h.wind_speed_10m.length, h.wind_direction_10m.length);
  for (let i = 0; i < n; i++) {
    const ws = h.wind_speed_10m[i], wd = h.wind_direction_10m[i];
    if (!ok(ws) || !ok(wd)) continue;
    hours++;
    const k = sectorOf(wd);
    rose[k][speedClass(ws)]++;
    const t = h.temperature_2m[i];
    if (ok(t) && t < COLD_C && ws >= WINDY) cold[k]++;
  }
  const norm = hours || 1;

  // daily time is ISO dates or unix seconds of local midnight; noon of that day is safely inside it
  const yearOf = (t: string | number) => (typeof t === 'number' ? new Date((t + 43200) * 1000).getUTCFullYear() : Number(String(t).slice(0, 4)));
  const y0 = yearOf(d.time[0]), y1 = yearOf(d.time[nDays - 1]);
  return {
    source: `Open-Meteo historical weather ${y0}-${y1}`,
    fetched,
    tempMeanC: r1(temps.reduce((s, v) => s + v, 0) / temps.length),
    heatingDegreeDays: r0(heatingDegreeDays(temps) / years),
    snowDays: r0(snowDays),
    stormDays: r1(stormDays),
    radiationKWhM2: r0(radiation),
    windRose: rose.map(row => row.map(c => r4(c / norm))),
    coldWindRose: cold.map(c => r4(c / norm)),
  };
}

function yearsBetween(time: string[], from: string, to: string, temps: Num[], snow: Num[]) {
  const t: number[] = [];
  let snowDays = 0, days = 0;
  for (let i = 0; i < time.length; i++) {
    if (time[i] < from || time[i] > to) continue;
    days++;
    const tm = temps[i], sn = snow[i];
    if (ok(tm)) t.push(tm);
    if (ok(sn) && sn >= SNOW_DAY_CM) snowDays++;
  }
  const years = days / 365.25 || 1;
  return { tempMean: t.length ? t.reduce((s, v) => s + v, 0) / t.length : NaN, snowDays: snowDays / years, hdd: heatingDegreeDays(t) / years, n: t.length };
}

/**
 * Apply the model's change between 2015-2024 and 2041-2050 to the observed values (delta method):
 * temperature shifts every observed daily mean, so heating degree-days are recomputed from the shifted
 * series; snow days change by the model's difference in snow days.
 */
export function applyProjection(obs: ClimateSummary, observedDailyTemps: number[], p: ProjectionPayload, years: number): ClimateSummary['future'] | undefined {
  const d = p.daily;
  const base = yearsBetween(d.time, BASE_START, BASE_END, d.temperature_2m_mean, d.snowfall_sum);
  const fut = yearsBetween(d.time, FUTURE_START, FUTURE_END, d.temperature_2m_mean, d.snowfall_sum);
  if (base.n < 1000 || fut.n < 1000 || !Number.isFinite(base.tempMean) || !Number.isFinite(fut.tempMean)) return undefined;
  const dT = fut.tempMean - base.tempMean;
  return {
    source: `Open-Meteo climate model ${CLIMATE_MODEL}, ${FUTURE_START.slice(0, 4)}-${FUTURE_END.slice(0, 4)} vs ${BASE_START.slice(0, 4)}-${BASE_END.slice(0, 4)}, applied to observed`,
    tempMeanC: r1(obs.tempMeanC + dT),
    snowDays: r0(Math.max(0, obs.snowDays + (fut.snowDays - base.snowDays))),
    heatingDegreeDays: r0(heatingDegreeDays(observedDailyTemps, dT) / years),
  };
}

// ------------------------------------------------------------------ fetching

const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
const PROJECTION = 'https://climate-api.open-meteo.com/v1/climate';
const CACHE_PREFIX = 'sveaflow-climate:v1:';

/** Coordinates rounded to 0.01° (about 1 km), well inside one weather-model grid cell. */
export function climateKey(lat: number, lon: number): string {
  return `${CACHE_PREFIX}${lat.toFixed(2)},${lon.toFixed(2)}`;
}

async function getJson<T>(url: string, timeoutMs: number, signal?: AbortSignal): Promise<{ data: T | null; reason: string | null }> {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) {
      let detail = '';
      try { detail = ((await res.json()) as { reason?: string }).reason ?? ''; } catch { /* body not JSON */ }
      return { data: null, reason: res.status === 429 ? 'busy' : `weather service error ${res.status}${detail ? `: ${detail}` : ''}` };
    }
    return { data: (await res.json()) as T, reason: null };
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') return { data: null, reason: signal?.aborted ? 'cancelled' : 'timeout' };
    return { data: null, reason: 'offline' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function cacheGet(key: string): Promise<{ climate: ClimateSummary; meta?: ClimateMeta } | null> {
  try { return (await idbGet(key)) ?? null; } catch { return null; }
}
async function cacheSet(key: string, v: { climate: ClimateSummary; meta?: ClimateMeta }): Promise<void> {
  try { await idbSet(key, v); } catch { /* storage unavailable: keep going without a cache */ }
}

/**
 * Climate summary for a location. Uses the IndexedDB cache unless `force`; otherwise fetches five years of
 * hourly wind and temperature plus daily means (about 300 kB compressed) and the model projection.
 * The projection is optional: if it fails the summary still comes back without `future`.
 */
export async function fetchClimate(lat: number, lon: number, opts: { signal?: AbortSignal; force?: boolean } = {}): Promise<ClimateResult> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return { climate: null, reason: 'invalid location', cached: false };
  }
  const key = climateKey(lat, lon);
  if (!opts.force) {
    const hit = await cacheGet(key);
    if (hit) return { climate: hit.climate, reason: null, cached: true, meta: hit.meta };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { climate: null, reason: 'offline', cached: false };

  const la = lat.toFixed(2), lo = lon.toFixed(2);
  const archiveUrl = `${ARCHIVE}?latitude=${la}&longitude=${lo}&start_date=${OBS_START}&end_date=${OBS_END}`
    + '&hourly=wind_speed_10m,wind_direction_10m,temperature_2m'
    + '&daily=temperature_2m_mean,snowfall_sum,shortwave_radiation_sum,wind_gusts_10m_max'
    + '&wind_speed_unit=ms&timezone=auto&timeformat=unixtime';
  const projectionUrl = `${PROJECTION}?latitude=${la}&longitude=${lo}&start_date=${BASE_START}&end_date=${FUTURE_END}`
    + `&models=${CLIMATE_MODEL}&daily=temperature_2m_mean,snowfall_sum`;

  const [arch, proj] = await Promise.all([
    getJson<ArchivePayload>(archiveUrl, 30000, opts.signal),
    getJson<ProjectionPayload>(projectionUrl, 30000, opts.signal),
  ]);
  if (!arch.data) return { climate: null, reason: arch.reason ?? 'no data', cached: false };

  let climate: ClimateSummary | null;
  try {
    climate = summarizeArchive(arch.data);
  } catch {
    climate = null;
  }
  if (!climate) return { climate: null, reason: 'no data for this place', cached: false };

  if (proj.data) {
    try {
      const temps = arch.data.daily.temperature_2m_mean.filter(ok);
      const future = applyProjection(climate, temps, proj.data, arch.data.daily.time.length / 365.25);
      if (future) climate = { ...climate, future };
    } catch { /* projection is optional */ }
  }
  const meta: ClimateMeta = { timeZone: arch.data.timezone, elevationM: ok(arch.data.elevation) ? arch.data.elevation : undefined };
  await cacheSet(key, { climate, meta });
  return { climate, reason: null, cached: false, meta };
}

// ------------------------------------------------------------------ reading a summary

/** Share of all hours with wind from each sector (sum of the four speed classes). */
export function sectorShares(c: ClimateSummary): number[] {
  return c.windRose.map(row => row.reduce((s, v) => s + v, 0));
}

/** Prevailing wind: the sector with the most hours at 1.5 m/s or more; share is of all such hours. */
export function prevailingWind(c: ClimateSummary): { sector: number; bearingDeg: number; share: number } {
  let best = 0, bestShare = -1, total = 0;
  c.windRose.forEach((row, k) => {
    const s = row[1] + row[2] + row[3];
    total += s;
    if (s > bestShare) { bestShare = s; best = k; }
  });
  return { sector: best, bearingDeg: best * (360 / SECTORS), share: total > 0 ? bestShare / total : 0 };
}
