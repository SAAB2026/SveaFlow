import { describe, expect, it } from 'vitest';
import { applyProjection, climateKey, fetchClimate, prevailingWind, sectorOf, speedClass, summarizeArchive, type ArchivePayload, type ProjectionPayload } from './climate';

function archive(days: number, opts: { temp: number; dir: number; ws: number; snowEvery?: number; gust?: number }): ArchivePayload {
  const n = days * 24;
  return {
    timezone: 'Europe/Stockholm',
    elevation: 61,
    hourly: {
      wind_speed_10m: Array.from({ length: n }, () => opts.ws),
      wind_direction_10m: Array.from({ length: n }, () => opts.dir),
      temperature_2m: Array.from({ length: n }, () => opts.temp),
    },
    daily: {
      time: Array.from({ length: days }, (_, i) => new Date(Date.UTC(2021, 0, 1 + i)).toISOString().slice(0, 10)),
      temperature_2m_mean: Array.from({ length: days }, () => opts.temp),
      snowfall_sum: Array.from({ length: days }, (_, i) => (opts.snowEvery && i % opts.snowEvery === 0 ? 2 : 0)),
      shortwave_radiation_sum: Array.from({ length: days }, () => 10),
      wind_gusts_10m_max: Array.from({ length: days }, () => opts.gust ?? 12),
    },
  };
}

describe('wind sectors', () => {
  it('bins directions into 16 sectors from north', () => {
    expect(sectorOf(0)).toBe(0);
    expect(sectorOf(11.2)).toBe(0);
    expect(sectorOf(11.3)).toBe(1);
    expect(sectorOf(350)).toBe(0);
    expect(sectorOf(270)).toBe(12);
    expect(sectorOf(-90)).toBe(12);
  });
  it('bins speeds into four classes', () => {
    expect([0.5, 1.5, 4.9, 5, 9.9, 10, 25].map(speedClass)).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });
});

describe('summarizeArchive', () => {
  it('computes the summary from daily and hourly series', () => {
    const c = summarizeArchive(archive(1461, { temp: 0, dir: 270, ws: 6, snowEvery: 10, gust: 22 }), '2026-11-27')!;
    const years = 1461 / 365.25;
    expect(c.tempMeanC).toBe(0);
    expect(c.heatingDegreeDays).toBe(Math.round((18 * 1461) / years));
    expect(c.snowDays).toBe(Math.round(Math.ceil(1461 / 10) / years));
    expect(c.stormDays).toBeCloseTo(365.3, 1);
    expect(c.radiationKWhM2).toBe(Math.round((10 * 1461) / 3.6 / years));
    expect(c.windRose[12][2]).toBe(1);
    expect(c.coldWindRose![12]).toBe(1);
    expect(c.windRose.flat().reduce((s, v) => s + v, 0)).toBeCloseTo(1, 6);
    expect(c.source).toBe('Open-Meteo historical weather 2021-2024');
    expect(prevailingWind(c)).toMatchObject({ sector: 12, bearingDeg: 270, share: 1 });
  });

  it('skips warm days in heating degree-days and leaves warm wind out of the cold rose', () => {
    const c = summarizeArchive(archive(730, { temp: 16, dir: 90, ws: 8 }))!;
    expect(c.heatingDegreeDays).toBe(0);
    expect(c.coldWindRose!.every(v => v === 0)).toBe(true);
    expect(c.windRose[4][2]).toBe(1);
  });

  it('reads unix-time days (local midnight) as calendar years', () => {
    const a = archive(730, { temp: 3, dir: 180, ws: 2 });
    // Stockholm local midnight 2021-01-01 is 2020-12-31T23:00Z
    a.daily.time = a.daily.time.map((_, i) => Date.UTC(2021, 0, 1 + i) / 1000 - 3600);
    expect(summarizeArchive(a)!.source).toBe('Open-Meteo historical weather 2021-2022');
  });

  it('refuses too little data', () => {
    expect(summarizeArchive(archive(100, { temp: 5, dir: 0, ws: 3 }))).toBeNull();
  });
});

describe('applyProjection', () => {
  it('shifts observed values by the model change', () => {
    const obsTemps = Array.from({ length: 1461 }, () => 10);
    const obs = summarizeArchive(archive(1461, { temp: 10, dir: 0, ws: 3, snowEvery: 20 }))!;
    const time: string[] = [], t: number[] = [], snow: number[] = [];
    for (let d = Date.UTC(2015, 0, 1); d <= Date.UTC(2050, 11, 31); d += 86400000) {
      const iso = new Date(d).toISOString().slice(0, 10);
      time.push(iso);
      const future = iso >= '2041-01-01';
      t.push(future ? 6 : 4);
      snow.push(!future && new Date(d).getUTCDate() === 1 ? 3 : 0); // 12 snow days a year now, none later
    }
    const proj: ProjectionPayload = { daily: { time, temperature_2m_mean: t, snowfall_sum: snow } };
    const f = applyProjection(obs, obsTemps, proj, 1461 / 365.25)!;
    expect(f.tempMeanC).toBeCloseTo(12, 6);
    expect(f.heatingDegreeDays).toBe(Math.round((6 * 1461) / (1461 / 365.25)));
    expect(f.snowDays).toBe(Math.max(0, obs.snowDays - 12));
    expect(f.source).toContain('2041-2050');
  });
});

describe('fetchClimate', () => {
  it('rejects invalid coordinates without throwing', async () => {
    await expect(fetchClimate(120, 10)).resolves.toMatchObject({ climate: null, reason: 'invalid location' });
  });
  it('keys the cache by rounded coordinates', () => {
    expect(climateKey(58.4123, 15.6249)).toBe(climateKey(58.41, 15.62));
  });
});
