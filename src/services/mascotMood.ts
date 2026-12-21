import type { ReadingDailyLog } from '../types/models';
import { getAllReadingLogs } from './db';
import { getNativeMascotIconState, isNativeAndroid, setNativeMascotIcon } from './nativeBridge';

export type MascotMood = 'fire' | 'happy' | 'wait' | 'sad' | 'melted';
export type MascotMode = 'auto' | 'manual';

export interface MascotMoodEvaluation {
  mood: MascotMood;
  streakDays: number;
  idleDays: number;
  lastReadDateKey: string;
  hasLogs: boolean;
}

export interface MascotPreference {
  mode: MascotMode;
  manualMood: MascotMood;
}

export interface MascotMoodMeta {
  label: string;
  shortLabel: string;
  emoji: string;
  previewUrl: string;
  ruleText: string;
  getQuote: (evalResult: MascotMoodEvaluation) => string;
}

const MASCOT_PREF_KEY = 'yj_mascot_icon_pref_v1';
const VALID_MOODS: ReadonlySet<string> = new Set(['fire', 'happy', 'wait', 'sad', 'melted']);

export const MASCOT_MOOD_ORDER: MascotMood[] = ['fire', 'happy', 'wait', 'sad', 'melted'];

export const MASCOT_MOOD_META: Record<MascotMood, MascotMoodMeta> = {
  fire: {
    label: '火力全开',
    shortLabel: '燃',
    emoji: '🔥',
    previewUrl: './mascot/fire.webp',
    ruleText: '连续阅读 ≥ 7 天',
    getQuote: (ev) =>
      ev.streakDays >= 7
        ? `已经连读 ${ev.streakDays} 天啦！本喵眼睛都在冒星星~`
        : '连读满 7 天就会变身成这个超燃形态！',
  },
  happy: {
    label: '元气开心',
    shortLabel: '开心',
    emoji: '😊',
    previewUrl: './mascot/happy.webp',
    ruleText: '默认 / 当天已读',
    getQuote: (ev) =>
      ev.hasLogs && ev.idleDays === 0
        ? `今天已经翻书啦，当前连读 ${ev.streakDays} 天~`
        : '随时等你来翻开下一本书！',
  },
  wait: {
    label: '乖巧等你',
    shortLabel: '等你',
    emoji: '🥺',
    previewUrl: './mascot/wait.webp',
    ruleText: '1～2 天未读',
    getQuote: (ev) =>
      ev.idleDays >= 1 && ev.idleDays <= 2
        ? `已经 ${ev.idleDays} 天没翻书了，本喵托腮等你回来…`
        : '两天没来翻书的话，她就会这样托腮撇嘴等你哦。',
  },
  sad: {
    label: '委屈淋雨',
    shortLabel: '委屈',
    emoji: '😢',
    previewUrl: './mascot/sad.webp',
    ruleText: '3～6 天未读',
    getQuote: (ev) =>
      ev.idleDays >= 3 && ev.idleDays <= 6
        ? `都 ${ev.idleDays} 天没看书啦，头顶小乌云开始下雨了…`
        : '连着 3～6 天没阅读，猫耳朵会垂下来淋小雨。',
  },
  melted: {
    label: '彻底融化',
    shortLabel: '融化',
    emoji: '🫠',
    previewUrl: './mascot/melted.webp',
    ruleText: '≥ 7 天未读',
    getQuote: (ev) =>
      ev.idleDays >= 7
        ? `已经 ${ev.idleDays} 天没来啦…书本都结蜘蛛网，喵魂要飘走了`
        : '整整一周没翻书，猫娘会直接融化成一滩年糕！',
  },
};

function isValidMood(val: unknown): val is MascotMood {
  return typeof val === 'string' && VALID_MOODS.has(val);
}

function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseDateKeyUtcMs(dateKey: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return Date.UTC(y, m - 1, d);
}

