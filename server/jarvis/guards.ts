// In-memory spend and rate guards. State lives per server instance and resets at UTC midnight.
// On serverless hosting they are best-effort: a cold start begins at zero and concurrent instances
// keep separate counters, so the spend limits set at each provider remain the hard ceiling.

export type GuardKind = 'brain' | 'tts' | 'stt' | 'unlock';

const LIMITS: Record<GuardKind, { perMin: number; perDay: number; allPerDay?: number }> = {
  brain: { perMin: 20, perDay: 300 },
  tts: { perMin: 20, perDay: 600 },
  // Each speech-to-text token opens a billed realtime session, so tokens also have a daily total across callers.
  stt: { perMin: 6, perDay: 50, allPerDay: 300 },
  // Wrong access codes: enough for typos, too few to guess a code.
  unlock: { perMin: 5, perDay: 30 },
};

/** Brain calls running at once, per instance and per caller. Extras are refused before any spend is held. */
export const IN_FLIGHT = { all: 3, perCaller: 1 };
/** Share of the daily brain budget one caller may spend, so one caller cannot use it up for everyone. */
export const CALLER_SHARE = 0.2;
/** Speech characters one caller may use per day. */
export const TTS_CALLER_CHARS = 3000;

const MAX_TRACKED_IPS = 5000;

/** Sets a per-caller value; when the table is full the caller seen least recently makes room. */
function track<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key);
  if (map.size >= MAX_TRACKED_IPS) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  map.set(key, value);
}

export class Guards {
  private readonly now: () => number;
  private day = '';
  private spentUsd = 0;
  /** Worst-case cost of calls still in flight; counts against the cap until they settle. */
  private heldUsd = 0;
  private ttsChars = 0;
  private minute = new Map<string, number[]>();
  private daily = new Map<string, number>();
  private totals = new Map<GuardKind, number>();
  private spentBy = new Map<string, number>();
  private charsBy = new Map<string, number>();
  private flying = new Map<string, number>();
  private flyingAll = 0;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private roll() {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.spentUsd = 0;
      this.ttsChars = 0;
      this.daily.clear();
      this.minute.clear();
      this.totals.clear();
      this.spentBy.clear();
      this.charsBy.clear();
    }
  }

  /** Calls in the last minute. Empty windows are not stored, so status checks from many callers add nothing. */
  private recent(key: string): number[] {
    const cutoff = this.now() - 60_000;
    const list = (this.minute.get(key) ?? []).filter(t => t > cutoff);
    if (list.length) this.minute.set(key, list);
    else this.minute.delete(key);
    return list;
  }

  /** True when this caller may make one more call of this kind right now. */
  canCall(kind: GuardKind, ip: string): boolean {
    this.roll();
    const key = `${kind}:${ip}`;
    const lim = LIMITS[kind];
    if (lim.allPerDay !== undefined && (this.totals.get(kind) ?? 0) >= lim.allPerDay) return false;
    return this.recent(key).length < lim.perMin && (this.daily.get(key) ?? 0) < lim.perDay;
  }

  /** Records the call and returns true, or returns false when a limit is hit. */
  take(kind: GuardKind, ip: string): boolean {
    if (!this.canCall(kind, ip)) return false;
    const key = `${kind}:${ip}`;
    track(this.minute, key, [...this.recent(key), this.now()]);
    track(this.daily, key, (this.daily.get(key) ?? 0) + 1);
    this.totals.set(kind, (this.totals.get(kind) ?? 0) + 1);
    return true;
  }

  /** Starts a brain call when the instance and the caller have room; pair with `leave`. */
  enter(ip: string): boolean {
    const mine = this.flying.get(ip) ?? 0;
    if (this.flyingAll >= IN_FLIGHT.all || mine >= IN_FLIGHT.perCaller) return false;
    this.flyingAll++;
    this.flying.set(ip, mine + 1);
    return true;
  }

  leave(ip: string) {
    const mine = this.flying.get(ip) ?? 0;
    if (mine <= 0) return;
    this.flyingAll = Math.max(0, this.flyingAll - 1);
    if (mine === 1) this.flying.delete(ip);
    else this.flying.set(ip, mine - 1);
  }

  /** Counts settled spend, against the day and against the caller that caused it. */
  addSpend(usd: number, ip?: string) {
    this.roll();
    if (!Number.isFinite(usd) || usd <= 0) return;
    this.spentUsd += usd;
    if (ip) track(this.spentBy, ip, (this.spentBy.get(ip) ?? 0) + usd);
  }

  /** Holds the most a call can cost while it runs, so a burst of calls cannot all pass the cap at once. */
  hold(usd: number) {
    if (Number.isFinite(usd) && usd > 0) this.heldUsd += usd;
  }

  /** Releases a hold once the call has settled (its real cost goes through addSpend). */
  release(usd: number) {
    if (Number.isFinite(usd) && usd > 0) this.heldUsd = Math.max(0, this.heldUsd - usd);
  }

  underSpendCap(capUsd: number): boolean {
    this.roll();
    return this.spentUsd + this.heldUsd < capUsd;
  }

  /** The caller has spent less than its share of today's cap. */
  callerUnderCap(ip: string, capUsd: number): boolean {
    this.roll();
    return (this.spentBy.get(ip) ?? 0) < capUsd * CALLER_SHARE;
  }

  spent(): number {
    this.roll();
    return this.spentUsd;
  }

  /** Reserves `n` characters of today's speech budget, for the instance and the caller; false when either is full. */
  takeChars(n: number, cap: number, ip: string): boolean {
    this.roll();
    const mine = this.charsBy.get(ip) ?? 0;
    if (this.ttsChars + n > cap || mine + n > TTS_CALLER_CHARS) return false;
    this.ttsChars += n;
    track(this.charsBy, ip, mine + n);
    return true;
  }

  /** Gives back characters reserved for speech that was never produced. */
  returnChars(n: number, ip: string) {
    this.roll();
    this.ttsChars = Math.max(0, this.ttsChars - n);
    const mine = this.charsBy.get(ip);
    if (mine !== undefined) this.charsBy.set(ip, Math.max(0, mine - n));
  }

  hasChars(cap: number, ip: string): boolean {
    this.roll();
    return this.ttsChars < cap && (this.charsBy.get(ip) ?? 0) < TTS_CALLER_CHARS;
  }
}
