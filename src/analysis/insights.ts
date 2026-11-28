import type { Mover, Project } from '../core/types';
import { resolvedBuildings } from '../core/site';
import { sunTimes } from '../env/sun';
import { routeSiteMemo, siteCrossingsMemo, type SiteRoute } from './siteRoute';

// Playful but honest site statistics. Every card is derived from the layout (routes, buildings, flows) or the
// stored climate; an input that is missing means the card is left out. Assumptions are stated on the card.

export type InsightIcon = 'route' | 'walk' | 'co2' | 'cross' | 'sun' | 'snow' | 'solar' | 'far' | 'closer';
export interface Insight { id: string; icon: InsightIcon; headline: string; detail: string; assumption: string }

export const WORKING_DAYS = 250;
/** kg CO2 per vehicle-km at the point of use. */
export const EMISSION_KG_PER_KM: Partial<Record<Mover, number>> = { truck: 0.9, forklift: 0.5, agv: 0, tugger: 0 };
const EARTH_KM = 40075, MARATHON_KM = 42.195, STOCKHOLM_MALMO_KM = 610;
const DEFAULT_SHIFT = { start: 7 * 60, end: 16 * 60 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PV = { usable: 0.6, efficiency: 0.18, performance: 0.8 };

const nf = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }).replace(/,/g, ' ');
const sig = (n: number) => nf(n, n >= 100 ? 0 : n >= 10 ? 1 : 2);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.round(m % 60)).padStart(2, '0')}`;

const live = (r: SiteRoute) => !r.blocked && r.perDay > 0;

function distanceCard(routes: SiteRoute[]): Insight | null {
  const v = routes.filter(r => live(r) && r.mover !== 'person');
  if (!v.length) return null;
  const km = v.reduce((s, r) => s + r.perDay, 0) * WORKING_DAYS / 1000;
  let detail: string;
  if (km >= EARTH_KM / 60) detail = `Vehicles drive ${nf(km)} km a year: once round the Earth every ${sig(EARTH_KM / km)} years.`;
  else if (km >= STOCKHOLM_MALMO_KM / 4) detail = `Vehicles drive ${nf(km)} km a year: Stockholm to Malmö ${sig(km / STOCKHOLM_MALMO_KM)} times.`;
  else detail = `Vehicles drive ${sig(km)} km a year: ${sig(km / MARATHON_KM)} marathons.`;
  return { id: 'vehicle-km', icon: 'route', headline: 'Vehicles cover real distance', detail,
    assumption: `Sum of each vehicle flow's route length x round trips per day, over ${WORKING_DAYS} working days. Aircraft towing included.` };
}

function walkCard(routes: SiteRoute[]): Insight | null {
  const p = routes.filter(r => live(r) && r.mover === 'person');
  if (!p.length) return null;
  const km = p.reduce((s, r) => s + r.perDay, 0) / 1000;
  const marathons = km * WORKING_DAYS / MARATHON_KM;
  return { id: 'people-walk', icon: 'walk', headline: 'People walk it every day',
    detail: `Together ${nf(km, 1)} km a day: ${sig(marathons)} marathons a year.`,
    assumption: `Each person flow counts its route length x round trips per day, summed over flows (one walker per trip). ${WORKING_DAYS} working days; marathon = ${MARATHON_KM} km.` };
}

function co2Card(routes: SiteRoute[]): Insight | null {
  const fuelled = routes.filter(r => live(r) && r.mover in EMISSION_KG_PER_KM);
  if (!fuelled.length) return null;
  const kg = fuelled.reduce((s, r) => s + (r.perDay / 1000) * (EMISSION_KG_PER_KM[r.mover] ?? 0), 0) * WORKING_DAYS;
  const t = kg / 1000;
  const detail = kg === 0 ? 'Internal transport emits 0 kg CO2 a year at the point of use.'
    : `Internal transport emits ${t >= 1 ? nf(t, 1) + ' t' : nf(kg) + ' kg'} CO2 a year.`;
  return { id: 'co2', icon: 'co2', headline: kg === 0 ? 'Transport runs clean on site' : 'Fuel moves the factory', detail,
    assumption: `Per km: truck 0.9 kg (diesel), forklift 0.5 kg (LPG), AGV and tugger 0 at use (electric, so the grid mix is not counted). ${WORKING_DAYS} working days.` };
}

