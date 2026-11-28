// Microphone tap: getUserMedia into an AudioWorklet that reports the level and, while capturing,
// hands back audio in short batches, which are resampled to 16 kHz mono PCM16 here.

import { audioCtx } from './audio';
import { createDownsampler, floatToPcm16, rmsToLevel } from './pcm';

const TAP = `
class SveaflowMicTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capture = false;
    this.size = Math.round(sampleRate / 20);
    this.buf = new Float32Array(this.size);
    this.n = 0;
    this.sum = 0;
    this.count = 0;
    this.port.onmessage = e => {
      const d = e.data || {};
      if (d.capture === true) { this.capture = true; this.n = 0; }
      if (d.capture === false) { this.flush(); this.capture = false; this.port.postMessage({ flushed: true }); }
    };
  }
  flush() {
    if (!this.n) return;
    const pcm = this.buf.slice(0, this.n);
    this.n = 0;
    this.port.postMessage({ pcm }, [pcm.buffer]);
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) this.sum += ch[i] * ch[i];
    this.count += ch.length;
    if (this.capture) {
      let off = 0;
      while (off < ch.length) {
        const k = Math.min(ch.length - off, this.size - this.n);
        this.buf.set(ch.subarray(off, off + k), this.n);
        this.n += k; off += k;
        if (this.n >= this.size) this.flush();
      }
    }
    if (this.count >= this.size) {
      this.port.postMessage({ rms: Math.sqrt(this.sum / this.count) });
      this.sum = 0; this.count = 0;
    }
    return true;
  }
}
registerProcessor('sveaflow-mic-tap', SveaflowMicTap);
`;

const moduleLoaded = new WeakSet<BaseAudioContext>();

export class Mic {
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private down: ((f: Float32Array) => Float32Array) | null = null;
  private flushWait: (() => void) | null = null;
  private smooth = 0;
  /** Receives 16 kHz PCM16 while capturing. */
  onPcm: ((pcm: Int16Array) => void) | null = null;
  /** Receives the meter level (0..1) about 20 times a second. */
  onLevel: ((level: number) => void) | null = null;

  get open() { return !!this.node; }

  async start(): Promise<void> {
    if (this.node) return;
    const ctx = audioCtx();
    if (!ctx || !navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new Error('Microphone not supported.');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    try {
      if (!moduleLoaded.has(ctx)) {
        const url = URL.createObjectURL(new Blob([TAP], { type: 'application/javascript' }));
        try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
        moduleLoaded.add(ctx);
      }
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'sveaflow-mic-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(node).connect(sink).connect(ctx.destination);
      node.port.onmessage = e => this.onMessage(e.data);
      this.stream = stream; this.source = source; this.node = node; this.sink = sink;
      // A track can end when the device is unplugged or permission is revoked.
      stream.getAudioTracks()[0]?.addEventListener('ended', () => this.stop());
    } catch (e) {
      stream.getTracks().forEach(t => t.stop());
      throw e;
    }
  }

  private onMessage(d: { rms?: number; pcm?: Float32Array; flushed?: boolean }) {
    if (typeof d.rms === 'number') {
      const lv = rmsToLevel(d.rms);
      // Fast rise, slow fall, like a hardware meter.
      this.smooth = lv > this.smooth ? lv : this.smooth * 0.8 + lv * 0.2;
      this.onLevel?.(this.smooth);
    }
    if (d.pcm && this.down && this.onPcm) {
      const f = this.down(d.pcm);
      if (f.length) this.onPcm(floatToPcm16(f));
    }
    if (d.flushed) { this.flushWait?.(); this.flushWait = null; }
  }

  startCapture() {
    if (!this.node) return;
    this.down = createDownsampler(this.node.context.sampleRate);
    this.node.port.postMessage({ capture: true });
  }

  /** Stop capturing; resolves after the last buffered audio has been delivered. */
  stopCapture(): Promise<void> {
    const node = this.node;
    if (!node) return Promise.resolve();
    return new Promise<void>(resolve => {
      const t = setTimeout(done, 150);
      const prev = this.flushWait;
      function done() { clearTimeout(t); resolve(); }
      this.flushWait = () => { prev?.(); done(); };
      node.port.postMessage({ capture: false });
    });
  }

  stop() {
    this.flushWait?.();
    this.flushWait = null;
    try { this.source?.disconnect(); this.node?.disconnect(); this.sink?.disconnect(); } catch { /* already detached */ }
    if (this.node) this.node.port.onmessage = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null; this.source = null; this.node = null; this.sink = null; this.down = null;
    this.smooth = 0;
    this.onLevel?.(0);
  }
}
