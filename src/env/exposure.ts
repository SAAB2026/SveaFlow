import type { Building, ClimateSummary, Opening, Project, Vec2 } from '../core/types';
import { resolvedBuildings, toSite } from '../core/site';
import type { SiteRoute } from '../analysis/siteRoute';
import { compass8, normDeg, siteBearing, type Compass8 } from './geo';
import { prevailingWind, SECTORS } from './climate';
import { solsticeNoon, sunTimes } from './sun';

// Categorical readings of a site's climate: how exposed each gate is to cold wind, which facade is the
// calmest place for a new gate, what the roofs could yield in solar power, how hard the winters are.
// Numbers stay available for a "Details" view; the default UI shows only the category.

export type Exposure = 'sheltered' | 'exposed' | 'blasted';
export type SolarClass = 'low' | 'good' | 'great';
export type HeatingClass = 'mild' | 'cold' | 'harsh';
export type FacadeSide = 'top' | 'right' | 'bottom' | 'left';   // building-local plan edges; top = y 0 edge

/**
 * Cold-wind exposure of a facade = share of ALL hours of the year that are below 5 °C with 10 m wind of
 * 5 m/s or more blowing from within ±45° of the facade's outward normal (wind-rose sectors weighted by
 * their overlap with that window). Limits come from five years of observed hourly data (2021-2025):
 *   Linköping   N 1.2%  NE 0.8%  E 0.7%  SE 0.7%  S 1.3%  SW 2.7%  W 3.2%  NW 2.1%
 *   Gothenburg  N 0.8%  NE 1.5%  E 1.8%  SE 1.9%  S 2.7%  SW 3.0%  W 2.3%  NW 1.2%
 *   Luleå       N 5.0%  NE 3.7%  E 2.4%  SE 2.6%  S 5.1%  SW 5.1%  W 3.8%  NW 5.0%
 * so an inland site splits into sheltered and exposed sides and a cold coastal site reaches blasted.
 */
export const EXPOSURE_LIMITS = { exposed: 0.02, blasted: 0.05 } as const;
/** Plain-language rule for a "numbers" view. */
export const EXPOSURE_RULE = 'Cold wind: share of all hours in a year below 5 °C with wind of 5 m/s or more blowing at the facade (from within 45° of the way it faces). Sheltered under 2%, exposed 2–5%, blasted over 5%.';
/** Roof solar estimate: usable roof share, module efficiency, system performance ratio. */
export const ROOF_USABLE = 0.6, PANEL_EFFICIENCY = 0.21, PERFORMANCE_RATIO = 0.8;
/** Annual roof yield classes, kWh. */
export const SOLAR_LIMITS = { good: 20000, great: 100000 } as const;
/** Heating degree-day classes. */
export const HEATING_LIMITS = { cold: 3000, harsh: 5000 } as const;

const HALF_WINDOW = 45;
const SECTOR_DEG = 360 / SECTORS;

/** Rotate a building-local direction into site coordinates. */
function localDirToSite(b: Pick<Building, 'origin' | 'rotation'>, v: Vec2): Vec2 {
  const o = toSite(b, { x: 0, y: 0 }), p = toSite(b, v);
  return { x: p.x - o.x, y: p.y - o.y };
}

/** Outward normal of an opening in building-local plan coordinates (points away from the hall centre). */
export function openingNormal(opening: Pick<Opening, 'a' | 'b'>, building: Building): Vec2 {
  const dx = opening.b.x - opening.a.x, dy = opening.b.y - opening.a.y;
  const len = Math.hypot(dx, dy) || 1;
  let n = { x: dy / len, y: -dx / len };
  const mid = { x: (opening.a.x + opening.b.x) / 2, y: (opening.a.y + opening.b.y) / 2 };
  const c = { x: building.doc.hall.width / 2, y: building.doc.hall.depth / 2 };
  if (n.x * (mid.x - c.x) + n.y * (mid.y - c.y) < 0) n = { x: -n.x, y: -n.y };
  return n;
}

/** Compass bearing an opening faces (its outward normal). */
export function openingBearing(opening: Pick<Opening, 'a' | 'b'>, building: Building, northDeg = 0): number {
  return siteBearing(localDirToSite(building, openingNormal(opening, building)), northDeg);
}

/**
 * Share of all hours that are cold (< 5 °C) with wind >= 5 m/s blowing from within ±45° of `bearing`
 * (sectors weighted by how much of them falls inside the window). Without cold-hour data the share of
 * all windy hours from that window is used, which can only overstate exposure.
 */
