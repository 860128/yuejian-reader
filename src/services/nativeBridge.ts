import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { saveBookBlob } from './db';
import { probeRemoteRangeFile } from './remoteRangeFile';
import type {
  BookRecord,
  BookUploadedEvent,
  NativePickedFile,
  WifiServerInfo,
} from '../types/models';

export interface YueJianNativeInterface {
  startWifiServer(): Promise<WifiServerInfo>;
  stopWifiServer(): Promise<WifiServerInfo | void>;
  getWifiServerStatus(): Promise<WifiServerInfo>;
  setLanPairingConfig(options: { enabled?: boolean; regenerate?: boolean }): Promise<WifiServerInfo>;
  setLanAutoConfig(options: { autoStartOnOpen?: boolean; idleTimeoutMinutes?: number }): Promise<WifiServerInfo>;
  pickLocalBookFiles(): Promise<{ files: NativePickedFile[] }>;
  deleteBookFile(options: { nativePath: string }): Promise<{ deleted: boolean }>;
  listPendingUploads(): Promise<{ uploads: BookUploadedEvent[] }>;
  listStoredBookFiles(): Promise<{ files: BookUploadedEvent[] }>;
  acknowledgeUpload(options: { nativePath: string }): Promise<void>;
  setSuppressSelectionMenu(options: { suppressed: boolean }): Promise<{ suppressed: boolean }>;
  updateLanSyncState(options: { stateJson: string }): Promise<{ ok: boolean }>;
  updateLanSyncCovers(options: { coversJson: string }): Promise<{ ok: boolean }>;
  consumePendingLanSync(): Promise<{ hasPending: boolean; stateJson?: string }>;
  isIgnoringBatteryOptimizations(): Promise<{ ignoring: boolean }>;
  openBatteryOptimizationSettings(): Promise<{ opened: boolean }>;
  setMascotIcon(options: {
    mood: string;
    mode: 'clean' | 'auto' | 'manual';
    lastReadDateKey?: string;
    streakDays?: number;
  }): Promise<{ changed: boolean; activeMood: string; mode: 'clean' | 'auto' | 'manual' }>;
  getMascotIconState(): Promise<{
    mode: 'clean' | 'auto' | 'manual';
    manualMood: string;
    activeMood: string;
    lastReadDateKey: string;
    streakDays: number;
  }>;
  addListener(
    eventName: 'bookUploaded',
    listenerFunc: (event: BookUploadedEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'lanSyncPushed',
    listenerFunc: (event: { pushedAt: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'lanServerStopped',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'lanServerStateChanged',
    listenerFunc: (event: { running: boolean; reason?: string }) => void
  ): Promise<PluginListenerHandle>;
}

const YueJianNative = registerPlugin<YueJianNativeInterface>('YueJianNative');

const ACCEPTED_EXTENSIONS = '.epub,.pdf,.mobi,.azw3,.fb2,.cbz,.txt';

const DEFAULT_STOPPED_STATUS: WifiServerInfo = {
  running: false,
  url: '',
  ip: '',
  port: 0,
  uploadedCount: 0,
};

let lanHostClientFlag = false;

export function setLanHostClientFlag(active: boolean): void {
  lanHostClientFlag = active;
}

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function startWifiServer(): Promise<WifiServerInfo> {
  if (!isNativeAndroid()) {
    throw new Error('WiFi 局域网传书服务端仅支持在 Android 客户端运行');
  }
  return YueJianNative.startWifiServer();
}

export async function stopWifiServer(): Promise<void> {
  if (!isNativeAndroid()) {
    return;
  }
  await YueJianNative.stopWifiServer();
}

export async function getWifiServerStatus(): Promise<WifiServerInfo> {
  if (!isNativeAndroid()) {
    return { ...DEFAULT_STOPPED_STATUS };
  }
  return YueJianNative.getWifiServerStatus();
}

export async function setLanPairingConfig(options: {
  enabled?: boolean;
  regenerate?: boolean;
}): Promise<WifiServerInfo> {
  if (!isNativeAndroid()) {
    return {
      ...DEFAULT_STOPPED_STATUS,
      running: true,
      pairingEnabled: Boolean(options.enabled),
      pairingCode: options.enabled ? '482916' : '',
    };
  }
  return YueJianNative.setLanPairingConfig(options);
}

export async function setLanAutoConfig(options: {
  autoStartOnOpen?: boolean;
  idleTimeoutMinutes?: number;
}): Promise<WifiServerInfo> {
  if (!isNativeAndroid()) {
    return {
      ...DEFAULT_STOPPED_STATUS,
      running: true,
      autoStartOnOpen: Boolean(options.autoStartOnOpen),
      idleTimeoutMinutes:
        typeof options.idleTimeoutMinutes === 'number' ? options.idleTimeoutMinutes : 120,
    };
  }
  return YueJianNative.setLanAutoConfig(options);
}

export async function onBookUploaded(
  cb: (ev: BookUploadedEvent) => void
): Promise<() => void> {
  if (!isNativeAndroid()) {
    return () => {};
  }
  const handle = await YueJianNative.addListener('bookUploaded', cb);
  return () => {
    void handle.remove().catch(() => {});
  };
}

export async function listPendingUploads(): Promise<BookUploadedEvent[]> {
  if (!isNativeAndroid()) {
    return [];
  }
  const res = await YueJianNative.listPendingUploads();
  return Array.isArray(res?.uploads) ? res.uploads : [];
}

export async function listStoredBookFiles(): Promise<BookUploadedEvent[]> {
  if (!isNativeAndroid()) {
    return [];
  }
  const res = await YueJianNative.listStoredBookFiles();
  return Array.isArray(res?.files) ? res.files : [];
}

export async function acknowledgeUpload(nativePath: string): Promise<void> {
  if (!isNativeAndroid() || !nativePath) {
    return;
  }
  await YueJianNative.acknowledgeUpload({ nativePath });
}

export async function pickLocalBookFiles(): Promise<{
  nativeFiles?: NativePickedFile[];
  webFiles?: File[];
}> {
  if (isNativeAndroid()) {
    const res = await YueJianNative.pickLocalBookFiles();
    return { nativeFiles: Array.isArray(res?.files) ? res.files : [] };
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = ACCEPTED_EXTENSIONS;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '-9999px';
    input.style.opacity = '0';

    let settled = false;
    let focusTimer: number | undefined;

    const cleanup = () => {
      if (focusTimer !== undefined) {
        window.clearTimeout(focusTimer);
      }
      window.removeEventListener('focus', handleWindowFocus);
      input.removeEventListener('change', handleChange);
      input.removeEventListener('cancel', handleCancel);
      if (input.parentNode) {
        input.parentNode.removeChild(input);
      }
    };

    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ webFiles: files });
    };

    const handleChange = () => {
      const files = input.files ? Array.from(input.files) : [];
      finish(files);
    };

    const handleCancel = () => {
      finish([]);
    };

    const handleWindowFocus = () => {
      focusTimer = window.setTimeout(() => {
        if (!settled) {
          const files = input.files ? Array.from(input.files) : [];
          finish(files);
        }
      }, 400);
    };

    input.addEventListener('change', handleChange, { once: true });
    input.addEventListener('cancel', handleCancel, { once: true });
    window.addEventListener('focus', handleWindowFocus, { once: true });

    document.body.appendChild(input);
    input.click();
  });
}

