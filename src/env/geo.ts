import type { SiteLocation, Vec2 } from '../core/types';

// Geography helpers: coordinate parsing, place search, metric conversions around a site, slippy-map tiles.
//
// Compass convention used by every env module:
//   compass vectors are { e, n } (metres east, metres north) or bearings in degrees clockwise from true north.
//   SiteLocation.northDeg rotates the site axes counter-clockwise (as seen from above) relative to the compass,
//   the same sense as building and item rotation. With northDeg = 0, site +x is east and site +y is south.
//   With northDeg = 90, site +x points north.

export interface LatLon { lat: number; lon: number }
export interface GeoResult { name: string; lat: number; lon: number; detail?: string; kind?: string }

export const OSM_CREDIT = '© OpenStreetMap contributors · OpenMapTiles · OpenFreeMap';
// Ground map source: OpenStreetMap vector tiles (OpenMapTiles schema) from OpenFreeMap, free and without a key.
// This tile JSON names the current tile set. The map is painted locally from shapes only, so no street or
// place name ever shows through the site.
export const MAP_TILE_JSON = 'https://tiles.openfreemap.org/planet';

const RAD = Math.PI / 180;
const EARTH_RADIUS = 6371008.8; // mean radius, m

// ------------------------------------------------------------------ compass <-> site

/** Compass vector (east, north) to a site plan vector (x, y with y pointing site-south). */
export function compassToSite(e: number, n: number, northDeg: number): Vec2 {
  // compass in plan orientation: x = east, y = south
  const x = e, y = -n;
  const t = -northDeg * RAD, c = Math.cos(t), s = Math.sin(t);
  return { x: x * c + y * s, y: -x * s + y * c };
}

/** Site plan vector to a compass vector { e, n }. */
export function siteToCompass(v: Vec2, northDeg: number): { e: number; n: number } {
  const t = northDeg * RAD, c = Math.cos(t), s = Math.sin(t);
  const x = v.x * c + v.y * s, y = -v.x * s + v.y * c;
  return { e: x, n: -y };
}

/** Compass bearing (degrees clockwise from north, 0-360) of a site plan direction. */
export function siteBearing(v: Vec2, northDeg: number): number {
  const { e, n } = siteToCompass(v, northDeg);
  return normDeg(Math.atan2(e, n) / RAD);
}

/** Unit site plan vector pointing to true north (for compass roses). */
export function northArrow(northDeg: number): Vec2 {
  return compassToSite(0, 1, northDeg);
}

export function normDeg(d: number): number {
  const r = d % 360;
  return r < 0 ? r + 360 : r;
}

const POINTS8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const POINTS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'] as const;
export type Compass8 = typeof POINTS8[number];

/** 8-point compass label for a bearing. */
export function compass8(bearing: number): Compass8 {
  return POINTS8[Math.round(normDeg(bearing) / 45) % 8];
}

/** 16-point compass label for a bearing (matches the 16 wind-rose sectors). */
export function compass16(bearing: number): string {
  return POINTS16[Math.round(normDeg(bearing) / 22.5) % 16];
}

// ------------------------------------------------------------------ parsing

const HEMI = /[NSEW]/i;

function parseDms(part: string): { value: number; hemi: string | null } | null {
  const s = part.trim().replace(/,/g, '.');
  if (!s) return null;
  const hm = s.match(HEMI);
  const hemi = hm ? hm[0].toUpperCase() : null;
  const nums = s.replace(/[NSEW]/gi, ' ').match(/[-+]?\d+(?:\.\d+)?/g);
  if (!nums || nums.length > 3) return null;
  const [d, m = '0', sec = '0'] = nums;
  const deg = parseFloat(d), min = parseFloat(m), secs = parseFloat(sec);
  if (min < 0 || min >= 60 || secs < 0 || secs >= 60) return null;
  const sign = deg < 0 || /^\s*-/.test(d) ? -1 : 1;
  let value = sign * (Math.abs(deg) + min / 60 + secs / 3600);
  if (hemi === 'S' || hemi === 'W') value = -Math.abs(value);
  return { value, hemi };
}

