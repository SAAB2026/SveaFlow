import { create } from 'zustand';

// Live weather at the site (Open-Meteo forecast API, free and keyless) and what it means for outdoor work:
// towing, forklift and truck traffic between buildings, and lifts in the yard.
// The status follows the app's categories: Ready, Tight or Blocked, with the reasons that decided it.

export type OutdoorStatus = 'ready' | 'tight' | 'blocked';

export interface WeatherHour {
  /** Local time at the site, "YYYY-MM-DDTHH:mm". */
  time: string;
  tempC: number;
  /** Rain and melted snow over the hour, mm. */
  precipMm: number;
  /** Fresh snow over the hour, cm. */
  snowCm: number;
  /** WMO weather code. */
  code: number;
  windMs: number;
  gustMs: number;
  /** Direction the wind blows from, degrees clockwise from north (current conditions only). */
  windFromDeg?: number;
}

export interface Weather {
  now: WeatherHour;
  /** The next hours, starting with the current one. */
  hours: WeatherHour[];
  timeZone?: string;
  fetchedAt: number;
}

export interface OutdoorVerdict { status: OutdoorStatus; reasons: string[] }

/** Gusts at or above this stop aircraft towing and yard lifts (m/s). */
export const GUST_STOP = 15;
/** Gusts at or above this slow towing and high-sided loads (m/s). */
export const GUST_SLOW = 10;

const THUNDER = new Set([95, 96, 99]);
const FREEZING = new Set([56, 57, 66, 67]);
const FOG = new Set([45, 48]);

/** Ready, Tight or Blocked for outdoor movement in one hour of weather, with plain reasons ("Cause: what it means"). */
export function outdoorVerdict(h: WeatherHour): OutdoorVerdict {
  const blocked: string[] = [], tight: string[] = [];
  if (THUNDER.has(h.code)) blocked.push('Thunderstorm: stop outdoor work');
  if (FREEZING.has(h.code)) blocked.push('Freezing rain: icy routes');
  if (h.gustMs >= GUST_STOP) blocked.push('Storm gusts: no towing or lifts');
  else if (h.gustMs >= GUST_SLOW) tight.push('Strong gusts: tow slowly, no high loads');
  if (h.snowCm > 0) tight.push('Snow: clear routes and gates');
  else if (h.precipMm >= 0.5) tight.push('Rain: cover parts between buildings');
  if (FOG.has(h.code)) tight.push('Fog: slow traffic in the yard');
  if (h.tempC <= -10) tight.push('Severe cold: short outdoor shifts');
  else if (h.tempC <= 0 && h.precipMm > 0 && !FREEZING.has(h.code)) tight.push('Ice risk: below freezing and wet');
  if (h.tempC >= 30) tight.push('Heat: shade and water for outdoor crews');
  if (blocked.length) return { status: 'blocked', reasons: [...blocked, ...tight] };
  if (tight.length) return { status: 'tight', reasons: tight };
  return { status: 'ready', reasons: [] };
}

/** Short sky description for a WMO code. */
export function skyOf(code: number): { label: string; kind: 'clear' | 'partly' | 'cloud' | 'fog' | 'rain' | 'snow' | 'storm' } {
  if (code === 0) return { label: 'Clear', kind: 'clear' };
  if (code <= 2) return { label: 'Partly cloudy', kind: 'partly' };
  if (code === 3) return { label: 'Overcast', kind: 'cloud' };
  if (FOG.has(code)) return { label: 'Fog', kind: 'fog' };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { label: 'Snow', kind: 'snow' };
  if (THUNDER.has(code)) return { label: 'Thunderstorm', kind: 'storm' };
  if (FREEZING.has(code)) return { label: 'Freezing rain', kind: 'rain' };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return { label: code < 60 ? 'Drizzle' : 'Rain', kind: 'rain' };
  return { label: 'Cloudy', kind: 'cloud' };
}

// ---- Open-Meteo forecast ----

const FIELDS = 'temperature_2m,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m';
const HOURS = 12;

export function forecastUrl(lat: number, lon: number): string {
  return 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`
    + `&current=${FIELDS},wind_direction_10m&hourly=${FIELDS}`
    + `&forecast_hours=${HOURS}&wind_speed_unit=ms&timezone=auto`;
}

interface ForecastPayload {
  timezone?: string;
  current?: Record<string, number | string>;
  hourly?: Record<string, (number | string | null)[]>;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Turns an Open-Meteo forecast response into Weather. Null when the response has no current conditions. */
export function parseForecast(p: ForecastPayload, fetchedAt = Date.now()): Weather | null {
  const c = p.current;
  if (!c || typeof c.time !== 'string') return null;
  const now: WeatherHour = {
    time: c.time, tempC: num(c.temperature_2m), precipMm: num(c.precipitation), snowCm: num(c.snowfall),
    code: num(c.weather_code), windMs: num(c.wind_speed_10m), gustMs: num(c.wind_gusts_10m), windFromDeg: num(c.wind_direction_10m),
  };
  const h = p.hourly ?? {};
  const times = (h.time ?? []) as string[];
  const hours: WeatherHour[] = times.map((time, i) => ({
    time, tempC: num(h.temperature_2m?.[i]), precipMm: num(h.precipitation?.[i]), snowCm: num(h.snowfall?.[i]),
    code: num(h.weather_code?.[i]), windMs: num(h.wind_speed_10m?.[i]), gustMs: num(h.wind_gusts_10m?.[i]),
  }));
  return { now, hours: hours.length ? hours : [now], timeZone: p.timezone, fetchedAt };
}

/** Worst status over the coming hours, and the first hour it starts (local "HH:mm"), for an early warning. */
export function nextChange(w: Weather): { status: OutdoorStatus; at: string } | null {
  const rank = { ready: 0, tight: 1, blocked: 2 } as const;
  const cur = outdoorVerdict(w.now).status;
  for (const h of w.hours.slice(1)) {
    const st = outdoorVerdict(h).status;
    if (rank[st] > rank[cur]) return { status: st, at: h.time.slice(11, 16) };
  }
  return null;
}

// ---- store ----

const REFRESH_MS = 15 * 60 * 1000;

interface WeatherState {
  weather: Weather | null;
  status: 'idle' | 'loading' | 'ready' | 'offline';
  key: string | null;
  load: (lat: number, lon: number, opts?: { force?: boolean }) => Promise<void>;
}

let inflight: AbortController | null = null;

export const useWeather = create<WeatherState>((set, get) => ({
  weather: null,
  status: 'idle',
  key: null,
  load: async (lat, lon, opts = {}) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const cur = get();
    if (!opts.force && cur.key === key && cur.weather && Date.now() - cur.weather.fetchedAt < REFRESH_MS) return;
    inflight?.abort();
    const ctl = new AbortController();
    inflight = ctl;
    set({ status: 'loading', key, ...(cur.key === key ? {} : { weather: null }) });
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const res = await fetch(forecastUrl(lat, lon), { signal: ctl.signal });
      const w = res.ok ? parseForecast((await res.json()) as ForecastPayload) : null;
      if (inflight !== ctl) return;
      set(w ? { weather: w, status: 'ready' } : { status: 'offline' });
    } catch {
      if (inflight === ctl) set({ status: 'offline' });
    } finally {
      clearTimeout(timer);
    }
  },
}));