export function exposureShare(bearing: number, climate: ClimateSummary): number {
  const shares = climate.coldWindRose ?? climate.windRose.map(row => (row[2] ?? 0) + (row[3] ?? 0));
  let s = 0;
  for (let k = 0; k < shares.length; k++) {
    const d = Math.abs(normDeg(k * SECTOR_DEG - bearing + 180) - 180);
    const w = Math.max(0, Math.min(SECTOR_DEG, HALF_WINDOW + SECTOR_DEG / 2 - d)) / SECTOR_DEG;
    s += w * shares[k];
  }
  return s;
}

export function exposureClass(share: number): Exposure {
  return share > EXPOSURE_LIMITS.blasted ? 'blasted' : share >= EXPOSURE_LIMITS.exposed ? 'exposed' : 'sheltered';
}

/** How exposed a building opening is to cold wind. */
export function gateExposure(opening: Pick<Opening, 'a' | 'b'>, building: Building, climate: ClimateSummary, northDeg = 0): Exposure {
  return exposureClass(exposureShare(openingBearing(opening, building, northDeg), climate));
}

const SIDES: { side: FacadeSide; dir: Vec2 }[] = [
  { side: 'top', dir: { x: 0, y: -1 } },
  { side: 'right', dir: { x: 1, y: 0 } },
  { side: 'bottom', dir: { x: 0, y: 1 } },
  { side: 'left', dir: { x: -1, y: 0 } },
];

export interface FacadeReading { side: FacadeSide; bearingDeg: number; compass: Compass8; exposure: Exposure; share: number }

/** Every facade of a building with its cold-wind exposure. */
export function facadeExposures(building: Building, climate: ClimateSummary, northDeg = 0): FacadeReading[] {
  return SIDES.map(({ side, dir }) => {
    const bearingDeg = siteBearing(localDirToSite(building, dir), northDeg);
    const share = exposureShare(bearingDeg, climate);
    return { side, bearingDeg, compass: compass8(bearingDeg), exposure: exposureClass(share), share };
  });
}

/** The facade least exposed to cold wind: the calmest place for a gate. */
export function bestGateSide(building: Building, climate: ClimateSummary, northDeg = 0): FacadeReading {
  return facadeExposures(building, climate, northDeg).reduce((best, f) => (f.share < best.share - 1e-9 ? f : best));
}

/** Rough annual solar yield of a flat roof: roof area × 0.6 × radiation × 0.21 × 0.80. */
export function roofSolarYield(building: Building, climate: ClimateSummary): { kWhYear: number; class: SolarClass; roofM2: number } {
  const roofM2 = building.doc.hall.width * building.doc.hall.depth;
  const kWhYear = roofM2 * ROOF_USABLE * climate.radiationKWhM2 * PANEL_EFFICIENCY * PERFORMANCE_RATIO;
  return { kWhYear, class: solarClass(kWhYear), roofM2 };
}

export function solarClass(kWhYear: number): SolarClass {
  return kWhYear >= SOLAR_LIMITS.great ? 'great' : kWhYear >= SOLAR_LIMITS.good ? 'good' : 'low';
}

export function heatingClass(climate: Pick<ClimateSummary, 'heatingDegreeDays'>): HeatingClass {
  const h = climate.heatingDegreeDays;
  return h >= HEATING_LIMITS.harsh ? 'harsh' : h >= HEATING_LIMITS.cold ? 'cold' : 'mild';
}

// ------------------------------------------------------------------ fun facts

export interface FunFact {
  id: string;
  /** lucide-react icon name */
  icon: 'sun' | 'moon' | 'sunset' | 'thermometer' | 'snowflake' | 'wind' | 'zap' | 'trending-up' | 'truck' | 'footprints';
  /** Short categorical line for the default view. */
  text: string;
  /** The numbers behind it, for an on-demand details view. */
  detail?: string;
}

const EARTH_KM = 40075;
const WORK_DAYS = 250;
const fmt = (v: number, digits = 0) => v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/**
 * Short facts about the site's sun, climate and traffic. Sun facts need the site location, climate facts
 * the summary, traffic facts the routed site flows (routeSiteMemo); each is left out when its input is missing.
 */
