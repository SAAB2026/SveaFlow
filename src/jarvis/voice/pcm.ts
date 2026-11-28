// Audio sample helpers: resampling to 16 kHz, PCM16 conversion, base64 and the meter level.

export const STT_RATE = 16000;

/**
 * Streaming downsampler. Each output sample is the mean of the input samples in its window (a box filter,
 * enough to keep speech clean when going from 44.1 or 48 kHz to 16 kHz). Keeps fractional state between calls.
 */
export function createDownsampler(inRate: number, outRate = STT_RATE) {
  const ratio = inRate / outRate;
  let carry = new Float32Array(0);
  let pos = 0;
  return (input: Float32Array): Float32Array => {
    let buf: Float32Array;
    if (carry.length) { buf = new Float32Array(carry.length + input.length); buf.set(carry); buf.set(input, carry.length); }
    else buf = input;
    const n = Math.max(0, Math.floor((buf.length - pos) / ratio));
    const out = new Float32Array(n);
    let start = pos;
    for (let o = 0; o < n; o++) {
      const a = Math.floor(start);
      const b = Math.max(a + 1, Math.floor(start + ratio));
      let sum = 0;
      for (let k = a; k < b && k < buf.length; k++) sum += buf[k];
      out[o] = sum / (Math.min(b, buf.length) - a);
      start += ratio;
    }
    const keep = Math.min(Math.floor(start), buf.length);
    carry = buf.slice(keep);
    pos = start - keep;
    return out;
  };
}

export function floatToPcm16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const v = Math.max(-1, Math.min(1, f[i]));
    out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
  }
  return out;
}

/** Base64 of the samples as little-endian bytes. */
export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i], true);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function rms(f: Float32Array): number {
  if (!f.length) return 0;
  let s = 0;
  for (let i = 0; i < f.length; i++) s += f[i] * f[i];
  return Math.sqrt(s / f.length);
}

/** RMS to a 0..1 meter level on a decibel scale: -60 dB reads 0, -10 dB reads 1. */
export function rmsToLevel(r: number): number {
  if (r <= 0) return 0;
  const db = 20 * Math.log10(r);
  return Math.max(0, Math.min(1, (db + 60) / 50));
}
