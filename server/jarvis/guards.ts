// In-memory spend and rate guards. State lives per server instance and resets at UTC midnight.
// On serverless hosting they are best-effort: a cold start begins at zero and concurrent instances
// keep separate counters, so the spend limits set at each provider remain the hard ceiling.

export type GuardKind = 'brain' | 'tts' | 'stt';

const LIMITS: Record<GuardKind, { perMin: number; perDay: number; allPerDay?: number }> = {
  brain: { perMin: 20, perDay: 300 },
  tts: { perMin: 60, perDay: 5000 },
  // Each speech-to-text token opens a billed realtime session, so tokens also have a daily total across callers.
  stt: { perMin: 40, perDay: 1500, allPerDay: 1500 },
};

const MAX_TRACKED_IPS = 5000;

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
    if (this.minute.size > MAX_TRACKED_IPS) this.minute.clear();
    if (this.daily.size > MAX_TRACKED_IPS) this.daily.clear();
    const list = this.recent(key);
    list.push(this.now());
    this.minute.set(key, list);
    this.daily.set(key, (this.daily.get(key) ?? 0) + 1);
    this.totals.set(kind, (this.totals.get(kind) ?? 0) + 1);
    return true;
  }

  addSpend(usd: number) {
    this.roll();
    if (Number.isFinite(usd) && usd > 0) this.spentUsd += usd;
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

  spent(): number {
    this.roll();
    return this.spentUsd;
  }

  /** Reserves `n` characters of today's speech budget; false when it would exceed the cap. */
  takeChars(n: number, cap: number): boolean {
    this.roll();
    if (this.ttsChars + n > cap) return false;
    this.ttsChars += n;
    return true;
  }

  /** Gives back characters reserved for speech that was never produced. */
  returnChars(n: number) {
    this.roll();
    this.ttsChars = Math.max(0, this.ttsChars - n);
  }

  hasChars(cap: number): boolean {
    this.roll();
    return this.ttsChars < cap;
  }
}
