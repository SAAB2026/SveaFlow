// One AudioContext for the microphone tap and the earcons. Created and resumed from a user gesture.

let ctx: AudioContext | null = null;

export function audioCtx(): AudioContext | null {
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return null;
  if (!ctx || ctx.state === 'closed') {
    try { ctx = new AudioContext({ latencyHint: 'interactive' }); } catch { return null; }
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  return ctx;
}

export type Earcon = 'listen' | 'done' | 'error';

const TONES: Record<Earcon, { f: number[]; dur: number; type: OscillatorType; gain: number }> = {
  listen: { f: [660, 990], dur: 0.06, type: 'sine', gain: 0.07 },
  done: { f: [880, 660], dur: 0.05, type: 'sine', gain: 0.05 },
  error: { f: [240, 180], dur: 0.09, type: 'triangle', gain: 0.07 },
};

/** A short blip made on the fly: rising for listen, falling for done, low for error. */
export function earcon(kind: Earcon) {
  const c = audioCtx();
  if (!c || (typeof document !== 'undefined' && document.hidden)) return;
  const spec = TONES[kind];
  let t = c.currentTime + 0.01;
  for (const f of spec.f) {
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = spec.type;
    osc.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(spec.gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + spec.dur);
    osc.connect(g).connect(c.destination);
    osc.start(t);
    osc.stop(t + spec.dur + 0.02);
    t += spec.dur * 0.9;
  }
}