/**
 * Parse a typed coordinate pair. Accepts decimal ("58.41, 15.62", "58.41 15.62", "-33.9 18.4"),
 * hemisphere letters ("58.41N 15.62E", "N 58.41 E 15.62") and degrees-minutes-seconds
 * ("58°24'N 15°37'E", "58°24′36″N, 15°37′12″E"). Returns null when the text is not a coordinate.
 */
export function parseLatLon(text: string): LatLon | null {
  const raw = text.trim();
  if (!raw || /[a-z]/i.test(raw.replace(/[NSEW]/gi, ''))) return null;
  const t = raw.replace(/[°º˚]/g, ' ').replace(/[′’']/g, ' ').replace(/[″”"]/g, ' ');

  let parts: string[] | null = null;
  // split after a hemisphere letter that ends the first coordinate ("58 24 N 15 37 E")
  const byHemi = t.match(/^\s*([NS][^EW]*?)\s*[,;]?\s*([EW].*)$/i)
    ?? t.match(/^\s*([EW][^NS]*?)\s*[,;]?\s*([NS].*)$/i)
    ?? t.match(/^(.*?\d.*?[NS])\s*[,;]?\s*(.*[EW].*)$/i)
    ?? t.match(/^(.*?\d.*?[EW])\s*[,;]?\s*(.*[NS].*)$/i);
  if (byHemi) parts = [byHemi[1], byHemi[2]];
  else if (/[;]/.test(t)) parts = t.split(';');
  else if (/\d,\s/.test(t) || (t.match(/,/g)?.length ?? 0) === 1) parts = t.split(',');
  else {
    const nums = t.match(/[-+]?\d+(?:\.\d+)?/g);
    if (nums && nums.length === 2) parts = nums;
    else if (nums && nums.length % 2 === 0 && nums.length <= 6) {
      const half = nums.length / 2;
      parts = [nums.slice(0, half).join(' '), nums.slice(half).join(' ')];
    }
  }
  if (!parts || parts.length !== 2) return null;

  const a = parseDms(parts[0]), b = parseDms(parts[1]);
  if (!a || !b) return null;
  let lat = a.value, lon = b.value;
  if ((a.hemi === 'E' || a.hemi === 'W') && (b.hemi === 'N' || b.hemi === 'S' || b.hemi === null)) [lat, lon] = [b.value, a.value];
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

// ------------------------------------------------------------------ place search

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const MIN_GAP_MS = 1100;
let nextSlot = 0;
const searchCache = new Map<string, GeoResult[]>();

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (ms <= 0) return resolve();
  const id = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(id); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
});

/**
 * Search places by name with OpenStreetMap Nominatim. Call only on an explicit submit (never while typing):
 * requests are spaced at least 1.1 s apart and repeated queries are answered from memory.
 * A typed coordinate pair is answered locally without a request. Never throws.
 */
export async function geocodeDetailed(query: string, signal?: AbortSignal): Promise<{ results: GeoResult[]; error: string | null }> {
  const q = query.trim();
  if (!q) return { results: [], error: null };
  const typed = parseLatLon(q);
  if (typed) return { results: [{ name: `${typed.lat.toFixed(5)}, ${typed.lon.toFixed(5)}`, ...typed, kind: 'coordinate' }], error: null };
  const key = q.toLowerCase();
  const hit = searchCache.get(key);
  if (hit) return { results: hit, error: null };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { results: [], error: 'offline' };

  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = now + wait + MIN_GAP_MS;
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), 10000 + wait);
  try {
    await sleep(wait, ctl.signal);
    const url = `${NOMINATIM}?q=${encodeURIComponent(q)}&format=jsonv2&limit=5`;
    const res = await fetch(url, { signal: ctl.signal, headers: { 'Accept-Language': 'en' } });
    if (!res.ok) return { results: [], error: res.status === 429 ? 'busy' : `search failed (${res.status})` };
    const rows = (await res.json()) as Array<{ name?: string; display_name?: string; lat: string; lon: string; type?: string; addresstype?: string }>;
    const results: GeoResult[] = rows
      .map(r => ({
        name: r.name || (r.display_name ?? '').split(',')[0] || q,
        lat: parseFloat(r.lat), lon: parseFloat(r.lon),
        detail: r.display_name, kind: r.addresstype ?? r.type,
      }))
      .filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lon));
    searchCache.set(key, results);
    return { results, error: null };
  } catch (e) {
    const aborted = (e as Error)?.name === 'AbortError';
    return { results: [], error: aborted ? (signal?.aborted ? 'cancelled' : 'timeout') : 'offline' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Place search returning just the matches (empty on failure). See geocodeDetailed. */
export async function geocode(query: string, signal?: AbortSignal): Promise<GeoResult[]> {
  return (await geocodeDetailed(query, signal)).results;
}

// ------------------------------------------------------------------ metric conversions

/** Metres per degree of latitude and longitude at a latitude (WGS84 series). */
export function metresPerDegree(lat: number): { lat: number; lon: number } {
  const p = lat * RAD;
  return {
    lat: 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p) - 0.0023 * Math.cos(6 * p),
    lon: 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p) + 0.118 * Math.cos(5 * p),
  };
}

