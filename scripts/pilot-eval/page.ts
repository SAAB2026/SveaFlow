import type { Setup, Snap } from './cases';

// Functions that run inside the planner page (dev build). Each is self-contained: Playwright sends its source,
// so it may use only its argument and the page's own globals (window.__svea, window.__jarvis) and modules.

/** One brain event; `text` is the step or spoken line, the tool input, the error, or the turn's stop reason. */
export interface EventRecord { at: number; type: string; name?: string; cost?: number; text?: string }
/** A tool result the page sent back at the start of this call (answers to the previous round's calls). */
export interface ResultRecord { ok: boolean; text: string }
/** What the recorder saw of one HTTP call to the brain. */
export interface CallRecord { at: number; end: number | null; status: number; round: number | null; results: ResultRecord[]; events: EventRecord[] }
export interface Recording {
  t0: number;
  calls: CallRecord[];
  /** The pilot left idle at least once since the request was sent. */
  seen: boolean;
  maxRound: number;
  /** First step or reply on screen. */
  firstOut: number;
  /** Last change to steps, reply or progress, a new round, or any change while thinking or acting. */
  lastWork: number;
  /** Last change of any kind. */
  lastChange: number;
}

export interface Poll {
  /** The page reloaded and lost the recorder or the pilot. */
  lost: boolean;
  seen: boolean;
  /** Idle or only speaking, no model round or job running. */
  idle: boolean;
  open: number;
  costUsd: number;
  sinceChange: number;
  elapsed: number;
}

/** Init script: tees every brain stream to log its events and timings, and follows the pilot store. */
export function recorder() {
  type Ev = { at: number; type: string; name?: string; cost?: number; text?: string };
  type Call = { at: number; end: number | null; status: number; round: number | null; results: { ok: boolean; text: string }[]; events: Ev[] };
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  type Pilot = { phase: string; round?: number; progress?: unknown; steps: unknown[]; reply: string };
  const now = () => performance.now();
  // Room for every dev module in resource timing, so the page helpers can import the exact URLs the app loaded.
  performance.setResourceTimingBufferSize(20_000);
  const rec = { t0: 0, calls: [] as Call[], seen: false, maxRound: 0, firstOut: 0, lastWork: 0, lastChange: 0 };
  (window as unknown as { __evalRec: typeof rec }).__evalRec = rec;

  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes('/api/jarvis/brain')) return orig(input, init);
    const call: Call = { at: now(), end: null, status: 0, round: null, results: [], events: [] };
    try {
      type Block = { type?: string; content?: unknown; is_error?: boolean };
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { round?: unknown; messages?: { role?: string; content?: Block[] }[] };
      call.round = typeof body.round === 'number' ? body.round : null;
      const last = body.messages?.[body.messages.length - 1];
      if (last?.role === 'user' && Array.isArray(last.content)) {
        call.results = last.content.filter(b => b.type === 'tool_result')
          .map(b => ({ ok: !b.is_error, text: cut(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 400) }));
      }
    } catch { /* body is not the conversation */ }
    rec.calls.push(call);
    let res: Response;
    try { res = await orig(input, init); } catch (e) { call.end = now(); throw e; }
    call.status = res.status;
    if (!res.body) { call.end = now(); return res; }
    const [mine, theirs] = res.body.tee();
    void (async () => {
      const reader = mine.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const line = (l: string) => {
        if (!l.startsWith('data:')) return;
        try {
          const e = JSON.parse(l.slice(5).trim()) as { type?: unknown; name?: unknown; costUsd?: unknown; text?: unknown; message?: unknown; input?: unknown; stop?: unknown };
          const text = typeof e.text === 'string' ? e.text : typeof e.message === 'string' ? e.message
            : e.type === 'tool' ? JSON.stringify(e.input) : e.type === 'turn' ? String(e.stop) : undefined;
          call.events.push({
            at: now(), type: String(e.type), name: typeof e.name === 'string' ? e.name : undefined,
            cost: typeof e.costUsd === 'number' ? e.costUsd : undefined, text: text === undefined ? undefined : cut(text, 600),
          });
        } catch { /* partial or non-JSON line */ }
      };
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { line(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
        }
        line(buf);
      } catch { /* aborted */ } finally { call.end = now(); }
    })();
    return new Response(theirs, { status: res.status, statusText: res.statusText, headers: res.headers });
  };

  let prev: Pilot | null = null;
  const follow = () => {
    const j = (window as unknown as { __jarvis?: { subscribe: (f: (s: Pilot) => void) => void } }).__jarvis;
    if (!j?.subscribe) { setTimeout(follow, 50); return; }
    j.subscribe(s => {
      const t = now();
      const p = prev;
      prev = s;
      if (!rec.t0) return;
      rec.lastChange = t;
      if (s.phase !== 'idle') rec.seen = true;
      rec.maxRound = Math.max(rec.maxRound, s.round ?? 0);
      if (!rec.firstOut && (s.steps.length || s.reply)) rec.firstOut = t;
      // The pilot rests a moment after answering and clears the round with it: that rest is not work.
      const working = s.phase === 'thinking' || s.phase === 'acting';
      if (!p || working || s.steps !== p.steps || s.reply !== p.reply || (s.round ?? 0) > (p.round ?? 0) || s.progress !== p.progress) rec.lastWork = t;
    });
  };
  follow();
}

