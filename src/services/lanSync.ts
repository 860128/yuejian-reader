import { exportLanSyncStateJson, mergeLanSyncStateJson } from './db';
import {
  consumePendingLanSync,
  isNativeAndroid,
  setLanHostClientFlag,
  updateLanSyncState,
} from './nativeBridge';

let lanClientActive = false;
let lanLastSyncedAt = 0;
let pushChain: Promise<boolean> = Promise.resolve(true);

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

export function isLanClientActive(): boolean {
  return lanClientActive;
}

export function getLanLastSyncedAt(): number {
  return lanLastSyncedAt;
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
    setLanHostClientFlag(false);
    return false;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2000);
  try {
    const res = await fetch('/api/ping', {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (!res.ok) {
      lanClientActive = false;
      setLanHostClientFlag(false);
      return false;
    }
    const data = (await res.json()) as { ok?: boolean; app?: string; mode?: string };
    const matched = Boolean(data?.ok === true && data?.app === 'YueJian' && data?.mode === 'lan-host');
    lanClientActive = matched;
    setLanHostClientFlag(matched);
    if (matched) notifyStatusListeners();
    return matched;
  } catch {
    lanClientActive = false;
    setLanHostClientFlag(false);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function pullStateFromPhone(): Promise<boolean> {
  if (!lanClientActive) return false;
  try {
    const res = await fetch('/api/sync/state', { method: 'GET', cache: 'no-store' });
    if (!res.ok) return false;
    const text = await res.text();
    await mergeLanSyncStateJson(text);
    lanLastSyncedAt = Date.now();
    notifyStatusListeners();
    return true;
  } catch (e) {
    console.warn('pullStateFromPhone failed:', e);
    return false;
  }
}

export function pushStateToPhone(opts?: { keepalive?: boolean }): Promise<boolean> {
  if (!lanClientActive) return Promise.resolve(false);

  const runPush = async (): Promise<boolean> => {
    try {
      const stateJson = await exportLanSyncStateJson();
      const res = await fetch('/api/sync/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: stateJson,
        keepalive: Boolean(opts?.keepalive),
      });
      if (!res.ok) return false;
      lanLastSyncedAt = Date.now();
      notifyStatusListeners();
      return true;
    } catch (e) {
      console.warn('pushStateToPhone failed:', e);
      return false;
    }
  };

  pushChain = pushChain.then(runPush, runPush);
  return pushChain;
}

export async function uploadFileToPhone(
  file: File
): Promise<{ ok: boolean; fileName: string; nativePath: string; fileSize: number }> {
  const res = await fetch(`/api/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
    },
    body: file,
  });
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
  return {
    ok: true,
    fileName: data.fileName || file.name,
    nativePath: data.nativePath || '',
    fileSize: data.fileSize || file.size,
  };
}

export async function syncPhoneSnapshotToNative(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    const stateJson = await exportLanSyncStateJson();
    await updateLanSyncState({ stateJson });
  } catch (e) {
    console.warn('syncPhoneSnapshotToNative failed:', e);
  }
}

export async function consumeIncomingPcSyncOnPhone(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await consumePendingLanSync();
    if (!res?.hasPending || !res.stateJson) return false;
    await mergeLanSyncStateJson(res.stateJson);
    await syncPhoneSnapshotToNative();
    lanLastSyncedAt = Date.now();
    notifyStatusListeners();
    return true;
  } catch (e) {
    console.warn('consumeIncomingPcSyncOnPhone failed:', e);
    return false;
  }
}
