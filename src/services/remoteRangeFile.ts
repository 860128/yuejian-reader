const DEFAULT_CHUNK_SIZE = 512 * 1024; // 512 KB
const DEFAULT_MAX_CACHED_CHUNKS = 192; // ~96 MB LRU
const CHUNK_TIMEOUT_MS = 20_000;
const PROBE_TIMEOUT_MS = 8_000;
const MAX_RETRIES = 2;

export interface RangeReadableFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly lastModified: number;
  readonly isRemoteRange: true;
  slice(start?: number, end?: number, contentType?: string): Blob;
  arrayBuffer(): Promise<ArrayBuffer>;
  abort(): void;
}

class RemoteRangeSlice {
  readonly #reader: RemoteRangeFile;
  readonly #start: number;
  readonly #end: number;
  readonly type: string;

  constructor(reader: RemoteRangeFile, start: number, end: number, type: string) {
    this.#reader = reader;
    this.#start = start;
    this.#end = end;
    this.type = type;
  }

  get size(): number {
    return Math.max(0, this.#end - this.#start);
  }

  slice(start = 0, end = this.size, contentType = ''): Blob {
    const [relStart, relEnd] = normalizeSliceBounds(this.size, start, end);
    return new RemoteRangeSlice(
      this.#reader,
      this.#start + relStart,
      this.#start + relEnd,
      contentType
    ) as unknown as Blob;
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return this.#reader.readRange(this.#start, this.#end);
  }

  async text(): Promise<string> {
    const buf = await this.arrayBuffer();
    return new TextDecoder().decode(buf);
  }

  async bytes(): Promise<Uint8Array> {
    const buf = await this.arrayBuffer();
    return new Uint8Array(buf);
  }
}

function normalizeSliceBounds(total: number, start?: number, end?: number): [number, number] {
  const safeTotal = Math.max(0, Math.floor(total));
  let s = start === undefined ? 0 : Math.trunc(Number(start));
  let e = end === undefined ? safeTotal : Math.trunc(Number(end));
  if (!Number.isFinite(s)) s = 0;
  if (!Number.isFinite(e)) e = safeTotal;
  if (s < 0) s = Math.max(safeTotal + s, 0);
  else s = Math.min(s, safeTotal);
  if (e < 0) e = Math.max(safeTotal + e, 0);
  else e = Math.min(e, safeTotal);
  if (e < s) e = s;
  return [s, e];
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function linkAbortSignal(parent: AbortSignal | undefined, child: AbortController): () => void {
  if (!parent) return () => {};
  if (parent.aborted) {
    child.abort(parent.reason);
    return () => {};
  }
  const onAbort = () => child.abort(parent.reason);
  parent.addEventListener('abort', onAbort, { once: true });
  return () => parent.removeEventListener('abort', onAbort);
}

export interface RemoteRangeFileOptions {
  url: string;
  name: string;
  type: string;
  size: number;
  chunkSize?: number;
  maxCachedChunks?: number;
  externalSignal?: AbortSignal;
  onChunkLoaded?: (bytes: number) => void;
}

export class RemoteRangeFile implements RangeReadableFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly lastModified: number;
  readonly isRemoteRange = true as const;

  readonly #url: string;
  readonly #chunkSize: number;
  readonly #maxCachedChunks: number;
  readonly #abortCtrl = new AbortController();
  readonly #unlinkExternal: () => void;
  readonly #onChunkLoaded?: (bytes: number) => void;
  readonly #cache = new Map<number, Uint8Array>();
  readonly #inFlight = new Map<number, Promise<Uint8Array>>();

  constructor(options: RemoteRangeFileOptions) {
    this.#url = options.url;
    this.name = options.name;
    this.type = options.type;
    this.size = Math.max(0, Math.floor(options.size));
    this.lastModified = Date.now();
    this.#chunkSize = Math.max(1024, Math.floor(options.chunkSize ?? DEFAULT_CHUNK_SIZE));
    this.#maxCachedChunks = Math.max(1, Math.floor(options.maxCachedChunks ?? DEFAULT_MAX_CACHED_CHUNKS));
    this.#onChunkLoaded = options.onChunkLoaded;
    this.#unlinkExternal = linkAbortSignal(options.externalSignal, this.#abortCtrl);
  }

  getCachedChunkCount(): number {
    return this.#cache.size;
  }

  slice(start?: number, end?: number, contentType = ''): Blob {
    const [s, e] = normalizeSliceBounds(this.size, start, end);
    return new RemoteRangeSlice(this, s, e, contentType || this.type) as unknown as Blob;
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return this.readRange(0, this.size);
  }

  abort(): void {
    this.#unlinkExternal();
    if (!this.#abortCtrl.signal.aborted) {
      this.#abortCtrl.abort(new DOMException('Aborted', 'AbortError'));
    }
    this.#inFlight.clear();
  }

  async readRange(start: number, end: number): Promise<ArrayBuffer> {
    const [s, e] = normalizeSliceBounds(this.size, start, end);
    const totalLen = e - s;
    if (totalLen === 0) {
      return new ArrayBuffer(0);
    }
    if (this.#abortCtrl.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const firstChunk = Math.floor(s / this.#chunkSize);
    const lastChunk = Math.floor((e - 1) / this.#chunkSize);

    const chunkPromises: Array<Promise<Uint8Array>> = [];
    for (let idx = firstChunk; idx <= lastChunk; idx += 1) {
      chunkPromises.push(this.#getChunk(idx));
    }

    const chunks = await Promise.all(chunkPromises);
    const out = new Uint8Array(totalLen);
    let writeOffset = 0;

    for (let i = 0; i < chunks.length; i += 1) {
      const chunkIdx = firstChunk + i;
      const chunkStart = chunkIdx * this.#chunkSize;
      const data = chunks[i];
      const copyFrom = Math.max(0, s - chunkStart);
      const copyTo = Math.min(data.byteLength, e - chunkStart);
      if (copyTo > copyFrom) {
        out.set(data.subarray(copyFrom, copyTo), writeOffset);
        writeOffset += copyTo - copyFrom;
      }
    }

    return out.buffer;
  }

  #getChunk(chunkIdx: number): Promise<Uint8Array> {
    const cached = this.#cache.get(chunkIdx);
    if (cached) {
      // Refresh LRU order.
      this.#cache.delete(chunkIdx);
      this.#cache.set(chunkIdx, cached);
      return Promise.resolve(cached);
    }

    const existing = this.#inFlight.get(chunkIdx);
    if (existing) {
      return existing;
    }

    const promise = this.#fetchChunk(chunkIdx)
      .then((bytes) => {
        if (!this.#abortCtrl.signal.aborted) {
          this.#cache.set(chunkIdx, bytes);
          while (this.#cache.size > this.#maxCachedChunks) {
            const oldestKey = this.#cache.keys().next().value;
            if (oldestKey === undefined) break;
            this.#cache.delete(oldestKey);
          }
          this.#onChunkLoaded?.(bytes.byteLength);
        }
        return bytes;
      })
      .finally(() => {
        this.#inFlight.delete(chunkIdx);
      });

    this.#inFlight.set(chunkIdx, promise);
    return promise;
  }

  async #fetchChunk(chunkIdx: number): Promise<Uint8Array> {
    const start = chunkIdx * this.#chunkSize;
    const end = Math.min(this.size - 1, start + this.#chunkSize - 1);
    const expectedLen = end - start + 1;

    let lastErr: unknown;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      if (this.#abortCtrl.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const reqCtrl = new AbortController();
      const unlink = linkAbortSignal(this.#abortCtrl.signal, reqCtrl);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        reqCtrl.abort(new DOMException('Chunk request timed out', 'TimeoutError'));
      }, CHUNK_TIMEOUT_MS);

      try {
        const res = await fetch(this.#url, {
          headers: { Range: `bytes=${start}-${end}` },
          signal: reqCtrl.signal,
        });

        if (res.status === 404) {
          throw new Error(`无法从手机端读取书籍文件 (HTTP 404): ${this.name}`);
        }
        if (res.status >= 400 && res.status < 500) {
          throw new Error(`分片读取被拒绝 (HTTP ${res.status}): ${this.name}`);
        }
        if (!res.ok) {
          throw new Error(`分片读取失败 (HTTP ${res.status}): ${this.name}`);
        }

        const raw = new Uint8Array(await res.arrayBuffer());
        if (res.status === 200) {
          if (raw.byteLength < end + 1) {
            return raw.subarray(start);
          }
          return raw.slice(start, end + 1);
        }
        if (raw.byteLength > expectedLen) {
          return raw.slice(0, expectedLen);
        }
        return raw;
      } catch (err) {
        lastErr = err;
        const msg = (err as Error)?.message || '';
        const isClientCancel = this.#abortCtrl.signal.aborted;
        const isHttp4xx = msg.includes('HTTP 4');
        if (isClientCancel || isHttp4xx || attempt >= MAX_RETRIES) {
          if (timedOut) {
            throw new Error(`读取手机端分片超时，请确认屏幕未断联: ${this.name}`);
          }
          throw err;
        }
        const backoff = attempt === 0 ? 300 : 900;
        await waitMs(backoff, this.#abortCtrl.signal);
      } finally {
        clearTimeout(timer);
        unlink();
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(`分片读取失败: ${this.name}`);
  }
}

export async function probeRemoteRangeFile(options: {
  url: string;
  name: string;
  fallbackType?: string;
  signal?: AbortSignal;
  onChunkLoaded?: (bytes: number) => void;
}): Promise<RemoteRangeFile | null> {
  const probeCtrl = new AbortController();
  const unlink = linkAbortSignal(options.signal, probeCtrl);
  const timer = setTimeout(() => {
    probeCtrl.abort(new DOMException('HEAD probe timeout', 'TimeoutError'));
  }, PROBE_TIMEOUT_MS);

  try {
    const res = await fetch(options.url, {
      method: 'HEAD',
      signal: probeCtrl.signal,
    });
    if (res.status === 404) {
      throw new Error(`无法从手机端读取书籍文件 (HTTP 404): ${options.name}`);
    }
    if (!res.ok) {
      throw new Error(`无法从手机端读取书籍文件 (HTTP ${res.status}): ${options.name}`);
    }

    const acceptRanges = (res.headers.get('accept-ranges') || '').toLowerCase();
    const contentLength = Number(res.headers.get('content-length') || 0);
    const contentType = res.headers.get('content-type') || options.fallbackType || '';

    if (acceptRanges.includes('bytes') && Number.isFinite(contentLength) && contentLength > 0) {
      return new RemoteRangeFile({
        url: options.url,
        name: options.name,
        type: contentType,
        size: contentLength,
        externalSignal: options.signal,
        onChunkLoaded: options.onChunkLoaded,
      });
    }
    return null;
  } catch (err) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const msg = (err as Error)?.message || '';
    if (msg.includes('HTTP ')) {
      throw err;
    }
    // If HEAD failed for transient reasons (e.g., server quirk), let caller try streaming fallback.
    return null;
  } finally {
    clearTimeout(timer);
    unlink();
  }
}

export function isRemoteRangeFile(file: unknown): file is RemoteRangeFile {
  return Boolean(
    file &&
      typeof file === 'object' &&
      (file as Partial<RemoteRangeFile>).isRemoteRange === true &&
      typeof (file as Partial<RemoteRangeFile>).readRange === 'function'
  );
}