export interface LoadBookFileOptions {
  onProgress?: (loaded: number, total: number) => void;
  onStage?: (stage: 'range-ready' | 'downloading' | 'reading-local') => void;
  preferRange?: boolean;
  signal?: AbortSignal;
}

function guessMimeType(format?: string, fileName?: string): string {
  const f = (format || '').toLowerCase();
  const n = (fileName || '').toLowerCase();
  if (f === 'pdf' || n.endsWith('.pdf')) return 'application/pdf';
  if (f === 'epub' || n.endsWith('.epub')) return 'application/epub+zip';
  if (f === 'cbz' || n.endsWith('.cbz')) return 'application/vnd.comicbook+zip';
  return '';
}

function linkAbortSignals(parent: AbortSignal | undefined, child: AbortController): () => void {
  if (!parent) return () => {};
  if (parent.aborted) {
    child.abort(parent.reason);
    return () => {};
  }
  const onAbort = () => child.abort(parent.reason);
  parent.addEventListener('abort', onAbort, { once: true });
  return () => parent.removeEventListener('abort', onAbort);
}

export async function loadBookFile(
  book: BookRecord,
  webBlobFallback?: Blob,
  onProgressOrOptions?: ((loaded: number, total: number) => void) | LoadBookFileOptions
): Promise<File> {
  const opts: LoadBookFileOptions =
    typeof onProgressOrOptions === 'function'
      ? { onProgress: onProgressOrOptions }
      : (onProgressOrOptions ?? {});
  const { onProgress, onStage, preferRange = false, signal } = opts;

  if (isNativeAndroid() && book.nativePath) {
    onStage?.('reading-local');
    const srcUrl = Capacitor.convertFileSrc(book.nativePath);
    const response = await fetch(srcUrl, { signal });
    if (!response.ok) {
      throw new Error(`无法读取本地书籍文件 (HTTP ${response.status}): ${book.fileName}`);
    }
    const totalHeader = Number(response.headers.get('content-length') || 0);
    const total = totalHeader > 0 ? totalHeader : book.fileSize || 0;
    const mimeType = response.headers.get('content-type') || guessMimeType(book.format, book.fileName) || undefined;

    if (response.body && typeof response.body.getReader === 'function' && total > 0) {
      const reader = response.body.getReader();
      const chunks: BlobPart[] = [];
      let loaded = 0;
      let lastNotifyAt = 0;
      while (true) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw new DOMException('Aborted', 'AbortError');
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          loaded += value.byteLength;
          const now = Date.now();
          if (now - lastNotifyAt >= 100) {
            lastNotifyAt = now;
            onProgress?.(loaded, total);
          }
        }
      }
      onProgress?.(loaded, total);
      const blob = new Blob(chunks, { type: mimeType });
      return new File([blob], book.fileName, { type: blob.type || mimeType });
    }

    const blob = await response.blob();
    return new File([blob], book.fileName, {
      type: blob.type || mimeType,
    });
  }

  if (!isNativeAndroid() && lanHostClientFlag && book.nativePath) {
    if (webBlobFallback && webBlobFallback.size > 0) {
      return new File([webBlobFallback], book.fileName, {
        type: webBlobFallback.type || undefined,
      });
    }
    const streamUrl = `${window.location.origin}/api/book-file?path=${encodeURIComponent(book.nativePath)}`;
    const isRangeEligible =
      preferRange &&
      (book.format === 'pdf' || book.format === 'epub' || book.format === 'cbz') &&
      (book.fileSize === 0 || book.fileSize >= 4 * 1024 * 1024);

    if (isRangeEligible) {
      const rangeFile = await probeRemoteRangeFile({
        url: streamUrl,
        name: book.fileName,
        fallbackType: guessMimeType(book.format, book.fileName),
        signal,
      });
      if (rangeFile) {
        onStage?.('range-ready');
        return rangeFile as unknown as File;
      }
    }

    onStage?.('downloading');
    const ctrl = new AbortController();
    const unlinkExternal = linkAbortSignals(signal, ctrl);
    let timedOut = false;
    let timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 15_000);
    const resetIdleTimer = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, ms);
    };

    try {
      const response = await fetch(streamUrl, { signal: ctrl.signal });
      if (!response.ok) {
        throw new Error(`无法从手机端读取书籍文件 (HTTP ${response.status}): ${book.fileName}`);
      }

      const totalHeader = Number(response.headers.get('content-length') || 0);
      const total = totalHeader > 0 ? totalHeader : book.fileSize || 0;
      const mimeType = response.headers.get('content-type') || undefined;

      let blob: Blob;
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks: BlobPart[] = [];
        let loaded = 0;
        let lastNotifyAt = 0;
        resetIdleTimer(25_000);

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            loaded += value.byteLength;
            resetIdleTimer(25_000);
            const now = Date.now();
            if (now - lastNotifyAt >= 120) {
              lastNotifyAt = now;
              onProgress?.(loaded, total);
            }
          }
        }
        onProgress?.(loaded, total);
        blob = new Blob(chunks, { type: mimeType });
      } else {
        resetIdleTimer(60_000);
        blob = await response.blob();
      }

      if (blob.size > 0 && blob.size <= 150 * 1024 * 1024) {
        void saveBookBlob(book.id, blob).catch(() => {});
      }
      return new File([blob], book.fileName, {
        type: blob.type || mimeType,
      });
    } catch (e) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (timedOut || (e as Error)?.name === 'AbortError') {
        throw new Error(`连接手机超时（请唤醒手机屏幕或确认开启电脑端服务）：${book.title || book.fileName}`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
      unlinkExternal();
    }
  }

  if (webBlobFallback) {
    return new File([webBlobFallback], book.fileName, {
      type: webBlobFallback.type || undefined,
    });
  }

  throw new Error(`未找到书籍文件内容: ${book.title || book.fileName}`);
}

