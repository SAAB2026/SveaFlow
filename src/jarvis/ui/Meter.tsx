import { useEffect, useRef } from 'react';
import { voiceLevel } from '../contract';
import s from './JarvisPanel.module.css';

// Slim audio bars on the cam's name tag: the mic level while listening, his voice level while he talks
// (measured from the audio when it can be, else a speech-like rhythm).
// Shown only while one of those is happening.

const SHAPE = [0.55, 0.85, 1, 0.75, 0.5];
const REST = 0.18;

type LevelSource = () => number;

/** A level that moves like speech: syllables on a slower phrase envelope. */
function speech(t: number): number {
  const syllable = Math.abs(Math.sin(t / 95)) * 0.6 + Math.abs(Math.sin(t / 53 + 1.3)) * 0.4;
  const phrase = 0.55 + 0.45 * Math.sin(t / 610);
  return Math.min(1, syllable * phrase * 1.1);
}

export default function Meter({ mode, mic }: { mode: 'mic' | 'speech'; mic: LevelSource }) {
  const ref = useRef<HTMLSpanElement>(null);
  const micRef = useRef(mic);
  micRef.current = mic;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const bars = Array.from(el.children) as HTMLElement[];
    const draw = (lvl: number, t: number) => bars.forEach((b, i) => {
      const wobble = 0.8 + 0.2 * Math.sin(t / 70 + i * 1.9);
      b.style.transform = `scaleY(${Math.min(1, REST + lvl * SHAPE[i] * wobble * (1 - REST)).toFixed(3)})`;
    });
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { draw(0.5, 0); return; }
    let raf = 0, level = 0;
    const tick = (t: number) => {
      const voice = mode === 'speech' ? voiceLevel() : null;
      const target = mode === 'mic' ? Math.max(0, Math.min(1, micRef.current() * 1.6)) : voice ?? speech(t);
      level += (target - level) * 0.35;
      draw(level, t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mode]);

  return <span ref={ref} className={s.meter} aria-hidden>{SHAPE.map((_, i) => <i key={i} />)}</span>;
}
