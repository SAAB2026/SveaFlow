import { describe, expect, it } from 'vitest';
import type { ClimateSummary } from '../core/types';
import { useEnvStore } from './envStore';

const stored: ClimateSummary = {
  source: 'stored', fetched: '2026-01-01', tempMeanC: 7, heatingDegreeDays: 3800, snowDays: 30, stormDays: 3,
  radiationKWhM2: 980, windRose: Array.from({ length: 16 }, () => [0.01, 0.03, 0.015, 0.0075]),
};

describe('envStore', () => {
  it('uses the summary stored with the project without fetching', async () => {
    await useEnvStore.getState().loadClimate({ lat: 58.41, lon: 15.62, name: 'Test', northDeg: 0, climate: stored });
    expect(useEnvStore.getState()).toMatchObject({ status: 'ready', climate: stored, reason: null });
  });

  it('reports a failed load instead of throwing', async () => {
    await useEnvStore.getState().loadClimate({ lat: 200, lon: 15.62, name: 'Nowhere', northDeg: 0 });
    expect(useEnvStore.getState()).toMatchObject({ status: 'offline', climate: null, reason: 'invalid location' });
  });

  it('toggles overlays and advances the clock only while playing', () => {
    const s = useEnvStore.getState();
    s.toggleOverlay('wind');
    expect(useEnvStore.getState().overlay).toBe('wind');
    s.toggleOverlay('wind');
    expect(useEnvStore.getState().overlay).toBeNull();
    s.setTime(Date.UTC(2026, 5, 21, 10));
    s.advance(0.1);
    expect(useEnvStore.getState().timeUtc).toBe(Date.UTC(2026, 5, 21, 10));
    s.setPlaying(true);
    s.setSpeed(2);
    useEnvStore.getState().advance(0.25);
    expect(useEnvStore.getState().timeUtc).toBe(Date.UTC(2026, 5, 21, 10, 30));
  });
});
