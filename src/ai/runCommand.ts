import LZString from 'lz-string';
import { uid, useStore } from '../core/store';
import { commitActive, resolvedBuildings } from '../core/site';
import { goTo } from '../nav/goTo';
import { jumpPlaces, proposeRoute, type AppCommand, type ExportKind } from './commands';
import type { Place } from '../nav/place';
import { LENSES, availableLenses, useLens } from '../render/look/lensStore';
import { useSimStore } from '../sim/simStore';
import { useEnvStore } from '../env/envStore';
import { localMidnight, tzOffsetMin } from '../render/env/frame';
import { loadPreset, openPresets } from '../ui/PresetGallery';
import { getPreset } from '../data/presets';
import { handoff } from '../ui/handoff';
import { downloadText } from '../export/download';
import { exportPlanPdf, exportPlanPng, exportSitePlanPdf, exportSitePlanSvg } from '../export/pdf';
import { exportGlb } from '../export/glb';
import { scheduleCsv } from '../export/schedule';

// Runs an app command from the Ask bar against the live stores and says what happened in a few words.

export interface Ran {
  /** Short confirmation, e.g. "Traffic lens". */
  chip: string;
  /** The command opened something that needs the screen (a gallery, walk mode, a tour). */
  close?: boolean;
  /** Nothing happened; the chip says why. */
  fail?: boolean;
}

const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n: number) => String(n).padStart(2, '0');
const slug = (n: string) => n.trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'plan';
const fromCommand = (id: 'plan' | 'orbit' | 'walk' | 'present' | 'newBuilding' | 'importDrawing'): Place => ({ kind: 'command', id, label: id, path: '', icon: id });
const sitePlace = () => jumpPlaces(useStore.getState().project).find(p => p.kind === 'site');

/** Jump to the site first when a command only shows there (sun, wind, site exports). */
function toSite() {
  const v = useStore.getState().view;
  if (v === 'site') return;
  const site = sitePlace();
  if (site) goTo(site);
}

export function runPlace(place: Place): Ran {
  goTo(place);
  return { chip: place.kind === 'site' ? 'Site' : place.kind === 'world' ? 'Globe' : place.label };
}

async function exportFile(what: ExportKind) {
  const st = useStore.getState();
  const project = st.project, full = commitActive(project);
  const site = st.view === 'site' || st.view === 'world';
  switch (what) {
    case 'step': {
      const { layoutToStep } = await import('../export/step');
      downloadText(layoutToStep(full, { scope: site ? 'site' : 'building' }), `${slug(project.name)}.step`, 'model/step');
      return;
    }
    case 'sitePdf': await exportSitePlanPdf(full); return;
    case 'siteSvg': await exportSitePlanSvg(full); return;
    case 'planPdf': await exportPlanPdf(project); return;
    case 'planPng': await exportPlanPng(project); return;
    case 'glb': await exportGlb(); return;
    case 'csv': {
      downloadText(scheduleCsv(project), `${slug(project.name)}-schedule.csv`, 'text/csv');
      return;
    }
    case 'json': downloadText(JSON.stringify(full), `${slug(project.name)}.json`, 'application/json'); return;
    case 'link': {
      const strip = !!full.underlay && full.underlay.url.length > 1_000_000;
      const q = strip ? { ...full, underlay: undefined } : full;
      await navigator.clipboard.writeText(`${location.origin}/#p=${LZString.compressToEncodedURIComponent(JSON.stringify(q))}&v=${st.view}`);
      return;
    }
  }
}

const EXPORT_LABEL: Record<ExportKind, string> = {
  step: 'STEP file', sitePdf: 'Site plan PDF', siteSvg: 'Site plan SVG', planPdf: 'Plan PDF', planPng: 'Plan image',
  glb: '3D model', csv: 'Equipment list', json: 'Project file', link: 'Link copied',
};