function crossingCard(p: Project, routes: SiteRoute[]): Insight | null {
  const crossings = siteCrossingsMemo(routes);
  if (!crossings.length) return null;
  const trips = new Map(p.site.flows.map(f => [f.id, f.tripsPerDay]));
  const name = new Map(routes.map(r => [r.flowId, r.name]));
  const pairs = new Map<string, { a: string; b: string; spots: number }>();
  for (const c of crossings) {
    const k = c.a + '|' + c.b;
    const e = pairs.get(k) ?? { a: c.a, b: c.b, spots: 0 };
    e.spots++;
    pairs.set(k, e);
  }
  let best: { a: string; b: string; spots: number; meets: number } | null = null;
  for (const e of pairs.values()) {
    const meets = (trips.get(e.a) ?? 0) * 2 * (trips.get(e.b) ?? 0) * 2;
    if (!best || meets > best.meets) best = { ...e, meets };
  }
  if (!best || best.meets <= 0) return null;
  return { id: 'busiest-crossing', icon: 'cross', headline: 'A busy place to meet',
    detail: `${name.get(best.a)} and ${name.get(best.b)} cross at ${best.spots} ${best.spots === 1 ? 'spot' : 'spots'}, up to ${nf(best.meets)} passes a day.`,
    assumption: 'Passes = vehicle passings x walker passings per day, if every trip crossed the same spot at a different time. A ceiling, not a count of near misses.' };
}

function longestCards(p: Project, routes: SiteRoute[]): { far?: Insight; closer?: Insight } {
  const v = routes.filter(r => live(r) && r.mover !== 'person' && r.legs.length);
  const out: { far?: Insight; closer?: Insight } = {};
  if (v.length) {
    const r = v.reduce((a, b) => (b.length > a.length ? b : a));
    out.far = { id: 'longest-route', icon: 'far', headline: 'The longest haul',
      detail: `${r.name} runs ${nf(r.length)} m one way (${r.legs[0].from} to ${r.legs[r.legs.length - 1].to}).`,
      assumption: 'Routed length along drivable surfaces from the first stop to the last, one way.' };
  }
  const trips = new Map(p.site.flows.map(f => [f.id, f.tripsPerDay]));
  let best: { from: string; to: string; length: number; perDay: number } | null = null;
  for (const r of v) for (const l of r.legs) {
    if (l.blocked || l.from === l.to) continue;
    const perDay = l.length * (trips.get(r.flowId) ?? 0) * 2;
    if (!best || perDay > best.perDay) best = { from: l.from, to: l.to, length: l.length, perDay };
  }
  if (best && best.perDay > 0) {
    out.closer = { id: 'closer-pair', icon: 'closer', headline: 'These two could sit closer',
      detail: `${best.from} and ${best.to} are ${nf(best.length)} m apart and cost ${nf(best.perDay)} m of driving a day.`,
      assumption: 'The vehicle leg with the most metres a day (length x round trips). Moving its two ends nearer cuts the most travel.' };
  }
  return out;
}

