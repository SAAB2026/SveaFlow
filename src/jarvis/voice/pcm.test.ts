import { describe, expect, it } from 'vitest';
import { createDownsampler, floatToPcm16, pcm16ToBase64, rms, rmsToLevel } from './pcm';
import { audioChunk, parseScribeMessage, scribeUrl } from './scribe';

describe('createDownsampler', () => {
  it('turns 48 kHz into 16 kHz across uneven chunk boundaries', () => {
    const down = createDownsampler(48000);
    let total = 0;
    for (const n of [128, 128, 100, 1000, 7]) total += down(new Float32Array(n).fill(0.5)).length;
    expect(total).toBe(Math.floor((128 + 128 + 100 + 1000 + 7) / 3));
  });

  it('averages each window', () => {
    const down = createDownsampler(48000);
    expect(Array.from(down(new Float32Array([0, 0.3, 0.6, 1, 1, 1])))).toEqual([expect.closeTo(0.3, 5), 1]);
  });

  it('handles 44.1 kHz with a fractional ratio', () => {
    const down = createDownsampler(44100);
    let total = 0;
    for (let i = 0; i < 100; i++) total += down(new Float32Array(441)).length;
    expect(Math.abs(total - 16000)).toBeLessThanOrEqual(1);
  });
});

describe('pcm16', () => {
  it('clamps and scales', () => {
    expect(Array.from(floatToPcm16(new Float32Array([0, 1, -1, 2, -2])))).toEqual([0, 32767, -32768, 32767, -32768]);
  });

  it('encodes little-endian base64', () => {
    expect(pcm16ToBase64(new Int16Array([1, -1]))).toBe(btoa(String.fromCharCode(1, 0, 255, 255)));
  });
});

describe('level', () => {
  it('maps RMS to a 0..1 decibel meter', () => {
    expect(rmsToLevel(0)).toBe(0);
    expect(rmsToLevel(0.001)).toBe(0); // -60 dB
    expect(rmsToLevel(Math.pow(10, -35 / 20))).toBeCloseTo(0.5);
    expect(rmsToLevel(1)).toBe(1);
    expect(rms(new Float32Array([0.5, -0.5]))).toBeCloseTo(0.5);
  });
});

describe('scribe protocol', () => {
  it('builds the realtime URL with the token as a query parameter', () => {
    const u = new URL(scribeUrl('tok_123', { language: 'en' }));
    expect(u.origin + u.pathname).toBe('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
    expect(u.searchParams.get('token')).toBe('tok_123');
    expect(u.searchParams.get('model_id')).toBe('scribe_v2_realtime');
    expect(u.searchParams.get('audio_format')).toBe('pcm_16000');
    expect(u.searchParams.get('commit_strategy')).toBe('manual');
    expect(u.searchParams.get('language_code')).toBe('en');
    expect(new URL(scribeUrl('t')).searchParams.has('language_code')).toBe(false);
  });

  it('wraps audio as an input_audio_chunk', () => {
    const m = JSON.parse(audioChunk(new Int16Array([1, -1]), true));
    expect(m).toEqual({ message_type: 'input_audio_chunk', audio_base_64: btoa(String.fromCharCode(1, 0, 255, 255)), commit: true, sample_rate: 16000 });
  });

  it('parses server messages', () => {
    expect(parseScribeMessage('{"message_type":"session_started","session_id":"x"}')).toEqual({ kind: 'started' });
    expect(parseScribeMessage('{"message_type":"partial_transcript","text":"place a"}')).toEqual({ kind: 'partial', text: 'place a' });
    expect(parseScribeMessage('{"message_type":"committed_transcript","text":"place a bench"}')).toEqual({ kind: 'committed', text: 'place a bench' });
    expect(parseScribeMessage('{"message_type":"committed_transcript_with_timestamps","text":"hi","words":[]}')).toEqual({ kind: 'committed', text: 'hi' });
    expect(parseScribeMessage('{"message_type":"auth_error","error":"bad token"}')).toEqual({ kind: 'error', code: 'auth_error', message: 'bad token' });
    expect(parseScribeMessage('{"message_type":"quota_exceeded"}')).toMatchObject({ kind: 'error', code: 'quota_exceeded' });
    expect(parseScribeMessage('not json')).toEqual({ kind: 'other' });
  });
});
