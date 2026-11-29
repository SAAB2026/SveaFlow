import { describe, expect, it } from 'vitest';
import {
  compass8, compassToSite, haversine, lonLatToSite, lonLatToTile, metresPerDegree, northArrow, parseLatLon,
  siteAnchor, siteBearing, siteToLonLat, tileBounds, tileToLonLat, tileUrl,
} from './geo';

describe('parseLatLon', () => {
  const near = (r: { lat: number; lon: number } | null, lat: number, lon: number) => {
    expect(r).not.toBeNull();
    expect(r!.lat).toBeCloseTo(lat, 3);
    expect(r!.lon).toBeCloseTo(lon, 3);
  };
  it('reads decimal pairs', () => {
    near(parseLatLon('58.41, 15.62'), 58.41, 15.62);
    near(parseLatLon('58.41,15.62'), 58.41, 15.62);
    near(parseLatLon('  58.41 15.62 '), 58.41, 15.62);
    near(parseLatLon('-33.9, 18.4'), -33.9, 18.4);
    near(parseLatLon('40.7128; -74.006'), 40.7128, -74.006);
  });
  it('reads degrees, minutes, seconds and hemispheres', () => {
    near(parseLatLon("58°24'N 15°37'E"), 58.4, 15 + 37 / 60);
    near(parseLatLon('58°24′36″N, 15°37′12″E'), 58.41, 15.62);
    near(parseLatLon("33°55'S 18°25'E"), -(33 + 55 / 60), 18 + 25 / 60);
    near(parseLatLon('N 58.41 E 15.62'), 58.41, 15.62);
    near(parseLatLon('58.41N 15.62W'), 58.41, -15.62);
    near(parseLatLon("15°37'E 58°24'N"), 58.4, 15 + 37 / 60);
  });
  it('rejects names and out-of-range values', () => {
    expect(parseLatLon('Linköping')).toBeNull();
    expect(parseLatLon('Stockholm 59')).toBeNull();
    expect(parseLatLon('100, 20')).toBeNull();
    expect(parseLatLon('45, 200')).toBeNull();
    expect(parseLatLon('58.41')).toBeNull();
    expect(parseLatLon('')).toBeNull();
  });
});

describe('metric conversions', () => {
  it('knows the size of a degree', () => {
    expect(metresPerDegree(0).lat).toBeCloseTo(110574, -1);
    expect(metresPerDegree(0).lon).toBeCloseTo(111320, -1);
    expect(metresPerDegree(60).lon).toBeGreaterThan(55700);
    expect(metresPerDegree(60).lon).toBeLessThan(55900);
  });

  it('maps north to site -y with aligned axes, and honours northDeg', () => {
    const loc = { lat: 58.41, lon: 15.62, northDeg: 0 };
    const north1km = 58.41 + 1000 / metresPerDegree(58.41).lat;
    const p = lonLatToSite(15.62, north1km, loc);
    expect(p.x).toBeCloseTo(0, 6);
    expect(p.y).toBeCloseTo(-1000, 3);
    const q = lonLatToSite(15.62, north1km, { ...loc, northDeg: 90 }, { x: 50, y: 50 });
    expect(q.x).toBeCloseTo(1050, 3); // site +x points north
    expect(q.y).toBeCloseTo(50, 3);
  });

  it('round-trips site and lon/lat', () => {
    const loc = { lat: 58.41, lon: 15.62, northDeg: 30 };
    const anchor = siteAnchor({ width: 300, depth: 200 });
    const ll = siteToLonLat({ x: 12, y: 240 }, loc, anchor);
    const back = lonLatToSite(ll.lon, ll.lat, loc, anchor);
    expect(back.x).toBeCloseTo(12, 6);
    expect(back.y).toBeCloseTo(240, 6);
  });

  it('agrees on compass and site directions', () => {
    expect(siteBearing({ x: 0, y: -1 }, 0)).toBeCloseTo(0, 9);
    expect(siteBearing({ x: 1, y: 0 }, 0)).toBeCloseTo(90, 9);
    expect(siteBearing({ x: 1, y: 0 }, 90)).toBeCloseTo(0, 9);
    const n = northArrow(90);
    expect(n.x).toBeCloseTo(1, 9);
    expect(n.y).toBeCloseTo(0, 9);
    expect(siteBearing(compassToSite(1, 0, 45), 45)).toBeCloseTo(90, 9);
    expect(compass8(224)).toBe('SW');
    expect(compass8(359)).toBe('N');
  });

  it('measures great-circle distance', () => {
    expect(haversine({ lat: 58.41, lon: 15.62 }, { lat: 59.3293, lon: 18.0686 }) / 1000).toBeCloseTo(173.9, 0);
    expect(haversine({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(111195, -1);
  });
});

describe('tile math', () => {
  it('finds the tile under a point', () => {
    expect(lonLatToTile(0, 0, 1)).toEqual({ x: 1, y: 1 });
    const t = lonLatToTile(15.62, 58.41, 12);
    expect(Math.floor(t.x)).toBe(2225);
    expect(Math.floor(t.y)).toBe(1224);
  });

  it('gives tile bounds that contain the point', () => {
    const t = lonLatToTile(15.62, 58.41, 15);
    const b = tileBounds(Math.floor(t.x), Math.floor(t.y), 15);
    expect(b.west).toBeLessThan(15.62);
    expect(b.east).toBeGreaterThan(15.62);
    expect(b.south).toBeLessThan(58.41);
    expect(b.north).toBeGreaterThan(58.41);
    const world = tileBounds(0, 0, 0);
    expect(world.west).toBe(-180);
    expect(world.east).toBe(180);
    expect(world.north).toBeCloseTo(85.0511, 3);
  });

  it('inverts tile coordinates', () => {
    const t = lonLatToTile(-74.006, 40.7128, 10);
    const ll = tileToLonLat(t.x, t.y, 10);
    expect(ll.lon).toBeCloseTo(-74.006, 6);
    expect(ll.lat).toBeCloseTo(40.7128, 6);
    expect(tileUrl('https://t.example/{z}/{x}/{y}.pbf', 2225, 1224, 12)).toBe('https://t.example/12/2225/1224.pbf');
    expect(tileUrl('https://t.example/{z}/{x}/{y}.pbf', -1, 3, 2)).toBe('https://t.example/2/3/3.pbf');
  });
});
