import { describe, expect, it } from 'vitest';
import type { ClimateSummary } from '../core/types';
import { useStore } from '../core/store';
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

  it('drops the previous climate when the site moves somewhere else', async () => {
    const st = useStore.getState();
    const here = { lat: 58.41, lon: 15.62, name: 'Here', northDeg: 0, climate: stored };
    st.apply({ t: 'setSite', site: { ...st.project.site, location: here } });
    await useEnvStore.getState().loadClimate(here);
    expect(useEnvStore.getState().climate).toBe(stored);
    const s2 = useStore.getState();
    s2.apply({ t: 'setSite', site: { ...s2.project.site, location: { ...here, northDeg: 20 } } });
    expect(useEnvStore.getState().climate).toBe(stored);
    const s3 = useStore.getState();
    s3.apply({ t: 'setSite', site: { ...s3.project.site, location: { lat: 57.9, lon: 12.38, name: 'There', northDeg: 0 } } });
    expect(useEnvStore.getState()).toMatchObject({ climate: null, status: 'idle' });
  });
});
