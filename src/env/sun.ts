import { compassToSite } from './geo';

// Sun position and day length (NOAA solar calculator equations with Spencer's series for the
// declination and the equation of time). Accurate to a few arc-minutes and about a minute in time,
// which is far below what a site view can show. All instants are milliseconds since epoch (UTC).

export type Instant = Date | number;
export type Vec3 = [number, number, number];
export type LightClass = 'sun' | 'twilight' | 'dark';
export interface SunPosition { elevationDeg: number; azimuthDeg: number }
export interface SunSample extends SunPosition { t: number }
export interface SunTimes {
  /** Local solar day these times belong to: the UTC instant of solar noon. */
  solarNoon: number;
  sunrise: number | null;
  sunset: number | null;
  /** Civil twilight (sun 6° below the horizon). Null when it never gets that dark or never that light. */
  dawn: number | null;
  dusk: number | null;
  dayLengthH: number;
  /** 'day': the sun never sets (midnight sun); 'night': it never rises (polar night). */
  polar: 'day' | 'night' | null;
  /** Elevation at solar noon, degrees. */
  noonElevationDeg: number;
}

const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const HOUR_MS = 3600000;
/** Apparent sunrise/sunset: refraction plus the sun's radius. */
export const HORIZON_DEG = -0.833;
export const CIVIL_DEG = -6;

const ms = (t: Instant) => (typeof t === 'number' ? t : t.getTime());

/** Spencer series at an instant: declination (rad) and equation of time (minutes). */
function solarTerms(t: number): { decl: number; eqTime: number } {
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const doy = Math.floor((t - Date.UTC(y, 0, 1)) / DAY_MS) + 1;
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  const g = ((2 * Math.PI) / (leap ? 366 : 365)) * (doy - 1 + (hour - 12) / 24);
  const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
    - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g)
    - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g)
    - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  return { decl, eqTime };
}

/** Geometric sun elevation and azimuth (degrees from north, clockwise) at an instant. */
export function solarPosition(lat: number, lon: number, dateUtc: Instant): SunPosition {
  const t = ms(dateUtc);
  const { decl, eqTime } = solarTerms(t);
  const minutesUtc = ((t % DAY_MS) + DAY_MS) % DAY_MS / 60000;
  const tst = minutesUtc + eqTime + 4 * lon;            // true solar time, minutes
  const ha = (tst / 4 - 180) * RAD;                      // hour angle
  const phi = lat * RAD;
  const cosZ = Math.max(-1, Math.min(1, Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha)));
  const elevationDeg = 90 - Math.acos(cosZ) / RAD;
  // azimuth from south, positive towards west, then shifted to "from north, clockwise"
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi)) / RAD + 180;
  return { elevationDeg, azimuthDeg: ((az % 360) + 360) % 360 };
}

/** UTC instant of solar noon on the local solar day that contains `date` at longitude `lon`. */
export function solarNoon(lon: number, date: Instant): number {
  const local = new Date(ms(date) + (lon / 15) * HOUR_MS);
  const noon = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 12) - (lon / 15) * HOUR_MS;
  let t = noon - solarTerms(noon).eqTime * 60000;
  t = noon - solarTerms(t).eqTime * 60000;
  return Math.round(t);
}

/** Cosine of the hour angle at which the sun crosses `altDeg` (|value| > 1: it never does that day). */
function cosHourAngle(lat: number, decl: number, altDeg: number): number {
  const phi = lat * RAD;
  return (Math.sin(altDeg * RAD) - Math.sin(phi) * Math.sin(decl)) / (Math.cos(phi) * Math.cos(decl));
}

/** Instant the sun crosses `altDeg` before (side -1) or after (side +1) solar noon, or null if it never does. */
function crossing(lat: number, noon: number, altDeg: number, side: -1 | 1): number | null {
  let t = noon;
  for (let i = 0; i < 2; i++) {
    const { decl } = solarTerms(t);
    const c = cosHourAngle(lat, decl, altDeg);
    if (c > 1 || c < -1) return i === 0 ? null : t;
    const h = Math.acos(c) / RAD;                        // degrees
    t = noon + side * (h / 15) * HOUR_MS;
  }
  return Math.round(t);
}

/**
 * Sunrise, sunset and civil twilight for the local solar day containing `date`.
 * cos H0 = cos 90.833° / (cos φ cos δ) − tan φ tan δ; polar day/night when |cos H0| > 1.
 */
export function sunTimes(lat: number, lon: number, date: Instant): SunTimes {
  const noon = solarNoon(lon, date);
  const { decl } = solarTerms(noon);
  const c0 = cosHourAngle(lat, decl, HORIZON_DEG);
  const polar: SunTimes['polar'] = c0 < -1 ? 'day' : c0 > 1 ? 'night' : null;
  const sunrise = polar ? null : crossing(lat, noon, HORIZON_DEG, -1);
  const sunset = polar ? null : crossing(lat, noon, HORIZON_DEG, 1);
  const dawn = crossing(lat, noon, CIVIL_DEG, -1);
  const dusk = crossing(lat, noon, CIVIL_DEG, 1);
  const dayLengthH = polar === 'day' ? 24 : polar === 'night' ? 0 : ((sunset ?? noon) - (sunrise ?? noon)) / HOUR_MS;
  return { solarNoon: noon, sunrise, sunset, dawn, dusk, dayLengthH, polar, noonElevationDeg: solarPosition(lat, lon, noon).elevationDeg };
}

/**
 * Unit vector towards the sun in site world coordinates: x = site x (east when northDeg = 0),
 * y = up, z = site y (south when northDeg = 0). Below the horizon the vector points downward.
 */
export function sunDirection(lat: number, lon: number, dateUtc: Instant, northDeg = 0): Vec3 {
  const { elevationDeg, azimuthDeg } = solarPosition(lat, lon, dateUtc);
  const el = elevationDeg * RAD, az = azimuthDeg * RAD;
  const h = Math.cos(el);
  const v = compassToSite(h * Math.sin(az), h * Math.cos(az), northDeg);
  return [v.x, Math.sin(el), v.y];
}

/** 48 samples (every 30 minutes) across the local solar day containing `date`, starting at solar midnight. */
export function sunPath(lat: number, lon: number, date: Instant): SunSample[] {
  const start = solarNoon(lon, date) - 12 * HOUR_MS;
  const out: SunSample[] = [];
  for (let i = 0; i < 48; i++) {
    const t = start + i * 30 * 60000;
    out.push({ t, ...solarPosition(lat, lon, t) });
  }
  return out;
}

/** Light class for a geometric sun elevation: the disc is visible above −0.833°, civil twilight down to −6°. */
export function lightClass(elevationDeg: number): LightClass {
  if (elevationDeg > HORIZON_DEG) return 'sun';
  if (elevationDeg >= CIVIL_DEG) return 'twilight';
  return 'dark';
}

/** Solar noon on the June or December solstice of a year (21 June / 21 December). */
export function solsticeNoon(lon: number, year: number, which: 'june' | 'december'): number {
  return solarNoon(lon, Date.UTC(year, which === 'june' ? 5 : 11, 21, 12));
}