/** Start timing a request: clears the log and the previous reply. */
export function begin() {
  const w = window as unknown as { __evalRec: Recording; __jarvis: { getState: () => { set: (p: object) => void } } };
  w.__jarvis.getState().set({ reply: '', steps: [], error: null });
  const r = w.__evalRec, t = performance.now();
  Object.assign(r, { t0: t, calls: [], seen: false, maxRound: 0, firstOut: 0, lastWork: t, lastChange: t });
}

export function poll(): Poll {
  const w = window as unknown as { __evalRec?: Recording; __jarvis?: { getState: () => { phase: string; round?: number; progress?: unknown } } };
  const r = w.__evalRec, t = performance.now();
  if (!r?.t0 || !w.__jarvis) return { lost: true, seen: false, idle: true, open: 0, costUsd: 0, sinceChange: 0, elapsed: 0 };
  const j = w.__jarvis.getState();
  return {
    lost: false,
    seen: r.seen,
    idle: (j.phase === 'idle' || j.phase === 'speaking') && !j.round && !j.progress,
    open: r.calls.filter(c => c.end === null).length,
    costUsd: r.calls.reduce((s, c) => s + c.events.reduce((x, e) => x + (e.type === 'done' && e.cost ? e.cost : 0), 0), 0),
    sinceChange: t - r.lastChange,
    elapsed: t - r.t0,
  };
}

export function recording(): Recording {
  return JSON.parse(JSON.stringify((window as unknown as { __evalRec: Recording }).__evalRec)) as Recording;
}

/** The pilot's end state for the report. */
export function pilotState() {
  type Step = { text: string; status: string };
  type Pilot = { reply: string; error: string | null; route: string | null; steps: Step[]; turns?: { role: string; steps: Step[] }[] };
  const j = (window as unknown as { __jarvis: { getState: () => Pilot } }).__jarvis.getState();
  // The pilot's turn for this request is the newest one; a user turn last means the pilot never answered.
  const last = j.turns?.[j.turns.length - 1];
  const steps = last?.role === 'pilot' ? last.steps : j.steps;
  return {
    reply: j.reply, error: j.error, route: j.route,
    failedSteps: steps.filter(s => s.status === 'failed').length,
    steps: steps.map(s => `${s.status === 'failed' ? 'FAILED ' : ''}${s.text}`),
  };
}

/** Stop the request in flight (cost cap or timeout). */
export function cancelRequest() {
  (window as unknown as { __jarvis: { getState: () => { cancel?: () => void } } }).__jarvis.getState().cancel?.();
}