export async function deleteNativeBookFile(nativePath?: string): Promise<void> {
  if (!isNativeAndroid() || !nativePath) {
    return;
  }
  await YueJianNative.deleteBookFile({ nativePath });
}

export async function setNativeSelectionMenuSuppressed(suppressed: boolean): Promise<void> {
  if (!isNativeAndroid()) {
    return;
  }
  try {
    await YueJianNative.setSuppressSelectionMenu({ suppressed });
  } catch {
    // ignore
  }
}

export async function updateLanSyncState(options: { stateJson: string }): Promise<{ ok: boolean }> {
  if (!isNativeAndroid()) {
    return { ok: false };
  }
  return YueJianNative.updateLanSyncState(options);
}

export async function updateLanSyncCovers(options: { coversJson: string }): Promise<{ ok: boolean }> {
  if (!isNativeAndroid()) {
    return { ok: false };
  }
  return YueJianNative.updateLanSyncCovers(options);
}

export async function consumePendingLanSync(): Promise<{ hasPending: boolean; stateJson?: string }> {
  if (!isNativeAndroid()) {
    return { hasPending: false };
  }
  return YueJianNative.consumePendingLanSync();
}

export async function onLanSyncPushed(
  cb: (ev: { pushedAt: number }) => void
): Promise<() => void> {
  if (!isNativeAndroid()) {
    return () => {};
  }
  const handle = await YueJianNative.addListener('lanSyncPushed', cb);
  return () => {
    void handle.remove().catch(() => {});
  };
}