type Loc = Pick<SiteLocation, 'lat' | 'lon' | 'northDeg'>;
const ORIGIN: Vec2 = { x: 0, y: 0 };

/** The compound centre: pass as `anchor` to centre a site on its location. */
export function siteAnchor(site: { width: number; depth: number }): Vec2 {
  return { x: site.width / 2, y: site.depth / 2 };
}

/**
 * Longitude/latitude to site metres (equirectangular around the location, honouring northDeg).
 * `anchor` is the site point that sits exactly at loc.lat/lon (default: site origin, the top-left corner).
 */
export function lonLatToSite(lon: number, lat: number, loc: Loc, anchor: Vec2 = ORIGIN): Vec2 {
  const m = metresPerDegree(loc.lat);
  let dLon = lon - loc.lon;
  if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
  const v = compassToSite(dLon * m.lon, (lat - loc.lat) * m.lat, loc.northDeg ?? 0);
  return { x: anchor.x + v.x, y: anchor.y + v.y };
}

/** Site metres to longitude/latitude (inverse of lonLatToSite). */
export function siteToLonLat(p: Vec2, loc: Loc, anchor: Vec2 = ORIGIN): LatLon {
  const m = metresPerDegree(loc.lat);
  const { e, n } = siteToCompass({ x: p.x - anchor.x, y: p.y - anchor.y }, loc.northDeg ?? 0);
  let lon = loc.lon + e / m.lon;
  if (lon > 180) lon -= 360; else if (lon < -180) lon += 360;
  return { lat: loc.lat + n / m.lat, lon };
}

/** Great-circle distance in metres. */
export function haversine(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ------------------------------------------------------------------ slippy-map tiles (Web Mercator)

export const MAX_MERCATOR_LAT = 85.05112878;

/** Fractional tile coordinates of a point at zoom z (floor them for the tile index). */
export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const la = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat)) * RAD;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * n,
  };
}

/** Longitude/latitude of a (fractional) tile coordinate; integer x, y give the tile's north-west corner. */
export function tileToLonLat(x: number, y: number, z: number): LatLon {
  const n = 2 ** z;
  return { lon: (x / n) * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / RAD };
}

/** Geographic bounds of tile (x, y) at zoom z. */
export function tileBounds(x: number, y: number, z: number): { west: number; south: number; east: number; north: number } {
  const nw = tileToLonLat(x, y, z), se = tileToLonLat(x + 1, y + 1, z);
  return { west: nw.lon, north: nw.lat, east: se.lon, south: se.lat };
}

/** Ground size of one tile edge in metres at a latitude. */
export function tileSizeM(lat: number, z: number): number {
  return (2 * Math.PI * 6378137 * Math.cos(lat * RAD)) / 2 ** z;
}

/** Tile URL from a `{z}/{x}/{y}` template, wrapping x across the antimeridian (show OSM_CREDIT wherever tiles appear). */
export function tileUrl(template: string, x: number, y: number, z: number): string {
  const n = 2 ** z;
  const wx = ((x % n) + n) % n;
  return template.replace('{z}', String(z)).replace('{x}', String(wx)).replace('{y}', String(y));
}
