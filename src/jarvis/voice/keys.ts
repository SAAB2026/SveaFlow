// Hold-to-talk key. T is free in every view (V selects, WASD moves, F, L, H, I, N toggle panels).

export const PTT_KEY = 't';

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

/** Calls onChange(true) when the key goes down and onChange(false) when it is released or the window loses focus. */
export function bindPushToTalkKey(onChange: (down: boolean) => void): () => void {
  let down = false;
  const release = () => { if (down) { down = false; onChange(false); } };
  const kd = (e: KeyboardEvent) => {
    if (e.key.toLowerCase() !== PTT_KEY || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    e.preventDefault();
    if (e.repeat || down) return;
    down = true;
    onChange(true);
  };
  const ku = (e: KeyboardEvent) => { if (down && e.key.toLowerCase() === PTT_KEY) release(); };
  const vis = () => { if (document.hidden) release(); };
  window.addEventListener('keydown', kd);
  window.addEventListener('keyup', ku);
  window.addEventListener('blur', release);
  document.addEventListener('visibilitychange', vis);
  return () => {
    release();
    window.removeEventListener('keydown', kd);
    window.removeEventListener('keyup', ku);
    window.removeEventListener('blur', release);
    document.removeEventListener('visibilitychange', vis);
  };
}