export async function onLanServerStopped(cb: () => void): Promise<() => void> {
  if (!isNativeAndroid()) {
    return () => {};
  }
  const handle = await YueJianNative.addListener('lanServerStopped', cb);
  return () => {
    void handle.remove().catch(() => {});
  };
}

export async function onLanServerStateChanged(
  cb: (ev: { running: boolean; reason?: string }) => void
): Promise<() => void> {
  if (!isNativeAndroid()) {
    return () => {};
  }
  const handle = await YueJianNative.addListener('lanServerStateChanged', cb);
  return () => {
    void handle.remove().catch(() => {});
  };
}

export async function isIgnoringBatteryOptimizations(): Promise<boolean> {
  if (!isNativeAndroid()) return true;
  try {
    const res = await YueJianNative.isIgnoringBatteryOptimizations();
    return Boolean(res?.ignoring);
  } catch {
    return false;
  }
}

export async function openBatteryOptimizationSettings(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await YueJianNative.openBatteryOptimizationSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function setNativeMascotIcon(options: {
  mood: string;
  mode: 'clean' | 'auto' | 'manual';
  lastReadDateKey?: string;
  streakDays?: number;
}): Promise<{ changed: boolean; activeMood: string; mode: 'clean' | 'auto' | 'manual' }> {
  if (!isNativeAndroid()) {
    return { changed: false, activeMood: options.mood, mode: options.mode };
  }
  return YueJianNative.setMascotIcon(options);
}

export async function getNativeMascotIconState(): Promise<{
  mode: 'clean' | 'auto' | 'manual';
  manualMood: string;
  activeMood: string;
  lastReadDateKey: string;
  streakDays: number;
} | null> {
  if (!isNativeAndroid()) return null;
  try {
    return await YueJianNative.getMascotIconState();
  } catch {
    return null;
  }
}
