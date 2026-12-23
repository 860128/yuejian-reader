import type { ReadingDailyLog } from '../types/models';
import { getAllReadingLogs } from './db';
import { getNativeMascotIconState, isNativeAndroid, setNativeMascotIcon } from './nativeBridge';

export type MascotMood =
  | 'classic'
  | 'coffee'
  | 'glasses'
  | 'cool'
  | 'detective'
  | 'nightowl'
  | 'sleepy'
  | 'fire'
  | 'crown'
  | 'cyber'
  | 'sideeye'
  | 'rain'
  | 'melted'
  | 'slime';

export type MascotMode = 'clean' | 'auto' | 'manual';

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
  group: 'positive' | 'neglect';
  previewUrl: string;
  ruleText: string;
  getQuote: (evalResult: MascotMoodEvaluation) => string;
}

const MASCOT_PREF_KEY = 'yj_mascot_icon_pref_v1';

export const MASCOT_POSITIVE_ORDER: MascotMood[] = [
  'classic',
  'coffee',
  'glasses',
  'cool',
  'detective',
  'nightowl',
  'sleepy',
  'fire',
  'crown',
  'cyber',
];

// 日常轮换仅使用 7 款常规正向皮肤；里程碑专属皮肤 fire(7天)/crown(14天)/cyber(30天) 仅在达成连读时触发
export const MASCOT_DAILY_ROTATION_ORDER: MascotMood[] = [
  'classic',
  'coffee',
  'glasses',
  'cool',
  'detective',
  'nightowl',
  'sleepy',
];

export const MASCOT_NEGLECT_ORDER: MascotMood[] = ['sideeye', 'rain', 'melted', 'slime'];

export const MASCOT_MOOD_ORDER: MascotMood[] = [
  ...MASCOT_POSITIVE_ORDER,
  ...MASCOT_NEGLECT_ORDER,
];

const VALID_MOODS: ReadonlySet<string> = new Set(MASCOT_MOOD_ORDER);

function normalizeMood(val: unknown): MascotMood {
  if (typeof val !== 'string') return 'classic';
  const trimmed = val.trim();
  if (trimmed === 'happy') return 'classic';
  if (trimmed === 'wait') return 'sideeye';
  if (trimmed === 'sad') return 'rain';
  return VALID_MOODS.has(trimmed) ? (trimmed as MascotMood) : 'classic';
}

