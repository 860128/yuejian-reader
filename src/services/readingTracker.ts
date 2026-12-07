import { addReadingSeconds } from './db';

const IDLE_TIMEOUT_MS = 65_000;
const TICK_INTERVAL_MS = 1_000;
const FLUSH_INTERVAL_MS = 15_000;
const MIN_FLUSH_SECONDS = 5;
const MAX_TICK_STEP_MS = 5_000;

export class ReadingTracker {
  private bookId: string | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private lastTickAt = 0;
  private lastActivityAt = 0;
  private lastFlushAt = 0;
  private accumulatedMs = 0;
  private sessionActiveMs = 0;
  private flushQueue: Promise<void> = Promise.resolve();

  private readonly onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      this.collectElapsed();
      void this.flush(MIN_FLUSH_SECONDS);
    } else {
      const now = Date.now();
      this.lastTickAt = now;
      this.lastActivityAt = now;
    }
  };

  private readonly onPageHide = (): void => {
    this.collectElapsed();
    void this.flush(MIN_FLUSH_SECONDS);
  };

  private readonly onUserActivity = (): void => {
    this.notifyActivity();
  };

  start(bookId: string): void {
    if (!bookId) return;

    if (this.bookId === bookId && this.intervalId !== null) {
      this.notifyActivity();
      return;
    }

    if (this.bookId && this.bookId !== bookId) {
      void this.stop();
    }

    const now = Date.now();
    this.bookId = bookId;
    this.lastTickAt = now;
    this.lastActivityAt = now;
    this.lastFlushAt = now;
    this.accumulatedMs = 0;
    this.sessionActiveMs = 0;

    this.attachListeners();
    this.intervalId = setInterval(() => {
      this.tick();
    }, TICK_INTERVAL_MS);
  }

  notifyActivity(): void {
    if (!this.bookId) return;
    this.lastActivityAt = Date.now();
  }

  getSessionActiveSeconds(): number {
    this.collectElapsed();
    return Math.floor(this.sessionActiveMs / 1000);
  }

  async stop(): Promise<void> {
    this.collectElapsed();

    const targetBookId = this.bookId;
    const pendingSeconds = Math.floor(this.accumulatedMs / 1000);

    this.bookId = null;
    this.accumulatedMs = 0;
    this.sessionActiveMs = 0;

    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.detachListeners();

    if (targetBookId && pendingSeconds >= MIN_FLUSH_SECONDS) {
      this.enqueueFlush(targetBookId, pendingSeconds);
    }

    await this.flushQueue;
  }

  private tick(): void {
    if (!this.bookId) return;
    this.collectElapsed();

    const now = Date.now();
    if (now - this.lastFlushAt >= FLUSH_INTERVAL_MS) {
      this.lastFlushAt = now;
      void this.flush(MIN_FLUSH_SECONDS);
    }
  }

  private collectElapsed(): void {
    if (!this.bookId) return;
    const now = Date.now();
    const isVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
    const isActive = now - this.lastActivityAt < IDLE_TIMEOUT_MS;

    if (isVisible && isActive && this.lastTickAt > 0) {
      const step = Math.min(Math.max(0, now - this.lastTickAt), MAX_TICK_STEP_MS);
      this.accumulatedMs += step;
      this.sessionActiveMs += step;
    }

    this.lastTickAt = now;
  }

  private flush(minSeconds: number): Promise<void> {
    if (!this.bookId) return this.flushQueue;

    const wholeSeconds = Math.floor(this.accumulatedMs / 1000);
    if (wholeSeconds < minSeconds) {
      return this.flushQueue;
    }

    this.accumulatedMs -= wholeSeconds * 1000;
    this.enqueueFlush(this.bookId, wholeSeconds);
    return this.flushQueue;
  }

  private enqueueFlush(bookId: string, seconds: number): void {
    this.flushQueue = this.flushQueue
      .then(() => addReadingSeconds(bookId, seconds))
      .catch((err) => {
        console.warn('Failed to persist reading seconds:', err);
      });
  }

  private attachListeners(): void {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      document.addEventListener('pointerdown', this.onUserActivity, { passive: true });
      document.addEventListener('keydown', this.onUserActivity, { passive: true });
      document.addEventListener('wheel', this.onUserActivity, { passive: true });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.onPageHide);
    }
  }

  private detachListeners(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      document.removeEventListener('pointerdown', this.onUserActivity);
      document.removeEventListener('keydown', this.onUserActivity);
      document.removeEventListener('wheel', this.onUserActivity);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.onPageHide);
    }
  }
}