/** Build the starting project for a conversation and open it, with history cleared. */
export async function applySetup(spec: Setup) {
  // The URL the app itself loaded (a changed file is served with ?t=), so stores are the app's own instances;
  // through Function so the import runs in the page at run time.
  const imp = (path: string) => {
    const url = performance.getEntriesByType('resource').map(e => e.name).filter(n => new URL(n).pathname === path).pop() ?? path;
    return new Function('p', 'return import(p)')(url) as Promise<Record<string, (...a: never[]) => unknown>>;
  };
  type B = { id: string; name: string; doc: { items: unknown[] } };
  type P = { buildings: B[]; activeBuildingId: string; items: unknown[] };
  const st = (window as unknown as { __svea: { getState: () => { load: (p: P) => void; set: (p: object) => void } } }).__svea.getState();
  const site = await imp('/src/core/site.ts') as unknown as { commitActive: (p: P) => P; enterBuilding: (p: P, id: string) => P };
  const kit = await imp('/src/data/presets/kit.ts') as unknown as {
    hall: (w: number, d: number, h: number, o: unknown[]) => unknown;
    opening: (id: string, kind: string, name: string, ax: number, ay: number, bx: number, by: number, h: number) => unknown;
    item: (id: string, asset: string, label: string, name: string, x: number, y: number, rot?: number, o?: object) => unknown;
  };
  let project: P;
  if (spec.preset) {
    const { getPreset } = await imp('/src/data/presets/index.ts') as unknown as { getPreset: (id: string) => { build: () => P } | undefined };
    project = getPreset(spec.preset)!.build();
  } else {
    const { sampleSite } = await imp('/src/data/sampleSite.ts') as unknown as { sampleSite: () => P };
    project = sampleSite();
  }
  project = site.commitActive(project);
  (spec.add ?? []).forEach((h, k) => {
    const { w, d, h: ht } = h.size;
    const gate = kit.opening('o_gate', 'gate', 'Gate', w / 2 - 2, d, w / 2 + 2, d, Math.min(5, ht - 0.5));
    project.buildings.push({
      id: `b_bench_${k}`, name: h.name, kind: h.kind, origin: h.at, rotation: 0, color: '#64748b',
      doc: { hall: kit.hall(w, d, ht, [gate]), zones: [], items: [], flows: [] },
    } as unknown as B);
  });
  if (spec.keep) project.buildings = project.buildings.filter(b => spec.keep!.includes(b.name));
  const target = project.buildings.find(b => b.name === spec.enter) ?? project.buildings.find(b => b.id === project.activeBuildingId) ?? project.buildings[0];
  project = site.enterBuilding({ ...project, activeBuildingId: '' }, target.id);
  if (spec.seed?.length) {
    const seeds = spec.seed.map((s, k) => kit.item(`it_seed_${k}`, s.asset, s.label, s.name, s.at.x, s.at.y, s.rotation ?? 0, s.size ? { size: s.size } : {}));
    project = { ...project, items: [...project.items, ...seeds] };
  }
  st.load(project);
  st.set({ started: true, view: spec.view ?? 'orbit', focus: null, modal: 'none', panel: 'none', placing: null });
}

/** The planner state checks look at; `withFacts` adds the app's analysis of the open building. */
export async function snapshot(withFacts: boolean): Promise<Snap> {
  const imp = (path: string) => {
    const url = performance.getEntriesByType('resource').map(e => e.name).filter(n => new URL(n).pathname === path).pop() ?? path;
    return new Function('p', 'return import(p)')(url) as Promise<Record<string, unknown>>;
  };
  type It = { id: string; label: string; name: string };
  type P = { items: It[]; activeBuildingId: string; site: { width: number; depth: number; elements: unknown[]; flows: unknown[] } };
  const st = (window as unknown as { __svea: { getState: () => { project: P; view: string; past: unknown[]; pastLabels: string[] } } }).__svea.getState();
  const p = st.project;
  const site = await imp('/src/core/site.ts') as { resolvedBuildings: (p: P) => { id: string; name: string; kind: string; origin: unknown; rotation: number; doc: { hall: unknown; items: unknown; zones: unknown; flows: unknown } }[] };
  const buildings = site.resolvedBuildings(p).map(b => ({ id: b.id, name: b.name, kind: b.kind, origin: b.origin, rotation: b.rotation, hall: b.doc.hall, items: b.doc.items, zones: b.doc.zones, flows: b.doc.flows }));
  let env = null;
  try {
    const e = (await imp('/src/env/envStore.ts') as { useEnvStore: { getState: () => { timeUtc: number; overlay: string | null } } }).useEnvStore.getState();
    env = { timeUtc: e.timeUtc, overlay: e.overlay };
  } catch { /* environment module unavailable */ }
  let facts = null;
  if (withFacts) {
    try {
      const status = await imp('/src/analysis/status.ts') as { allStatuses: (p: P) => Map<string, { status: string; reasons: string[] }> };
      const station = await imp('/src/analysis/station.ts') as { bottleneck: (p: P) => { itemId: string; utilisation: number } | null };
      const score = await imp('/src/analysis/score.ts') as { layoutScore: (p: P) => { score: number } };
      const map = status.allStatuses(p);
      const s: Record<string, string> = {}, reasons: Record<string, string[]> = {};
      for (const it of p.items) {
        const v = map.get(it.id);
        if (v) { s[it.label || it.id] = v.status; reasons[it.label || it.id] = v.reasons; }
      }
      const bn = station.bottleneck(p);
      const bi = bn ? p.items.find(i => i.id === bn.itemId) : undefined;
      facts = {
        status: s, reasons,
        bottleneck: bn && bi ? { label: bi.label, name: bi.name, pct: Math.round(bn.utilisation * 100) } : null,
        score: score.layoutScore(p).score,
      };
    } catch { /* analysis modules unavailable */ }
  }
  return JSON.parse(JSON.stringify({
    view: st.view, active: p.activeBuildingId, buildings,
    site: { width: p.site.width, depth: p.site.depth, elements: p.site.elements, flows: p.site.flows },
    past: st.past.length, labels: st.pastLabels.slice(-6), env, facts,
  })) as Snap;
}
