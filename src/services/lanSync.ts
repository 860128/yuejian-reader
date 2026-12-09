import {
  applyLanSyncCoversJson,
  exportLanSyncCoversJson,
  exportLanSyncStateJson,
  getAllBooks,
  mergeLanSyncStateJson,
} from './db';
import {
  consumePendingLanSync,
  deleteNativeBookFile,
  isNativeAndroid,
  setLanHostClientFlag,
  updateLanSyncCovers,
  updateLanSyncState,
} from './nativeBridge';

const WAS_LAN_CLIENT_KEY = 'yj_was_lan_client';
const COVERS_ETAG_KEY = 'yj_lan_covers_etag';
export const MAX_KEEPALIVE_BYTES = 60 * 1024;

export function shouldUseKeepalive(payload: string, requested?: boolean): boolean {
  if (!requested) return false;
  return new TextEncoder().encode(payload).byteLength <= MAX_KEEPALIVE_BYTES;
}

let lanClientActive = false;
let lanConnected = false;
let hasPendingPcPush = false;
let lanLastSyncedAt = 0;
let pushChain: Promise<boolean> = Promise.resolve(true);
let lastPushedCoversSig = '';

const statusListeners = new Set<() => void>();

function notifyStatusListeners(): void {
  for (const cb of statusListeners) {
    try {
      cb();
    } catch {
      // ignore listener error
    }
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function isLanClientActive(): boolean {
  return lanClientActive;
}

export function isLanConnected(): boolean {
  return lanConnected;
}

export function hasPendingLanPush(): boolean {
  return hasPendingPcPush;
}

export function getLanLastSyncedAt(): number {
  return lanLastSyncedAt;
}

export function markLanOfflineCached(): boolean {
  if (isNativeAndroid()) return false;
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(WAS_LAN_CLIENT_KEY) === '1') {
      lanClientActive = true;
      lanConnected = false;
      setLanHostClientFlag(true);
      notifyStatusListeners();
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function onLanSyncStatusChange(cb: () => void): () => void {
  statusListeners.add(cb);
  return () => {
    statusListeners.delete(cb);
  };
}

export async function detectLanClientMode(): Promise<boolean> {
  if (isNativeAndroid()) {
    lanClientActive = false;
    lanConnected = false;
    setLanHostClientFlag(false);
    return false;
  }

  try {
    const res = await fetchWithTimeout('/api/ping', { method: 'GET', cache: 'no-store' }, 1800);
    if (res.ok) {
      const data = (await res.json()) as { ok?: boolean; app?: string; mode?: string };
      const matched = Boolean(data?.ok === true && data?.app === 'YueJian' && data?.mode === 'lan-host');
      if (matched) {
        lanClientActive = true;
        lanConnected = true;
        setLanHostClientFlag(true);
        try {
          localStorage?.setItem(WAS_LAN_CLIENT_KEY, '1');
        } catch {
          // ignore
        }
        notifyStatusListeners();
        return true;
      }
    }
  } catch {
    // Phone may be sleeping or temporarily unreachable
  }

  if (markLanOfflineCached()) {
    return true;
  }

  lanClientActive = false;
  lanConnected = false;
  setLanHostClientFlag(false);
  return false;
}

export async function pullStateFromPhone(): Promise<boolean> {
  if (!lanClientActive) return false;
  try {
    const res = await fetchWithTimeout('/api/sync/state', { method: 'GET', cache: 'no-store' }, 5000);
    if (!res.ok) {
      lanConnected = false;
      notifyStatusListeners();
      return false;
    }
    const text = await res.text();
    await mergeLanSyncStateJson(text, { preferRemoteNativePath: true });
    await pullCoversFromPhoneIfNeeded();
    lanConnected = true;
    lanLastSyncedAt = Date.now();
    notifyStatusListeners();
    if (hasPendingPcPush) {
      void pushStateToPhone();
    }
    return true;
  } catch (e) {
    console.warn('pullStateFromPhone failed:', e);
    lanConnected = false;
    notifyStatusListeners();
    return false;
  }
}

export function pushStateToPhone(opts?: { keepalive?: boolean }): Promise<boolean> {
  if (!lanClientActive) return Promise.resolve(false);

  const runPush = async (): Promise<boolean> => {
    try {
      const stateJson = await exportLanSyncStateJson();
      const res = await fetchWithTimeout(
        '/api/sync/push',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: stateJson,
          keepalive: shouldUseKeepalive(stateJson, opts?.keepalive),
        },
        6000
      );
      if (!res.ok) {
        hasPendingPcPush = true;
        lanConnected = false;
        notifyStatusListeners();
        return false;
      }
      hasPendingPcPush = false;
      lanConnected = true;
      lanLastSyncedAt = Date.now();
      notifyStatusListeners();
      return true;
    } catch (e) {
      console.warn('pushStateToPhone failed:', e);
      hasPendingPcPush = true;
      lanConnected = false;
      notifyStatusListeners();
      return false;
    }
  };

  pushChain = pushChain.then(runPush, runPush);
  return pushChain;
}

export async function uploadFileToPhone(
  file: File
): Promise<{ ok: boolean; fileName: string; nativePath: string; fileSize: number }> {
  const res = await fetchWithTimeout(
    `/api/upload?name=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    },
    120_000
  );
  if (!res.ok) {
    throw new Error(`上传到手机端失败 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    ok?: boolean;
    fileName?: string;
    nativePath?: string;
    fileSize?: number;
    error?: string;
  };
  if (!data?.ok) {
    throw new Error(data?.error || '上传到手机端失败');
  }
  lanConnected = true;
  notifyStatusListeners();
  return {
    ok: true,
    fileName: data.fileName || file.name,
    nativePath: data.nativePath || '',
    fileSize: data.fileSize || file.size,
  };
}

async function pullCoversFromPhoneIfNeeded(): Promise<void> {
  if (!lanClientActive) return;
  try {
    const activeBooks = await getAllBooks({ includeRemoved: false });
    const missingIds = activeBooks.filter((b) => !b.coverDataUrl).map((b) => b.id);
    if (activeBooks.length > 0 && missingIds.length === 0) {
      return;
    }

    if (missingIds.length > 0) {
      const res = await fetchWithTimeout(
        `/api/sync/covers?ids=${encodeURIComponent(missingIds.join(','))}`,
        { method: 'GET', cache: 'no-store' },
        8000
      );
      if (!res.ok) return;
      const text = await res.text();
      await applyLanSyncCoversJson(text);
      return;
    }

    const prevEtag = typeof localStorage !== 'undefined' ? localStorage.getItem(COVERS_ETAG_KEY) || '' : '';
    const headers: Record<string, string> = {};
    if (prevEtag) {
      headers['If-None-Match'] = prevEtag;
    }
    const res = await fetchWithTimeout('/api/sync/covers', { method: 'GET', headers, cache: 'no-store' }, 8000);
    if (res.status === 304 || !res.ok) return;
    const etag = res.headers.get('ETag') || '';
    const text = await res.text();
    await applyLanSyncCoversJson(text);
    if (etag && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(COVERS_ETAG_KEY, etag);
      } catch {
        // ignore storage error
      }
    }
  } catch {
    // non-fatal cover cache fetch failure
  }
}

export async function syncPhoneSnapshotToNative(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    const [stateJson, covers] = await Promise.all([
      exportLanSyncStateJson(),
      exportLanSyncCoversJson(),
    ]);
    await updateLanSyncState({ stateJson });
    if (covers.signature !== lastPushedCoversSig) {
      await updateLanSyncCovers({ coversJson: covers.json });
      lastPushedCoversSig = covers.signature;
    }
  } catch (e) {
    console.warn('syncPhoneSnapshotToNative failed:', e);
  }
}

export async function consumeIncomingPcSyncOnPhone(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await consumePendingLanSync();
    if (!res?.hasPending || !res.stateJson) return false;
    const merged = await mergeLanSyncStateJson(res.stateJson);
    if (merged.removedNativePaths.length > 0) {
      await Promise.all(
        merged.removedNativePaths.map((p) => deleteNativeBookFile(p).catch(() => {}))
      );
    }
    await syncPhoneSnapshotToNative();
    lanLastSyncedAt = Date.now();
    notifyStatusListeners();
    return true;
  } catch (e) {
    console.warn('consumeIncomingPcSyncOnPhone failed:', e);
    return false;
  }
}
