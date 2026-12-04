import type { BookUploadedEvent } from '../types/models';

export interface UploadQueueProgress {
  index: number;
  total: number;
}

export interface UploadBatchSummary {
  total: number;
  succeeded: number;
  failed: number;
}

/**
 * Serializes incoming native upload events FIFO with single-item concurrency so
 * batch uploads of large EPUB/PDF/manga volumes do not overwhelm WebView memory.
 * Deduplicates items by `nativePath` across waiting and in-flight entries.
 */
export class NativeUploadQueue<T = unknown> {
  private queue: BookUploadedEvent[] = [];
  private queuedPaths = new Set<string>();
  private inFlightPath: string | null = null;
  private draining = false;
  private batchTotal = 0;
  private batchProcessed = 0;
  private batchSucceeded = 0;
  private batchFailed = 0;

  private processor: (ev: BookUploadedEvent, progress: UploadQueueProgress) => Promise<T | undefined>;
  private onItemDone?: (ev: BookUploadedEvent, result: T | undefined) => void;
  private onBatchComplete?: (summary: UploadBatchSummary) => void;

  constructor(opts: {
    processor: (ev: BookUploadedEvent, progress: UploadQueueProgress) => Promise<T | undefined>;
    onItemDone?: (ev: BookUploadedEvent, result: T | undefined) => void;
    onBatchComplete?: (summary: UploadBatchSummary) => void;
  }) {
    this.processor = opts.processor;
    this.onItemDone = opts.onItemDone;
    this.onBatchComplete = opts.onBatchComplete;
  }

  enqueue(events: BookUploadedEvent[]): number {
    let added = 0;
    for (const ev of events) {
      if (!ev?.nativePath || !ev.fileName) continue;
      if (this.inFlightPath === ev.nativePath || this.queuedPaths.has(ev.nativePath)) {
        continue;
      }
      this.queuedPaths.add(ev.nativePath);
      this.queue.push(ev);
      this.batchTotal += 1;
      added += 1;
    }
    if (added > 0 && !this.draining) {
      void this.drain();
    }
    return added;
  }

  isBusy(): boolean {
    return this.draining || this.queue.length > 0;
  }

  getQueuedCount(): number {
    return this.queue.length + (this.inFlightPath ? 1 : 0);
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const ev = this.queue.shift()!;
        this.queuedPaths.delete(ev.nativePath);
        this.inFlightPath = ev.nativePath;
        this.batchProcessed += 1;

        try {
          const result = await this.processor(ev, {
            index: this.batchProcessed,
            total: Math.max(this.batchTotal, this.batchProcessed),
          });
          if (result !== undefined) {
            this.batchSucceeded += 1;
          }
          this.onItemDone?.(ev, result);
        } catch (err) {
          this.batchFailed += 1;
          console.warn('NativeUploadQueue item failed:', ev.fileName, err);
        } finally {
          this.inFlightPath = null;
        }
      }

      const summary: UploadBatchSummary = {
        total: this.batchProcessed,
        succeeded: this.batchSucceeded,
        failed: this.batchFailed,
      };
      this.batchTotal = 0;
      this.batchProcessed = 0;
      this.batchSucceeded = 0;
      this.batchFailed = 0;
      if (summary.total > 0) {
        this.onBatchComplete?.(summary);
      }
    } finally {
      this.draining = false;
      if (this.queue.length > 0) {
        void this.drain();
      }
    }
  }
}

/**
 * Returns supported book files in native storage whose `nativePath` is absent from all
 * known IndexedDB book records (both active and soft-removed `fileKept` entries).
 */
export function findOrphanedNativeFiles(
  storedFiles: BookUploadedEvent[],
  knownBooks: Array<{ nativePath?: string }>,
  isSupportedFile: (fileName: string) => boolean
): BookUploadedEvent[] {
  const knownPaths = new Set<string>();
  for (const book of knownBooks) {
    if (book.nativePath) {
      knownPaths.add(book.nativePath);
    }
  }

  const seen = new Set<string>();
  const orphans: BookUploadedEvent[] = [];
  for (const item of storedFiles) {
    if (!item?.nativePath || !item.fileName) continue;
    if (seen.has(item.nativePath)) continue;
    seen.add(item.nativePath);
    if (!isSupportedFile(item.fileName)) continue;
    if (knownPaths.has(item.nativePath)) continue;
    orphans.push(item);
  }
  return orphans;
}
