// Hold-to-talk key: hold V to talk to the pilot. A quick tap of V stays the select tool and Ctrl/Cmd+V stays paste,
// so the key only counts as held after HOLD_MS. Key repeat is ignored, and losing focus while held lets go, so the
// microphone can never stay open.

export const PTT_KEY = 'v';
/** Hint text for the key, as shown on the cam and in titles. */
export const PTT_LABEL = 'Hold V';
/** How long V must stay down before it counts as hold-to-talk rather than a tap. */
export const HOLD_MS = 220;

export interface KeyLike {
  key: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: EventTarget | null;
}

export const isTyping = (t: EventTarget | null | undefined) => {
  const el = t as HTMLElement | null | undefined;
  if (!el || !el.tagName) return false;
  return !!el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

export interface Timers { set: (f: () => void, ms: number) => unknown; clear: (id: unknown) => void }

const realTimers: Timers = {
  set: (f, ms) => setTimeout(f, ms),
  clear: id => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * The key logic without any DOM: feed it key events and focus loss. onChange(true) fires once V has been held for
 * holdMs, onChange(false) when it is released (or focus is lost) after that.
 */
export function createPttKey(onChange: (down: boolean) => void, holdMs = HOLD_MS, timers: Timers = realTimers) {
  let pressed = false;
  let held = false;
  let timer: unknown = null;
  const cancelTimer = () => { if (timer !== null) { timers.clear(timer); timer = null; } };
  const release = () => {
    cancelTimer();
    pressed = false;
    if (held) { held = false; onChange(false); }
  };
  return {
    keydown(e: KeyLike) {
      if (e.key.toLowerCase() !== PTT_KEY) {
        // Ctrl/Cmd/Alt joining a press turns it into a shortcut, not a hold.
        if (pressed && !held && /^(Control|Meta|Alt)$/.test(e.key)) { cancelTimer(); pressed = false; }
        return;
      }
      if (e.repeat || pressed) return;
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      pressed = true;
      cancelTimer();
      timer = timers.set(() => {
        timer = null;
        if (!pressed || held) return;
        held = true;
        onChange(true);
      }, holdMs);
    },
    keyup(e: KeyLike) {
      if (e.key.toLowerCase() === PTT_KEY) release();
    },
    /** Window blur or the tab hidden. */
    blur: release,
    get held() { return held; },
  };
}

/** Binds the hold-to-talk key to the window. Returns the unbind function (which also lets go). */
export function bindPushToTalkKey(onChange: (down: boolean) => void): () => void {
  const k = createPttKey(onChange);
  const kd = (e: KeyboardEvent) => k.keydown(e);
  const ku = (e: KeyboardEvent) => k.keyup(e);
  const blur = () => k.blur();
  const vis = () => { if (document.hidden) k.blur(); };
  window.addEventListener('keydown', kd);
  window.addEventListener('keyup', ku);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', vis);
  return () => {
    k.blur();
    window.removeEventListener('keydown', kd);
    window.removeEventListener('keyup', ku);
    window.removeEventListener('blur', blur);
    document.removeEventListener('visibilitychange', vis);
  };
}
