import { describe, expect, it } from 'vitest';
import { forecastUrl, nextChange, outdoorVerdict, parseForecast, skyOf, type WeatherHour } from './weather';

const calm: WeatherHour = { time: '2026-11-28T10:00', tempC: 5, precipMm: 0, snowCm: 0, code: 1, windMs: 3, gustMs: 5 };

describe('outdoorVerdict', () => {
  it('is ready in calm, dry weather', () => {
    expect(outdoorVerdict(calm)).toEqual({ status: 'ready', reasons: [] });
  });
  it('is tight in strong gusts, rain, snow, fog or severe cold', () => {
    expect(outdoorVerdict({ ...calm, gustMs: 11 }).status).toBe('tight');
    expect(outdoorVerdict({ ...calm, precipMm: 1.2, code: 61 }).status).toBe('tight');
    expect(outdoorVerdict({ ...calm, snowCm: 0.4, code: 71 }).status).toBe('tight');
    expect(outdoorVerdict({ ...calm, code: 45 }).status).toBe('tight');
    expect(outdoorVerdict({ ...calm, tempC: -14 }).status).toBe('tight');
  });
  it('is blocked in storm gusts, thunder or freezing rain, and keeps every reason', () => {
    const v = outdoorVerdict({ ...calm, gustMs: 18, precipMm: 2 });
    expect(v.status).toBe('blocked');
    expect(v.reasons).toHaveLength(2);
    expect(outdoorVerdict({ ...calm, code: 95 }).status).toBe('blocked');
    expect(outdoorVerdict({ ...calm, code: 67, tempC: -1, precipMm: 1 }).status).toBe('blocked');
  });
});

describe('forecast parsing', () => {
  const payload = {
    timezone: 'Europe/Stockholm',
    current: { time: '2026-11-28T09:30', temperature_2m: 0.1, precipitation: 0, snowfall: 0, weather_code: 3, wind_speed_10m: 1.6, wind_direction_10m: 165, wind_gusts_10m: 2.7 },
    hourly: {
      time: ['2026-11-28T09:00', '2026-11-28T10:00', '2026-11-28T11:00'],
      temperature_2m: [0, 0.4, 1.3], precipitation: [0, 0, 0.8], snowfall: [0, 0, 0], weather_code: [3, 3, 61],
      wind_speed_10m: [1.6, 2, 3], wind_gusts_10m: [2.7, 3, 4],
    },
  };
  it('reads current conditions and the coming hours', () => {
    const w = parseForecast(payload, 1)!;
    expect(w.now).toMatchObject({ tempC: 0.1, code: 3, windFromDeg: 165, gustMs: 2.7 });
    expect(w.hours).toHaveLength(3);
    expect(w.timeZone).toBe('Europe/Stockholm');
    expect(skyOf(w.now.code).label).toBe('Overcast');
  });
  it('warns about the first hour that gets worse', () => {
    expect(nextChange(parseForecast(payload)!)).toEqual({ status: 'tight', at: '11:00' });
  });
  it('returns null without current conditions', () => {
    expect(parseForecast({})).toBeNull();
  });
  it('asks for metres per second in the site time zone', () => {
    const u = forecastUrl(58.4138, 15.6256);
    expect(u).toContain('latitude=58.414');
    expect(u).toContain('wind_speed_unit=ms');
    expect(u).toContain('timezone=auto');
  });
});