function saveVersion(): string {
  const st = useStore.getState(), project = st.project;
  const siteScale = st.view === 'site' || st.view === 'world';
  const name = `Version ${project.proposals.length + 1}`;
  const snapshot = structuredClone({ hall: project.hall, zones: project.zones, items: project.items, flows: project.flows });
  const base = { id: uid('prop'), name, createdAt: Date.now(), author: 'user' as const, snapshot };
  const pr = siteScale
    ? { ...base, siteSnapshot: structuredClone({ site: project.site, buildings: resolvedBuildings(project), activeBuildingId: project.activeBuildingId }) }
    : { ...base, buildingId: project.activeBuildingId };
  st.apply({ t: 'setProposals', proposals: [...project.proposals, pr] }, `Save ${name}`);
  return name;
}

export function runAppCommand(cmd: AppCommand): Ran {
  const st = useStore.getState();
  switch (cmd.kind) {
    case 'goto': return runPlace(cmd.place);

    case 'view': {
      if (cmd.view === 'front') {
        const { width: w, depth: d, height: h } = st.project.hall;
        const r = Math.max(w, d * 0.6, 12) * 1.05;
        st.set({ view: 'orbit', placing: null, hover: null, focus: { kind: 'pose', pose: { position: [w / 2, Math.max(2.5, h * 0.55), d + r], target: [w / 2, h * 0.3, d / 2] }, t: Date.now() } });
        return { chip: 'Front view' };
      }
      goTo(fromCommand(cmd.view));
      return { chip: cmd.view === 'plan' ? 'Plan view' : cmd.view === 'walk' ? 'Walk · Esc to stop' : '3D view', close: cmd.view === 'walk' };
    }

    case 'lens': {
      const name = LENSES.find(l => l.id === cmd.lens)?.name ?? cmd.lens;
      if (!availableLenses(st.project).includes(cmd.lens)) {
        return { chip: cmd.lens === 'flow' ? 'Traffic needs a process flow' : 'Safety needs a door or exit', fail: true };
      }
      useLens.getState().setLens(cmd.lens);
      return { chip: cmd.lens === 'normal' ? 'Normal view' : `${name} lens` };
    }

    case 'sim': {
      const sim = useSimStore.getState();
      if (cmd.run === 'stop') {
        if (sim.on) sim.toggle();
        return { chip: 'Day stopped' };
      }
      const patch: { demandFactor?: 1 | 2 | 3; extraShift?: boolean } = {};
      if (cmd.demand) patch.demandFactor = cmd.demand;
      if (cmd.extraShift) patch.extraShift = true;
      if (Object.keys(patch).length) sim.setScenario(patch);
      if (!useSimStore.getState().on) useSimStore.getState().toggle();
      useSimStore.getState().play();
      const sc = useSimStore.getState().scenario;
      const extra = [sc.demandFactor > 1 ? `${sc.demandFactor}× demand` : '', sc.extraShift ? 'two shifts' : ''].filter(Boolean).join(', ');
      return { chip: extra ? `Day playing · ${extra}` : 'Day playing' };
    }

    case 'env': {
      const env = useEnvStore.getState();
      if (cmd.overlay === null) { env.setOverlay(null); return { chip: 'Overlay off' }; }
      const loc = st.project.site.location;
      toSite();
      env.setOverlay(cmd.overlay);
      let when = '';
      if (cmd.hour !== undefined || cmd.month !== undefined) {
        const tz = loc?.timeZone, lon = loc?.lon ?? 0;
        let t = env.timeUtc;
        if (cmd.month !== undefined) {
          const off = tzOffsetMin(t, tz, lon) * 60000;
          const d = new Date(t + off);
          const local = Date.UTC(d.getUTCFullYear(), cmd.month, 21, d.getUTCHours(), d.getUTCMinutes());
          t = local - tzOffsetMin(local, tz, lon) * 60000;
        }
        if (cmd.hour !== undefined) {
          const mid = localMidnight(t, tz, lon);
          const guess = mid + (cmd.hour * 60 + (cmd.minute ?? 0)) * 60000;
          // Correct for a clock change between midnight and the requested hour.
          t = guess + (tzOffsetMin(mid, tz, lon) - tzOffsetMin(guess, tz, lon)) * 60000;
        }
        env.setPlaying(false);
        env.setTime(t);
        when = [cmd.hour !== undefined ? `${pad(cmd.hour)}:${pad(cmd.minute ?? 0)}` : '', cmd.month !== undefined ? MONTH[cmd.month] : ''].filter(Boolean).join(', ');
      }
      useStore.getState().set({ panel: 'env' });
      const name = cmd.overlay === 'sun' ? 'Sun' : cmd.overlay === 'wind' ? 'Wind' : cmd.overlay === 'solar' ? 'Solar roofs' : 'Climate';
      return { chip: when ? `${name} · ${when}` : name };
    }

    case 'presets': {
      const pr = cmd.id ? getPreset(cmd.id) : undefined;
      if (pr) { loadPreset(pr.id); return { chip: `${pr.name} loaded`, close: true }; }
      openPresets();
      return { chip: 'Presets', close: true };
    }

    case 'flows': {
      st.set(cmd.on ? { showFlow: true, animateFlow: true, panel: 'flow' } : { showFlow: false, animateFlow: false, panel: st.panel === 'flow' ? 'none' : st.panel });
      return { chip: cmd.on ? 'Flows' : 'Flows hidden' };
    }

    case 'route': {
      toSite();
      const now = useStore.getState();
      // Both stops known: route it and add it when there is a way through. Otherwise the panel opens a draft to finish.
      const pr = proposeRoute(cmd, now.project).proposals[0];
      if (pr?.feasible) now.apply(pr.ops, pr.title);
      else if (!pr) handoff({ routeDraft: { mover: cmd.mover, fromLabel: cmd.from?.label, toLabel: cmd.to?.label } });
      useStore.getState().set({ showFlow: true, panel: 'flow' });
      if (!pr) return { chip: cmd.from || cmd.to ? 'Pick the other stop' : 'Pick the stops', fail: true };
      return pr.feasible ? { chip: 'New route' } : { chip: 'No way through', fail: true };
    }

    case 'export': {
      const label = EXPORT_LABEL[cmd.what];
      if (cmd.what === 'sitePdf' || cmd.what === 'siteSvg') toSite();
      exportFile(cmd.what).catch(e => useStore.getState().set({ toast: e instanceof Error ? e.message : 'Export failed' }));
      return { chip: label };
    }

    case 'version': {
      if (cmd.act === 'save') return { chip: `${saveVersion()} saved` };
      st.set({ panel: 'proposals' });
      if (cmd.act === 'compare') {
        if (!st.project.proposals.length) return { chip: 'Save a version first', fail: true };
        handoff({ compareLatest: true });
        return { chip: 'Comparing latest' };
      }
      return { chip: 'Versions' };
    }

    case 'theme': st.set({ theme: cmd.theme }); return { chip: cmd.theme === 'dark' ? 'Dark mode' : 'Light mode' };
    case 'xray': st.set({ xray: !st.xray }); return { chip: st.xray ? 'X-ray off' : 'X-ray on' };
    case 'undo': {
      if (!st.past.length) return { chip: 'Nothing to undo', fail: true };
      const label = st.pastLabels[st.pastLabels.length - 1];
      st.undo();
      return { chip: label ? `Undid ${label.toLowerCase()}` : 'Undone' };
    }
    case 'redo': {
      if (!st.future.length) return { chip: 'Nothing to redo', fail: true };
      st.redo();
      return { chip: 'Redone' };
    }
    case 'present': goTo(fromCommand('present')); return { chip: 'Presenting', close: true };
    case 'importDrawing': goTo(fromCommand('importDrawing')); return { chip: 'Import drawing', close: true };
    case 'newBuilding': goTo(fromCommand('newBuilding')); return { chip: 'New building', close: true };
  }
}
