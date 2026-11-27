import { describe, expect, it } from 'vitest';
import { lightClass, solarNoon, solarPosition, solsticeNoon, sunDirection, sunPath, sunTimes } from './sun';

const LKP = { lat: 58.41, lon: 15.62 };
const HOUR = 3600000;

describe('solarPosition', () => {
  it('matches Linköping solstice noon elevations', () => {
    const june = solarPosition(LKP.lat, LKP.lon, solsticeNoon(LKP.lon, 2026, 'june'));
    const dec = solarPosition(LKP.lat, LKP.lon, solsticeNoon(LKP.lon, 2026, 'december'));
    expect(Math.abs(june.elevationDeg - 55.0)).toBeLessThan(0.5);
    expect(Math.abs(dec.elevationDeg - 8.1)).toBeLessThan(0.5);
  });

  it('puts the noon sun due south in the north and due north in the south', () => {
    expect(solarPosition(LKP.lat, LKP.lon, solsticeNoon(LKP.lon, 2026, 'june')).azimuthDeg).toBeCloseTo(180, 0);
    const cape = solarPosition(-33.92, 18.42, solarNoon(18.42, Date.UTC(2026, 5, 21, 12)));
    expect(Math.min(cape.azimuthDeg, 360 - cape.azimuthDeg)).toBeLessThan(1);
  });

  it('rises in the east and sets in the west', () => {
    const noon = solsticeNoon(LKP.lon, 2026, 'june');
    expect(solarPosition(LKP.lat, LKP.lon, noon - 6 * HOUR).azimuthDeg).toBeLessThan(110);
    expect(solarPosition(LKP.lat, LKP.lon, noon + 6 * HOUR).azimuthDeg).toBeGreaterThan(250);
  });

  it('accepts Date and number', () => {
    const t = Date.UTC(2026, 2, 20, 11);
    expect(solarPosition(10, 20, new Date(t))).toEqual(solarPosition(10, 20, t));
  });
});

describe('sunTimes', () => {
  it('gives Linköping a long midsummer day and a short midwinter day', () => {
    const june = sunTimes(LKP.lat, LKP.lon, Date.UTC(2026, 5, 21, 12));
    const dec = sunTimes(LKP.lat, LKP.lon, Date.UTC(2026, 11, 21, 12));
    expect(june.polar).toBeNull();
    expect(june.dayLengthH).toBeGreaterThan(18.2);
    expect(june.dayLengthH).toBeLessThan(18.9);
    expect(dec.dayLengthH).toBeGreaterThan(5.8);
    expect(dec.dayLengthH).toBeLessThan(6.4);
    // sunrise about 01:3x UTC (03:3x local summer time)
    expect(new Date(june.sunrise!).getUTCHours()).toBe(1);
    expect(june.dawn!).toBeLessThan(june.sunrise!);
    // further north civil twilight lasts all night at midsummer
    expect(sunTimes(63.83, 20.26, Date.UTC(2026, 5, 21, 12)).dawn).toBeNull();
    expect(dec.dawn).not.toBeNull();
    expect(dec.dawn!).toBeLessThan(dec.sunrise!);
  });

  it('reports polar day and night above the Arctic Circle', () => {
    expect(sunTimes(67.85, 20.23, Date.UTC(2026, 5, 21, 12))).toMatchObject({ polar: 'day', dayLengthH: 24, sunrise: null });
    expect(sunTimes(67.85, 20.23, Date.UTC(2026, 11, 21, 12))).toMatchObject({ polar: 'night', dayLengthH: 0, sunset: null });
  });

  it('gives about 12 hours at the equator on the equinox', () => {
    const t = sunTimes(0, 0, Date.UTC(2026, 2, 20, 12));
    expect(t.dayLengthH).toBeGreaterThan(12.0);
    expect(t.dayLengthH).toBeLessThan(12.2);
  });

  it('has the sun on the apparent horizon at sunrise and sunset', () => {
    const t = sunTimes(LKP.lat, LKP.lon, Date.UTC(2026, 3, 10, 12));
    expect(Math.abs(solarPosition(LKP.lat, LKP.lon, t.sunrise!).elevationDeg + 0.833)).toBeLessThan(0.05);
    expect(Math.abs(solarPosition(LKP.lat, LKP.lon, t.sunset!).elevationDeg + 0.833)).toBeLessThan(0.05);
  });
});

describe('sunDirection', () => {
  const noon = solsticeNoon(LKP.lon, 2026, 'june');
  it('points south and up at noon with compass-aligned site axes', () => {
    const [x, y, z] = sunDirection(LKP.lat, LKP.lon, noon, 0);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
    expect(Math.abs(x)).toBeLessThan(0.02);
    expect(z).toBeGreaterThan(0.5);
    expect(y).toBeCloseTo(Math.sin((55 * Math.PI) / 180), 1);
  });
  it('honours northDeg (90: site +x points north, so the noon sun is towards -x)', () => {
    const [x, , z] = sunDirection(LKP.lat, LKP.lon, noon, 90);
    expect(x).toBeLessThan(-0.5);
    expect(Math.abs(z)).toBeLessThan(0.02);
  });
});

describe('sunPath and lightClass', () => {
  it('samples 48 half-hours with the peak at solar noon', () => {
    const path = sunPath(LKP.lat, LKP.lon, Date.UTC(2026, 5, 21, 12));
    expect(path).toHaveLength(48);
    expect(path[1].t - path[0].t).toBe(30 * 60000);
    const peak = path.reduce((a, b) => (b.elevationDeg > a.elevationDeg ? b : a));
    expect(path.indexOf(peak)).toBe(24);
  });
  it('classifies light', () => {
    expect(lightClass(10)).toBe('sun');
    expect(lightClass(-0.5)).toBe('sun');
    expect(lightClass(-3)).toBe('twilight');
    expect(lightClass(-6)).toBe('twilight');
    expect(lightClass(-12)).toBe('dark');
  });
});