const localMinutes = (t: number, tz: string | undefined, lon: number): number => {
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t));
      const g = (k: string) => Number(parts.find(x => x.type === k)?.value);
      return g('hour') * 60 + g('minute');
    } catch { /* fall through to solar time */ }
  }
  const d = new Date(t + (lon / 15) * 3600000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

function monthRange(ms: number[]): string {
  if (ms.length === 12) return 'all year';
  const set = new Set(ms);
  const start = ms.find(m => !set.has((m + 11) % 12)) ?? ms[0];
  let n = 0;
  while (set.has((start + n) % 12) && n < 12) n++;
  const end = (start + n - 1) % 12;
  return n === 1 ? MONTHS[start] : `${MONTHS[start]}–${MONTHS[end]}`;
}

function daylightCard(p: Project): Insight | null {
  const loc = p.site.location;
  if (!loc) return null;
  const shift = p.day ? { start: p.day.start, end: p.day.end } : DEFAULT_SHIFT;
  const year = new Date().getUTCFullYear();
  const darkStart: number[] = [], darkEnd: number[] = [];
  for (let m = 0; m < 12; m++) {
    const st = sunTimes(loc.lat, loc.lon, Date.UTC(year, m, 15, 12));
    if (st.polar === 'night') { darkStart.push(m); darkEnd.push(m); continue; }
    if (st.polar === 'day' || st.sunrise == null || st.sunset == null) continue;
    if (shift.start < localMinutes(st.sunrise, loc.timeZone, loc.lon)) darkStart.push(m);
    if (shift.end > localMinutes(st.sunset, loc.timeZone, loc.lon)) darkEnd.push(m);
  }
  const bits: string[] = [];
  if (darkStart.length) bits.push(`${hhmm(shift.start)} start is before sunrise ${monthRange(darkStart)}`);
  if (darkEnd.length) bits.push(`${hhmm(shift.end)} finish is after sunset ${monthRange(darkEnd)}`);
  const headline = darkStart.length ? 'Morning shift starts in darkness' : darkEnd.length ? 'Evening shift ends in darkness' : 'Shifts run in daylight';
  const detail = bits.length ? bits.join('; ') + '.' : `The sun is up for the whole ${hhmm(shift.start)}–${hhmm(shift.end)} shift all year.`;
  return { id: 'daylight', icon: 'sun', headline, detail,
    assumption: `Compared on the 15th of each month at ${loc.name || 'the site'} (${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)}). Shift ${hhmm(shift.start)}–${hhmm(shift.end)}${p.day ? ' from the day settings' : ' assumed, as no working day is set'}. Sunrise and sunset, not twilight; ${loc.timeZone ? 'local time zone ' + loc.timeZone : 'mean solar time, without daylight saving'}.` };
}

function heatingCard(p: Project): Insight | null {
  const c = p.site.location?.climate;
  if (!c) return null;
  const hdd = c.heatingDegreeDays;
  const cls = hdd < 1500 ? 'Mild winters' : hdd < 3000 ? 'Cold winters' : 'Long, hard winters';
  return { id: 'heating', icon: 'snow', headline: cls,
    detail: `${nf(hdd)} heating degree-days a year, ${nf(c.snowDays)} snow days, mean ${nf(c.tempMeanC, 1)} °C.`,
    assumption: `${c.source}. Heating degree-days sum (18 °C minus daily mean) over days at or below 15 °C. Classes: under 1500 mild, under 3000 cold, above that hard.` };
}

function solarCard(p: Project): Insight | null {
  const c = p.site.location?.climate;
  if (!c || !(c.radiationKWhM2 > 0)) return null;
  const roof = resolvedBuildings(p).reduce((s, b) => s + b.doc.hall.width * b.doc.hall.depth, 0);
  if (!(roof > 0)) return null;
  const kwh = roof * PV.usable * c.radiationKWhM2 * PV.efficiency * PV.performance;
  const detail = `Roofs of ${nf(roof)} m² could yield about ${kwh >= 1e6 ? nf(kwh / 1e6, 1) + ' GWh' : nf(kwh / 1000) + ' MWh'} a year.`;
  return { id: 'solar', icon: 'solar', headline: 'Roofs could catch the sun', detail,
    assumption: `Roof area is the sum of hall footprints. ${Math.round(PV.usable * 100)}% usable, ${Math.round(PV.efficiency * 100)}% panel efficiency, ${Math.round(PV.performance * 100)}% system performance, on ${nf(c.radiationKWhM2)} kWh/m² a year of horizontal sunlight (${c.source}). Flat estimate, not a design.` };
}

export function siteInsights(p: Project): Insight[] {
  const routes = routeSiteMemo(p);
  const { far, closer } = longestCards(p, routes);
  const cards = [
    distanceCard(routes), walkCard(routes), co2Card(routes), crossingCard(p, routes),
    far, closer, daylightCard(p), solarCard(p), heatingCard(p),
  ];
  return cards.filter((c): c is Insight => !!c).slice(0, 8);
}
