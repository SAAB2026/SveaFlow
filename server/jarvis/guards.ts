// In-memory spend and rate guards. State lives per server instance and resets at UTC midnight.

export type GuardKind = 'brain' | 'tts' | 'stt';

const LIMITS: Record<GuardKind, { perMin: number; perDay: number }> = {
  brain: { perMin: 20, perDay: 300 },
  tts: { perMin: 60, perDay: 5000 },
  stt: { perMin: 40, perDay: 1500 },
};

const MAX_TRACKED_IPS = 5000;

export class Guards {
  private readonly now: () => number;
  private day = '';
  private spentUsd = 0;
  private ttsChars = 0;
  private minute = new Map<string, number[]>();
  private daily = new Map<string, number>();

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
    }
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - 60_000;
    const list = (this.minute.get(key) ?? []).filter(t => t > cutoff);
    this.minute.set(key, list);
    return list;
  }

  /** True when this caller may make one more call of this kind right now. */
  canCall(kind: GuardKind, ip: string): boolean {
    this.roll();
    const key = `${kind}:${ip}`;
    const lim = LIMITS[kind];
    return this.recent(key).length < lim.perMin && (this.daily.get(key) ?? 0) < lim.perDay;
  }

  /** Records the call and returns true, or returns false when a limit is hit. */
  take(kind: GuardKind, ip: string): boolean {
    if (!this.canCall(kind, ip)) return false;
    const key = `${kind}:${ip}`;
    if (this.minute.size > MAX_TRACKED_IPS) this.minute.clear();
    if (this.daily.size > MAX_TRACKED_IPS) this.daily.clear();
    this.recent(key).push(this.now());
    this.daily.set(key, (this.daily.get(key) ?? 0) + 1);
    return true;
  }

  addSpend(usd: number) {
    this.roll();
    if (Number.isFinite(usd) && usd > 0) this.spentUsd += usd;
  }

  underSpendCap(capUsd: number): boolean {
    this.roll();
    return this.spentUsd < capUsd;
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