export function funFacts(project: Project, climate: ClimateSummary | null, siteRoutes?: SiteRoute[]): FunFact[] {
  const out: FunFact[] = [];
  const loc = project.site.location;

  if (loc) {
    const year = new Date().getUTCFullYear();
    const june = sunTimes(loc.lat, loc.lon, solsticeNoon(loc.lon, year, 'june'));
    const dec = sunTimes(loc.lat, loc.lon, solsticeNoon(loc.lon, year, 'december'));
    const [summer, winter, sLabel, wLabel] = june.dayLengthH >= dec.dayLengthH ? [june, dec, '21 June', '21 December'] : [dec, june, '21 December', '21 June'];
    if (summer.polar === 'day') out.push({ id: 'summer-sun', icon: 'sun', text: 'Midnight sun in summer', detail: `The sun stays up all day on ${sLabel}` });
    else if (summer.dayLengthH >= 17) out.push({ id: 'summer-sun', icon: 'sun', text: 'Very long summer days', detail: `${fmt(summer.dayLengthH, 1)} h of daylight on ${sLabel}` });
    else if (summer.dayLengthH >= 14.5) out.push({ id: 'summer-sun', icon: 'sun', text: 'Long summer days', detail: `${fmt(summer.dayLengthH, 1)} h of daylight on ${sLabel}` });
    else out.push({ id: 'summer-sun', icon: 'sun', text: 'Even daylight all year', detail: `${fmt(winter.dayLengthH, 1)} to ${fmt(summer.dayLengthH, 1)} h of daylight` });
    if (winter.polar === 'night') out.push({ id: 'winter-sun', icon: 'moon', text: 'Polar night in winter', detail: `The sun stays down all day on ${wLabel}` });
    else if (winter.noonElevationDeg < 15) out.push({ id: 'winter-sun', icon: 'sunset', text: 'Low winter sun, long shadows', detail: `Sun peaks at ${fmt(winter.noonElevationDeg)}° with ${fmt(winter.dayLengthH, 1)} h of daylight on ${wLabel}` });
  }

  if (climate) {
    const heat = heatingClass(climate);
    out.push({ id: 'heating', icon: 'thermometer', text: heat === 'harsh' ? 'Harsh winters' : heat === 'cold' ? 'Cold winters' : 'Mild winters', detail: `${fmt(climate.heatingDegreeDays)} heating degree-days a year, mean ${fmt(climate.tempMeanC, 1)} °C` });
    if (climate.snowDays >= 30) out.push({ id: 'snow', icon: 'snowflake', text: 'Snowy winters', detail: `${fmt(climate.snowDays)} days a year with 1 cm or more of snow` });
    else if (climate.snowDays >= 5) out.push({ id: 'snow', icon: 'snowflake', text: 'Some snow most winters', detail: `${fmt(climate.snowDays)} days a year with 1 cm or more of snow` });
    const pw = prevailingWind(climate);
    out.push({ id: 'wind', icon: 'wind', text: `Wind mostly from the ${compass8(pw.bearingDeg)}`, detail: `${fmt(pw.share * 100)}% of windy hours${climate.stormDays >= 1 ? `, ${fmt(climate.stormDays)} storm days a year (gusts of 20 m/s or more)` : ''}` });

    const buildings = resolvedBuildings(project);
    if (buildings.length) {
      let kWh = 0, roof = 0;
      for (const b of buildings) { const y = roofSolarYield(b, climate); kWh += y.kWhYear; roof += y.roofM2; }
      const cls = solarClass(kWh);
      out.push({ id: 'solar', icon: 'zap', text: cls === 'great' ? 'Great roof solar' : cls === 'good' ? 'Good roof solar' : 'Small roof solar', detail: `About ${fmt(kWh / 1000)} MWh a year from ${fmt(roof)} m² of roof` });
    }

    if (climate.future) {
      const dT = climate.future.tempMeanC - climate.tempMeanC;
      const dSnow = climate.snowDays - climate.future.snowDays;
      if (dT >= 0.3) out.push({ id: 'future', icon: 'trending-up', text: 'Warmer by mid-century', detail: `+${fmt(dT, 1)} °C mean${dSnow >= 1 ? ` and ${fmt(dSnow)} fewer snow days` : ''} by ${climate.future.source.match(/\d{4}-\d{4}/)?.[0] ?? 'mid-century'} (model projection)` });
    }
  }

  if (siteRoutes?.length) {
    const truckM = siteRoutes.filter(r => r.mover === 'truck' && !r.blocked).reduce((s, r) => s + r.perDay, 0);
    if (truckM > 0) {
      const kmYear = (truckM / 1000) * WORK_DAYS;
      const years = EARTH_KM / kmYear;
      if (years <= 1000) {
        const text = years >= 1.5 ? `Trucks drive around the Earth every ${fmt(years)} years`
          : years >= 0.75 ? 'Trucks drive around the Earth every year'
          : `Trucks drive around the Earth ${fmt(1 / years)} times a year`;
        out.push({ id: 'trucks', icon: 'truck', text, detail: `${fmt(truckM / 1000, 1)} km a day over ${WORK_DAYS} working days` });
      }
    }
    const walkM = siteRoutes.filter(r => r.mover === 'person' && !r.blocked).reduce((s, r) => s + r.perDay, 0);
    if (walkM >= 1000) out.push({ id: 'walk', icon: 'footprints', text: walkM >= 10000 ? 'Lots of walking between buildings' : 'Some walking between buildings', detail: `${fmt(walkM / 1000, 1)} km walked a day` });
  }
  return out;
}