export const MASCOT_MOOD_META: Record<MascotMood, MascotMoodMeta> = {
  classic: {
    label: '元气招牌',
    shortLabel: '招牌',
    emoji: '😊',
    group: 'positive',
    previewUrl: './mascot/classic.webp',
    ruleText: '默认 / 每日轮换',
    getQuote: (ev) =>
      ev.hasLogs && ev.idleDays === 0
        ? `今天已经翻书啦，连读 ${ev.streakDays} 天，元气满满~`
        : '随时等你来翻开下一本书！',
  },
  coffee: {
    label: '晨读咖啡',
    shortLabel: '咖啡',
    emoji: '☕',
    group: 'positive',
    previewUrl: './mascot/coffee.webp',
    ruleText: '每日轮换皮肤',
    getQuote: () => '早安呀，配一杯热咖啡开启今天的阅读吧~',
  },
  glasses: {
    label: '学霸推镜',
    shortLabel: '学霸',
    emoji: '🤓',
    group: 'positive',
    previewUrl: './mascot/glasses.webp',
    ruleText: '每日轮换皮肤',
    getQuote: () => '镜片反光中！今天也要把书里的干货统统啃下来。',
  },
  cool: {
    label: '墨镜大佬',
    shortLabel: '墨镜',
    emoji: '😎',
    group: 'positive',
    previewUrl: './mascot/cool.webp',
    ruleText: '每日轮换皮肤',
    getQuote: () => '按时读书的人，走在路上都自带墨镜BGM。',
  },
  detective: {
    label: '侦探放大镜',
    shortLabel: '侦探',
    emoji: '🔍',
    group: 'positive',
    previewUrl: './mascot/detective.webp',
    ruleText: '每日轮换皮肤',
    getQuote: () => '放大镜已就位——让我看看你今天藏了哪本好书！',
  },
  nightowl: {
    label: '被窝手电筒',
    shortLabel: '夜读',
    emoji: '🔦',
    group: 'positive',
    previewUrl: './mascot/nightowl.webp',
    ruleText: '每日轮换皮肤',
    getQuote: () => '嘘，躲被窝打手电再看一章（记得早点睡哦）。',
  },
  sleepy: {
    label: '看书犯困',
    shortLabel: '犯困',
    emoji: '😴',
    group: 'positive',
    previewUrl: './mascot/sleepy.webp',
    ruleText: '每日轮换皮肤',
    getQuote: () => '看累了就伸个懒腰，睡一觉明天继续翻~',
  },
  fire: {
    label: '烈焰觉醒',
    shortLabel: '烈焰',
    emoji: '🔥',
    group: 'positive',
    previewUrl: './mascot/fire.webp',
    ruleText: '连读 7 天',
    getQuote: (ev) =>
      ev.streakDays >= 7
        ? `连读 ${ev.streakDays} 天！火焰已经燃起来啦~`
        : '连读满 7 天就能直接触发烈焰觉醒！',
  },
  crown: {
    label: '金冠加冕',
    shortLabel: '皇冠',
    emoji: '👑',
    group: 'positive',
    previewUrl: './mascot/crown.webp',
    ruleText: '连读 14 天倍增',
    getQuote: (ev) =>
      ev.streakDays >= 14
        ? `连读 ${ev.streakDays} 天，书海女王金冠已加冕！`
        : '连读达到 14 天倍数就会解锁金冠皮肤哦。',
  },
  cyber: {
    label: '赛博霓虹',
    shortLabel: '赛博',
    emoji: '✨',
    group: 'positive',
    previewUrl: './mascot/cyber.webp',
    ruleText: '连读 30 天倍增',
    getQuote: (ev) =>
      ev.streakDays >= 30
        ? `连读 ${ev.streakDays} 天！传说级赛博霓虹形态启动~`
        : '连读达到 30 天倍数时会点亮限定赛博皮肤。',
  },
  sideeye: {
    label: '死亡斜视',
    shortLabel: '斜视 1天',
    emoji: '😒',
    group: 'neglect',
    previewUrl: './mascot/sideeye.webp',
    ruleText: '1 天未读 · 18:00 后',
    getQuote: (ev) =>
      ev.idleDays === 1
        ? '哦？已经一天没翻书了，你小子今天不打算读了吗？'
        : '断更 1 天到了傍晚还没读，就会收到这个幽怨斜视。',
  },
  rain: {
    label: '垂耳淋雨',
    shortLabel: '淋雨 2-3天',
    emoji: '🌧️',
    group: 'neglect',
    previewUrl: './mascot/rain.webp',
    ruleText: '2～3 天未读',
    getQuote: (ev) =>
      ev.idleDays >= 2 && ev.idleDays <= 3
        ? `已经 ${ev.idleDays} 天没来啦，猫耳朵都垂下来淋小雨了…`
        : '2～3 天没阅读，头顶的小乌云就会开始滴雨。',
  },
  melted: {
    label: '彻底融化',
    shortLabel: '融化 4-6天',
    emoji: '🫠',
    group: 'neglect',
    previewUrl: './mascot/melted.webp',
    ruleText: '4～6 天未读',
    getQuote: (ev) =>
      ev.idleDays >= 4 && ev.idleDays <= 6
        ? `都 ${ev.idleDays} 天没翻书了，本喵已经融化成冰淇淋啦…`
        : '4～6 天没翻书，猫娘就会彻底融化摊平。',
  },
  slime: {
    label: '紫猫史莱姆',
    shortLabel: '史莱姆 7天+',
    emoji: '🫧',
    group: 'neglect',
    previewUrl: './mascot/slime.webp',
    ruleText: '≥ 7 天未读',
    getQuote: (ev) =>
      ev.idleDays >= 7
        ? `已经 ${ev.idleDays} 天没看书…彻底退化成软乎乎的紫猫史莱姆啦，快翻一页救救我！`
        : '整整一周没翻书，猫娘就会噗叽一下变成 Q 弹紫猫史莱姆。',
  },
};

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
      mood: 'classic',
      streakDays: 0,
      idleDays: 0,
      lastReadDateKey: '',
      hasLogs: false,
    };
  }

  const todayKey = formatLocalDateKey(now);
  const todayMs = parseDateKeyUtcMs(todayKey)!;
  const hour = now.getHours();
  const dayIndex = Math.floor(todayMs / 86_400_000);
  const len = MASCOT_DAILY_ROTATION_ORDER.length;
  const dailyPositive = MASCOT_DAILY_ROTATION_ORDER[((dayIndex % len) + len) % len];

  const sortedKeys = Array.from(readDays).sort();
  let lastReadDateKey = '';
  for (let i = sortedKeys.length - 1; i >= 0; i -= 1) {
    if (sortedKeys[i] <= todayKey) {
      lastReadDateKey = sortedKeys[i];
      break;
    }
  }

  if (!lastReadDateKey) {
    return {
      mood: 'classic',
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

  let mood: MascotMood = dailyPositive;
  if (idleDays >= 7) {
    mood = 'slime';
  } else if (idleDays >= 4) {
    mood = 'melted';
  } else if (idleDays >= 2) {
    mood = 'rain';
  } else if (idleDays === 1 && hour >= 18) {
    mood = 'sideeye';
  } else if (idleDays === 0 && streakDays > 0 && streakDays % 30 === 0) {
    mood = 'cyber';
  } else if (idleDays === 0 && streakDays > 0 && streakDays % 14 === 0) {
    mood = 'crown';
  } else if (idleDays === 0 && streakDays === 7) {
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
    if (!raw) return { mode: 'clean', manualMood: 'classic' };
    const parsed = JSON.parse(raw) as Partial<MascotPreference>;
    const mode: MascotMode =
      parsed.mode === 'manual' ? 'manual' : parsed.mode === 'auto' ? 'auto' : 'clean';
    return {
      mode,
      manualMood: normalizeMood(parsed.manualMood),
    };
  } catch {
    return { mode: 'clean', manualMood: 'classic' };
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
  activeMood: MascotMood | 'default';
  changed: boolean;
  evaluation: MascotMoodEvaluation;
  isNative: boolean;
}> {
  const prev = getMascotPreference();
  const nextMode: MascotMode =
    options.mode === 'manual' ? 'manual' : options.mode === 'auto' ? 'auto' : 'clean';
  const nextManual: MascotMood =
    options.manualMood !== undefined ? normalizeMood(options.manualMood) : prev.manualMood;

  saveMascotPreference({ mode: nextMode, manualMood: nextManual });

  const evaluation = computeMascotMoodFromLogs(options.logs);
  const targetMood: MascotMood | 'default' =
    nextMode === 'clean' ? 'default' : nextMode === 'manual' ? nextManual : evaluation.mood;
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
        const mode: MascotMode =
          nativeState.mode === 'manual'
            ? 'manual'
            : nativeState.mode === 'auto'
            ? 'auto'
            : 'clean';
        pref = {
          mode,
          manualMood: normalizeMood(nativeState.manualMood),
        };
        saveMascotPreference(pref);
      }
    }

    if (pref.mode === 'clean') {
      return;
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
