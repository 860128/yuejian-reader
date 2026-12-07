export type MilestoneThreshold = 50 | 80;

export interface MilestoneTriggerResult {
  milestone: MilestoneThreshold;
  remainingSeconds: number;
  remainingLabel: string;
}

export interface MilestoneStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ReadingMilestoneOptions {
  bookId: string;
  isFinished?: boolean;
  initialBookSeconds?: number;
  initialFraction?: number;
  wordCount?: number;
  isMangaMode?: boolean;
  isPageBased?: boolean;
  sectionTotal?: number;
  storage?: MilestoneStorageLike | null;
}

const STORAGE_KEY = 'yj_eta_milestones_v1';
const JUMP_SUPPRESS_MS = 1600;
const MAX_ORGANIC_STEP_FRAC = 0.06;
const MIN_RATE_SEC_PER_BOOK = 120;
const MAX_RATE_SEC_PER_BOOK = 360_000;
const MAX_REMAINING_SECONDS = 99 * 3600;
const THRESHOLDS: ReadonlyArray<{ pct: MilestoneThreshold; frac: number }> = [
  { pct: 50, frac: 0.5 },
  { pct: 80, frac: 0.8 },
];

function clampRate(secondsPerBook: number): number {
  if (!Number.isFinite(secondsPerBook)) return 3600;
  return Math.max(MIN_RATE_SEC_PER_BOOK, Math.min(MAX_RATE_SEC_PER_BOOK, secondsPerBook));
}

/** Format remaining reading time in concise human-readable Chinese. */
export function formatEtaDuration(seconds: number): string {
  const clamped = Math.max(60, Math.min(MAX_REMAINING_SECONDS, Math.round(seconds)));
  if (clamped < 90) {
    return '约 1 分钟';
  }
  const totalMins = Math.round(clamped / 60);
  if (totalMins < 60) {
    return `约 ${totalMins} 分钟`;
  }
  const hours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (remMins === 0) {
    return `约 ${hours} 小时`;
  }
  return `约 ${hours} 小时 ${remMins} 分钟`;
}

/**
 * Tracks organic forward reading progress per book, suppresses non-sequential jumps
 * (TOC, slider, search, initial restore), and estimates remaining reading time using
 * a hybrid adaptive speed model blending session pace, book average pace, and length prior.
 */
export class ReadingMilestoneTracker {
  private readonly bookId: string;
  private isFinished: boolean;
  private readonly initialBookSeconds: number;
  private readonly wordCount: number;
  private readonly isMangaMode: boolean;
  private readonly isPageBased: boolean;
  private sectionTotal: number;
  private readonly storage: MilestoneStorageLike | null;

  private shownSet: Set<MilestoneThreshold>;
  private lastFraction: number | null = null;
  private lastActiveSeconds = 0;
  private suppressUntilMs = 0;
  private organicSteps = 0;
  private organicFractionDelta = 0;
  private organicActiveSeconds = 0;
  private pendingMilestone: MilestoneThreshold | null = null;

  constructor(opts: ReadingMilestoneOptions) {
    this.bookId = opts.bookId;
    this.isFinished = Boolean(opts.isFinished);
    this.initialBookSeconds = Math.max(0, opts.initialBookSeconds ?? 0);
    this.wordCount = Math.max(0, opts.wordCount ?? 0);
    this.isMangaMode = Boolean(opts.isMangaMode);
    this.isPageBased = Boolean(opts.isPageBased);
    this.sectionTotal = Math.max(0, opts.sectionTotal ?? 0);
    this.storage =
      opts.storage !== undefined
        ? opts.storage
        : typeof localStorage !== 'undefined'
          ? localStorage
          : null;
    this.shownSet = this.loadShownSet();
    if (typeof opts.initialFraction === 'number' && Number.isFinite(opts.initialFraction)) {
      this.lastFraction = Math.max(0, Math.min(1, opts.initialFraction));
    }
  }

  public setFinished(finished: boolean): void {
    this.isFinished = finished;
  }

  /** Suppress milestone triggers briefly during explicit TOC/slider/search jumps. */
  public markNonSequentialJump(nowMs: number = Date.now()): void {
    this.suppressUntilMs = Math.max(this.suppressUntilMs, nowMs + JUMP_SUPPRESS_MS);
    this.pendingMilestone = null;
  }