export function computeMascotMoodFromLogs(
  logs: ReadingDailyLog[],
  now: Date = new Date()
): MascotMoodEvaluation {
  const readDays = new Set<string>();
  for (const log of logs) {
    if (!log || typeof log.dateKey !== 'string') continue;
    if ((log.seconds || 0) <= 0) continue;
    if (parseDateKeyUtcMs(log.dateKey) === null) continue;
    readDays.add(log.dateKey.trim());
  }

  if (readDays.size === 0) {
    return {
      mood: 'happy',
      streakDays: 0,
      idleDays: 0,
      lastReadDateKey: '',
      hasLogs: false,
    };
  }

  const todayKey = formatLocalDateKey(now);
  const todayMs = parseDateKeyUtcMs(todayKey)!;

  const sortedKeys = Array.from(readDays).sort();
  let lastReadDateKey = '';
  for (let i = sortedKeys.length - 1; i >= 0; i -= 1) {
    if (sortedKeys[i] <= todayKey) {
      lastReadDateKey = sortedKeys[i];
      break;
    }
  }

  if (!lastReadDateKey) {
    // Only future-dated logs exist; clamp safely to idleDays = 0.
    return {
      mood: 'happy',
      streakDays: 0,
      idleDays: 0,
      lastReadDateKey: sortedKeys[sortedKeys.length - 1],
      hasLogs: true,
    };
  }

  const lastMs = parseDateKeyUtcMs(lastReadDateKey)!;
  const idleDays = Math.max(0, Math.floor((todayMs - lastMs) / 86_400_000));

  let streakDays = 0;
  if (idleDays <= 1) {
    let cursorMs = lastMs;
    while (true) {
      const dt = new Date(cursorMs);
      const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
      if (!readDays.has(key)) break;
      streakDays += 1;
      cursorMs -= 86_400_000;
    }
  }

  let mood: MascotMood = 'happy';
  if (idleDays >= 7) {
    mood = 'melted';
  } else if (idleDays >= 3) {
    mood = 'sad';
  } else if (idleDays >= 1) {
    mood = 'wait';
  } else if (streakDays >= 7) {
    mood = 'fire';
  }

  return {
    mood,
    streakDays,
    idleDays,
    lastReadDateKey,
    hasLogs: true,
  };
}

export function getMascotPreference(): MascotPreference {
  try {
    const raw = localStorage.getItem(MASCOT_PREF_KEY);
    if (!raw) return { mode: 'auto', manualMood: 'happy' };
    const parsed = JSON.parse(raw) as Partial<MascotPreference>;
    return {
      mode: parsed.mode === 'manual' ? 'manual' : 'auto',
      manualMood: isValidMood(parsed.manualMood) ? parsed.manualMood : 'happy',
    };
  } catch {
    return { mode: 'auto', manualMood: 'happy' };
  }
}

function saveMascotPreference(pref: MascotPreference): void {
  try {
    localStorage.setItem(MASCOT_PREF_KEY, JSON.stringify(pref));
  } catch {
    // ignore storage errors
  }
}

export async function applyMascotSelection(options: {
  mode: MascotMode;
  manualMood?: MascotMood;
  logs: ReadingDailyLog[];
}): Promise<{
  mode: MascotMode;
  activeMood: MascotMood;
  changed: boolean;
  evaluation: MascotMoodEvaluation;
  isNative: boolean;
}> {
  const prev = getMascotPreference();
  const nextMode: MascotMode = options.mode === 'manual' ? 'manual' : 'auto';
  const nextManual: MascotMood = isValidMood(options.manualMood)
    ? options.manualMood
    : prev.manualMood;

  saveMascotPreference({ mode: nextMode, manualMood: nextManual });

  const evaluation = computeMascotMoodFromLogs(options.logs);
  const targetMood: MascotMood = nextMode === 'manual' ? nextManual : evaluation.mood;
  const native = isNativeAndroid();

  let changed = false;
  if (native) {
    try {
      const res = await setNativeMascotIcon({
        mood: targetMood,
        mode: nextMode,
        lastReadDateKey: evaluation.lastReadDateKey,
        streakDays: evaluation.streakDays,
      });
      changed = Boolean(res?.changed);
    } catch {
      // swallow native error to avoid breaking UI flow
    }
  }

  return {
    mode: nextMode,
    activeMood: targetMood,
    changed,
    evaluation,
    isNative: native,
  };
}

export async function syncMascotIconFromLogs(logs?: ReadingDailyLog[]): Promise<void> {
  try {
    const resolvedLogs = logs ?? (await getAllReadingLogs());
    let hasLocalPref = false;
    try {
      hasLocalPref = localStorage.getItem(MASCOT_PREF_KEY) !== null;
    } catch {
      hasLocalPref = false;
    }

    let pref = getMascotPreference();
    if (!hasLocalPref && isNativeAndroid()) {
      const nativeState = await getNativeMascotIconState();
      if (nativeState) {
        pref = {
          mode: nativeState.mode === 'manual' ? 'manual' : 'auto',
          manualMood: isValidMood(nativeState.manualMood) ? nativeState.manualMood : 'happy',
        };
        saveMascotPreference(pref);
      }
    }

    await applyMascotSelection({
      mode: pref.mode,
      manualMood: pref.manualMood,
      logs: resolvedLogs,
    });
  } catch {
    // ignore background sync failures
  }
}