  public onRelocate(input: {
    fraction: number;
    activeSessionSeconds: number;
    nowMs?: number;
    sectionTotal?: number;
  }): MilestoneTriggerResult | null {
    const nowMs = input.nowMs ?? Date.now();
    if (typeof input.sectionTotal === 'number' && input.sectionTotal > 0) {
      this.sectionTotal = input.sectionTotal;
    }

    const frac = Math.max(0, Math.min(1, Number.isFinite(input.fraction) ? input.fraction : 0));
    const activeSec = Math.max(0, input.activeSessionSeconds || 0);

    // First relocate anchors current reading location without counting as a forward cross.
    if (this.lastFraction === null) {
      this.lastFraction = frac;
      this.lastActiveSeconds = activeSec;
      return null;
    }

    const prevFrac = this.lastFraction;
    const deltaFrac = frac - prevFrac;
    const rawDeltaSec = Math.max(0, activeSec - this.lastActiveSeconds);
    const deltaSec = Math.min(180, rawDeltaSec);

    this.lastFraction = frac;
    this.lastActiveSeconds = activeSec;

    if (nowMs < this.suppressUntilMs || deltaFrac <= 0 || deltaFrac > MAX_ORGANIC_STEP_FRAC) {
      if (nowMs < this.suppressUntilMs || deltaFrac > MAX_ORGANIC_STEP_FRAC) {
        this.pendingMilestone = null;
      }
      return null;
    }

    this.organicSteps += 1;
    this.organicFractionDelta += deltaFrac;
    this.organicActiveSeconds += deltaSec;

    if (this.isFinished) {
      return null;
    }

    const prevPct = Math.round(prevFrac * 100);
    const currPct = Math.round(frac * 100);

    // Pick the highest threshold crossed cleanly upward in this organic step (aligned with displayed integer %).
    let crossed: MilestoneThreshold | null = null;
    for (const item of THRESHOLDS) {
      if (!this.shownSet.has(item.pct) && prevPct < item.pct && currPct >= item.pct) {
        crossed = item.pct;
      }
    }

    const isEngaged = activeSec >= 20 || this.organicSteps >= 3;
    if (!isEngaged) {
      if (crossed !== null) {
        this.pendingMilestone = crossed;
      }
      return null;
    }

    let trigger: MilestoneThreshold | null = crossed;
    if (trigger === null && this.pendingMilestone !== null) {
      if (
        !this.shownSet.has(this.pendingMilestone) &&
        currPct >= this.pendingMilestone &&
        currPct <= this.pendingMilestone + 5
      ) {
        trigger = this.pendingMilestone;
      } else if (currPct > this.pendingMilestone + 5) {
        this.pendingMilestone = null;
      }
    }

    if (!trigger) {
      return null;
    }
    this.pendingMilestone = null;

    // Also mark lower milestone as seen so skipping 50% doesn't fire later after 80%.
    for (const item of THRESHOLDS) {
      if (item.pct <= trigger) {
        this.shownSet.add(item.pct);
      }
    }
    this.persistShownSet();

    const ratePerBook = this.estimateFullBookSeconds(frac, activeSec);
    const remainingFrac = Math.max(0.01, 1 - frac);
    const remainingSeconds = Math.max(60, Math.round(ratePerBook * remainingFrac));
    return {
      milestone: trigger,
      remainingSeconds,
      remainingLabel: formatEtaDuration(remainingSeconds),
    };
  }

  private estimateFullBookSeconds(fraction: number, activeSessionSeconds: number): number {
    const priorRate = clampRate(
      this.isMangaMode && this.sectionTotal > 0
        ? this.sectionTotal * 12
        : this.isPageBased && this.sectionTotal > 0
          ? this.sectionTotal * 35
          : this.wordCount > 0
            ? this.wordCount / 7.5
            : 3600
    );

    const hasSessionRate =
      this.organicFractionDelta >= 0.008 && this.organicActiveSeconds >= 15;
    const sessionRate = hasSessionRate
      ? clampRate(this.organicActiveSeconds / this.organicFractionDelta)
      : null;

    const totalBookSeconds = this.initialBookSeconds + activeSessionSeconds;
    const hasBookRate = totalBookSeconds >= 90 && fraction >= 0.08;
    const bookRate = hasBookRate ? clampRate(totalBookSeconds / fraction) : null;

    let observedRate: number | null = null;
    let observedWeight = 0;

    if (sessionRate !== null && bookRate !== null) {
      const sessionShare = Math.min(0.65, 0.25 + (this.organicActiveSeconds / 180) * 0.4);
      observedRate = sessionRate * sessionShare + bookRate * (1 - sessionShare);
      observedWeight = Math.min(0.85, Math.max(0.45, totalBookSeconds / 240));
    } else if (sessionRate !== null) {
      observedRate = sessionRate;
      observedWeight = Math.min(0.75, this.organicActiveSeconds / 120);
    } else if (bookRate !== null) {
      observedRate = bookRate;
      observedWeight = Math.min(0.8, totalBookSeconds / 240);
    }

    if (observedRate === null) {
      return priorRate;
    }
    return clampRate(observedRate * observedWeight + priorRate * (1 - observedWeight));
  }

  private loadShownSet(): Set<MilestoneThreshold> {
    if (!this.storage) return new Set();
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const arr = parsed?.[this.bookId];
      if (!Array.isArray(arr)) return new Set();
      const valid = arr.filter((v): v is MilestoneThreshold => v === 50 || v === 80);
      return new Set(valid);
    } catch {
      return new Set();
    }
  }

  private persistShownSet(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      const map: Record<string, number[]> = raw ? (JSON.parse(raw) as Record<string, number[]>) : {};
      map[this.bookId] = Array.from(this.shownSet).sort((a, b) => a - b);
      this.storage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch {
      // ignore storage quota errors
    }
  }
}
