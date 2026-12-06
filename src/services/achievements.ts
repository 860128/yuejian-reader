import type {
  AchievementCategory,
  AchievementEventFlags,
  AchievementRarity,
  AchievementState,
  AnnotationItem,
  BookRecord,
  ReadingDailyLog,
  ShelfGroup,
} from '../types/models';
import {
  DEFAULT_ACHIEVEMENT_FLAGS,
  formatDateKey,
  getAchievementState,
  getAllAnnotations,
  getAllBooks,
  getAllReadingLogs,
  getAllShelves,
  saveAchievementState,
} from './db';

export interface AchievementCategoryMeta {
  id: AchievementCategory;
  label: string;
  icon: string;
}

export const ACHIEVEMENT_CATEGORIES: AchievementCategoryMeta[] = [
  { id: 'collection', label: '藏书囤书', icon: '📚' },
  { id: 'grind', label: '时长肝度', icon: '⏱️' },
  { id: 'milestone', label: '完本阅历', icon: '🏆' },
  { id: 'manga_notes', label: '漫画笔记', icon: '🎨' },
  { id: 'feats', label: '光辉整活', icon: '✨' },
];

export const RARITY_META: Record<
  AchievementRarity,
  { label: string; color: string; bg: string; border: string; order: number }
> = {
  uncommon: {
    label: '优秀',
    color: '#10b981',
    bg: 'rgba(16, 185, 129, 0.12)',
    border: 'rgba(16, 185, 129, 0.36)',
    order: 1,
  },
  rare: {
    label: '精良',
    color: '#3b82f6',
    bg: 'rgba(59, 130, 246, 0.12)',
    border: 'rgba(59, 130, 246, 0.38)',
    order: 2,
  },
  epic: {
    label: '史诗',
    color: '#a855f7',
    bg: 'rgba(168, 85, 247, 0.13)',
    border: 'rgba(168, 85, 247, 0.42)',
    order: 3,
  },
  legendary: {
    label: '传说',
    color: '#f59e0b',
    bg: 'rgba(245, 158, 11, 0.14)',
    border: 'rgba(245, 158, 11, 0.46)',
    order: 4,
  },
  feat: {
    label: '光辉事迹',
    color: '#eab308',
    bg: 'rgba(234, 179, 8, 0.14)',
    border: 'rgba(234, 179, 8, 0.5)',
    order: 5,
  },
};

export interface ReaderRankInfo {
  level: number;
  title: string;
  reputation: string;
  minPoints: number;
  nextRank: { level: number; title: string; minPoints: number } | null;
}

export const READER_RANKS: Array<{ level: number; title: string; reputation: string; minPoints: number }> = [
  { level: 1, title: '书海学徒', reputation: '初窥门径', minPoints: 0 },
  { level: 2, title: '执卷书生', reputation: '渐入佳境', minPoints: 60 },
  { level: 3, title: '藏经阁主', reputation: '博闻强识', minPoints: 160 },
  { level: 4, title: '书山宗师', reputation: '炉火纯青', minPoints: 300 },
  { level: 5, title: '鸿儒大成', reputation: '登峰造极', minPoints: 480 },
];

export interface AchievementEvalMetrics {
  bookCount: number;
  unreadBookCount: number;
  distinctFormats: number;
  customShelfCount: number;
  totalSeconds: number;
  longestStreakDays: number;
  maxSingleDaySeconds: number;
  distinctReadMonths: number;
  finishedCount: number;
  finishedTextWordSum: number;
  inProgressCount: number;
  mangaCount: number;
  finishedMangaCount: number;
  totalAnnotationsCount: number;
  totalThoughtsCount: number;
  mangaPageCommentsCount: number;
  flags: AchievementEventFlags;
}

export interface AchievementDef {
  id: string;
  category: AchievementCategory;
  rarity: AchievementRarity;
  points: number;
  icon: string;
  title: string;
  desc: string;
  rewardTitle?: string;
  secretHint?: string;
  target: number;
  unit: string;
  measure: (m: AchievementEvalMetrics) => { current: number; unlocked: boolean };
}

export interface EvaluatedAchievement {
  id: string;
  category: AchievementCategory;
  rarity: AchievementRarity;
  points: number;
  icon: string;
  title: string;
  desc: string;
  rewardTitle?: string;
  secretHint?: string;
  current: number;
  target: number;
  unit: string;
  unlocked: boolean;
  unlockedAt?: number;
}

export interface AchievementCategoryStats {
  category: AchievementCategory;
  label: string;
  icon: string;
  unlocked: number;
  total: number;
  points: number;
  maxPoints: number;
}

export interface AchievementSummary {
  items: EvaluatedAchievement[];
  unlockedCount: number;
  totalCount: number;
  earnedPoints: number;
  totalPoints: number;
  rank: ReaderRankInfo;
  unlockedTitles: Array<{ title: string; achievementId: string; icon: string; rarity: AchievementRarity }>;
  byCategory: Record<AchievementCategory, AchievementCategoryStats>;
  metrics: AchievementEvalMetrics;
}

export interface AchievementEvalContext {
  books: BookRecord[];
  annotations: AnnotationItem[];
  logs: ReadingDailyLog[];
  shelves: ShelfGroup[];
  state?: AchievementState;
}

export type AchievementActionType =
  | 'bookOpened'
  | 'darkModeUsed'
  | 'spreadUsed'
  | 'zoomUsed'
  | 'searchUsed'
  | 'lanOrWifiUsed'
  | 'softRemoved';

const BUILTIN_SHELF_IDS = new Set(['reading', 'want', 'finished', 'archived']);
const TOAST_STYLE_ID = 'yj-achievement-toast-styles';

function ensureToastStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(TOAST_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = TOAST_STYLE_ID;
  style.textContent = `
    .yj-ach-toast {
      position: fixed;
      top: calc(16px + env(safe-area-inset-top));
      left: 50%;
      transform: translateX(-50%) translateY(-16px);
      z-index: 2200;
      display: flex;
      align-items: center;
      gap: 10px;
      max-width: min(92vw, 390px);
      padding: 10px 14px;
      border-radius: 14px;
      background: linear-gradient(135deg, rgba(24, 24, 27, 0.96), rgba(39, 39, 42, 0.96));
      color: #fafafa;
      border: 1.5px solid rgba(245, 158, 11, 0.72);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36), inset 0 0 12px rgba(245, 158, 11, 0.14);
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.28s ease, transform 0.28s ease;
    }
    .yj-ach-toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
    .yj-ach-toast-icon {
      width: 34px;
      height: 34px;
      border-radius: 10px;
      background: rgba(245, 158, 11, 0.18);
      border: 1px solid rgba(245, 158, 11, 0.45);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 19px;
      flex-shrink: 0;
    }
    .yj-ach-toast-body {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .yj-ach-toast-kicker {
      font-size: 11px;
      font-weight: 700;
      color: #fbbf24;
      letter-spacing: 0.03em;
    }
    .yj-ach-toast-title {
      font-size: 13px;
      font-weight: 700;
      color: #ffffff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `;
  document.head.appendChild(style);
}

function parseDateKeyUtcDay(dateKey: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** Compute the longest consecutive reading streak (in days) from daily reading logs. */
export function computeLongestReadingStreak(logs: ReadingDailyLog[]): number {
  const dayNums = new Set<number>();
  for (const log of logs) {
    if (!log || (log.seconds || 0) <= 0 || !log.dateKey) continue;
    const dayNum = parseDateKeyUtcDay(log.dateKey);
    if (dayNum !== null) dayNums.add(dayNum);
  }
  if (dayNums.size === 0) return 0;
  const sorted = Array.from(dayNums).sort((a, b) => a - b);
  let longest = 1;
  let current = 1;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === sorted[i - 1] + 1) {
      current += 1;
      if (current > longest) longest = current;
    } else {
      current = 1;
    }
  }
  return longest;
}

/** Compute the highest reading seconds recorded on any single calendar day. */
export function computeMaxSingleDaySeconds(logs: ReadingDailyLog[]): number {
  const byDay = new Map<string, number>();
  for (const log of logs) {
    if (!log || !log.dateKey || (log.seconds || 0) <= 0) continue;
    byDay.set(log.dateKey, (byDay.get(log.dateKey) ?? 0) + (log.seconds || 0));
  }
  let max = 0;
  for (const sec of byDay.values()) {
    if (sec > max) max = sec;
  }
  return max;
}

export const ACHIEVEMENT_CATALOG: AchievementDef[] = [
  // ======================== 1. 藏书囤书 (collection) ========================
  {
    id: 'first_book',
    category: 'collection',
    rarity: 'uncommon',
    points: 10,
    icon: '🌱',
    title: '初入书海',
    desc: '藏书达到 1 本。万丈高楼平地起，电子书架已开张！',
    target: 1,
    unit: '本',
    measure: (m) => ({ current: m.bookCount, unlocked: m.bookCount >= 1 }),
  },
  {
    id: 'ten_books',
    category: 'collection',
    rarity: 'uncommon',
    points: 10,
    icon: '📖',
    title: '小小书童',
    desc: '藏书达到 10 本，终于不用只盯着系统自带示例看了。',
    target: 10,
    unit: '本',
    measure: (m) => ({ current: m.bookCount, unlocked: m.bookCount >= 10 }),
  },
  {
    id: 'thirty_books',
    category: 'collection',
    rarity: 'rare',
    points: 15,
    icon: '🪑',
    title: '私人书房',
    desc: '藏书达到 30 本。一间体面的赛博书房初具雏形。',
    target: 30,
    unit: '本',
    measure: (m) => ({ current: m.bookCount, unlocked: m.bookCount >= 30 }),
  },
  {
    id: 'hundred_books',
    category: 'collection',
    rarity: 'epic',
    points: 25,
    icon: '📚',
    title: '破百藏书',
    desc: '藏书达到 100 本——俗称“买书如山倒，看书如抽丝”的起点。',
    target: 100,
    unit: '本',
    measure: (m) => ({ current: m.bookCount, unlocked: m.bookCount >= 100 }),
  },
  {
    id: 'hoarder_20',
    category: 'collection',
    rarity: 'rare',
    points: 15,
    icon: '🐹',
    title: '电子仓鼠',
    desc: '囤积 ≥ 20 本进度为 0% 的书：“下完存进书架就算看过了，不许揭穿”。',
    rewardTitle: '电子仓鼠王',
    target: 20,
    unit: '本',
    measure: (m) => ({ current: m.unreadBookCount, unlocked: m.unreadBookCount >= 20 }),
  },
  {
    id: 'five_hundred',
    category: 'collection',
    rarity: 'legendary',
    points: 40,
    icon: '🏛️',
    title: '私人藏经阁',
    desc: '藏书突破 500 本。你的本地书库已经堪比一座私人藏经阁！',
    rewardTitle: '藏经阁主',
    target: 500,
    unit: '本',
    measure: (m) => ({ current: m.bookCount, unlocked: m.bookCount >= 500 }),
  },
  {
    id: 'format_master',
    category: 'collection',
    rarity: 'rare',
    points: 15,
    icon: '🧩',
    title: '全格式制霸',
    desc: '书架同时收集 ≥ 3 种不同格式（EPUB / PDF / TXT / CBZ 等）。',
    target: 3,
    unit: '种',
    measure: (m) => ({ current: m.distinctFormats, unlocked: m.distinctFormats >= 3 }),
  },
  {
    id: 'ocd_organizer',
    category: 'collection',
    rarity: 'uncommon',
    points: 10,
    icon: '🗂️',
    title: '强迫症收纳师',
    desc: '自建 ≥ 2 个自定义分组书单，连看书都要排得整整齐齐。',
    target: 2,
    unit: '个',
    measure: (m) => ({ current: m.customShelfCount, unlocked: m.customShelfCount >= 2 }),
  },

  // ======================== 2. 时长肝度 (grind) ========================
  {
    id: 'warmup_30m',
    category: 'grind',
    rarity: 'uncommon',
    points: 10,
    icon: '☕',
    title: '热身一下',
    desc: '累计专注阅读 ≥ 30 分钟，刚刚进入心流状态。',
    target: 30,
    unit: '分钟',
    measure: (m) => {
      const mins = Math.floor(m.totalSeconds / 60);
      return { current: mins, unlocked: m.totalSeconds >= 1800 };
    },
  },
  {
    id: 'focus_10h',
    category: 'grind',
    rarity: 'rare',
    points: 15,
    icon: '⏱️',
    title: '专注十小时',
    desc: '累计阅读时长达到 10 小时，少刷了整整十小时短视频！',
    target: 10,
    unit: '小时',
    measure: (m) => {
      const hours = Math.floor(m.totalSeconds / 3600);
      return { current: hours, unlocked: m.totalSeconds >= 36_000 };
    },
  },
  {
    id: 'practice_50h',
    category: 'grind',
    rarity: 'epic',
    points: 25,
    icon: '🔥',
    title: '五十小时修行',
    desc: '累计阅读时长达到 50 小时，相当于完整追完一部长篇神作。',
    target: 50,
    unit: '小时',
    measure: (m) => {
      const hours = Math.floor(m.totalSeconds / 3600);
      return { current: hours, unlocked: m.totalSeconds >= 180_000 };
    },
  },
  {
    id: 'worm_100h',
    category: 'grind',
    rarity: 'legendary',
    points: 40,
    icon: '🦉',
    title: '百小时书虫',
    desc: '累计阅读时长达到 100 小时。真·肝帝不解释，护眼模式请常开。',
    rewardTitle: '百小时书虫',
    target: 100,
    unit: '小时',
    measure: (m) => {
      const hours = Math.floor(m.totalSeconds / 3600);
      return { current: hours, unlocked: m.totalSeconds >= 360_000 };
    },
  },
  {
    id: 'streak_3',
    category: 'grind',
    rarity: 'uncommon',
    points: 10,
    icon: '📆',
    title: '三天打鱼？不，先看三天',
    desc: '连续 3 天保持阅读记录，三分钟热度已经挺过第一关！',
    target: 3,
    unit: '天',
    measure: (m) => ({ current: m.longestStreakDays, unlocked: m.longestStreakDays >= 3 }),
  },
  {
    id: 'streak_7',
    category: 'grind',
    rarity: 'rare',
    points: 20,
    icon: '🗓️',
    title: '一周全勤奖',
    desc: '连续 7 天每日打卡阅读，打工都没有这么全勤过。',
    target: 7,
    unit: '天',
    measure: (m) => ({ current: m.longestStreakDays, unlocked: m.longestStreakDays >= 7 }),
  },
  {
    id: 'streak_30',
    category: 'grind',
    rarity: 'legendary',
    points: 40,
    icon: '⚡',
    title: '三十天不断电',
    desc: '连续 30 天每天都在看书，建议直接入选“离线书房劳模”。',
    rewardTitle: '永动机读者',
    target: 30,
    unit: '天',
    measure: (m) => ({ current: m.longestStreakDays, unlocked: m.longestStreakDays >= 30 }),
  },
  {
    id: 'day_2h',
    category: 'grind',
    rarity: 'rare',
    points: 15,
    icon: '🔋',
    title: '单日狂肝两小时',
    desc: '单日阅读时长 ≥ 2 小时：“这章看完就睡……怎么天亮了”。',
    target: 120,
    unit: '分钟',
    measure: (m) => {
      const mins = Math.floor(m.maxSingleDaySeconds / 60);
      return { current: mins, unlocked: m.maxSingleDaySeconds >= 7200 };
    },
  },
  {
    id: 'day_4h',
    category: 'grind',
    rarity: 'epic',
    points: 25,
    icon: '🚀',
    title: '精神时光屋',
    desc: '单日阅读 ≥ 4 小时。现实才过去半天，书里已经沧海桑田。',
    target: 240,
    unit: '分钟',
    measure: (m) => {
      const mins = Math.floor(m.maxSingleDaySeconds / 60);
      return { current: mins, unlocked: m.maxSingleDaySeconds >= 14_400 };
    },
  },

  // ======================== 3. 完本阅历 (milestone) ========================
  {
    id: 'first_blood',
    category: 'milestone',
    rarity: 'uncommon',
    points: 10,
    icon: '🗡️',
    title: '首卷通关',
    desc: '完整读完第 1 本书！终于不再是只看前三章的鸽子精。',
    rewardTitle: '破冰读者',
    target: 1,
    unit: '本',
    measure: (m) => ({ current: m.finishedCount, unlocked: m.finishedCount >= 1 }),
  },
  {
    id: 'five_finished',
    category: 'milestone',
    rarity: 'rare',
    points: 15,
    icon: '🎖️',
    title: '五连斩',
    desc: '累计读完 5 本书，终于脱离“永远只看前三章”俱乐部。',
    target: 5,
    unit: '本',
    measure: (m) => ({ current: m.finishedCount, unlocked: m.finishedCount >= 5 }),
  },
  {
    id: 'ten_finished',
    category: 'milestone',
    rarity: 'epic',
    points: 25,
    icon: '🏆',
    title: '十卷读完',
    desc: '累计读完 10 本书！读书破万卷的第一阶段目标达成。',
    rewardTitle: '破万卷',
    target: 10,
    unit: '本',
    measure: (m) => ({ current: m.finishedCount, unlocked: m.finishedCount >= 10 }),
  },
  {
    id: 'twentyfive_finished',
    category: 'milestone',
    rarity: 'legendary',
    points: 40,
    icon: '👑',
    title: '阅读收割机',
    desc: '累计读完 25 本书，每多读完一本，书单里的待看就少一点……吧？',
    rewardTitle: '书海收割机',
    target: 25,
    unit: '本',
    measure: (m) => ({ current: m.finishedCount, unlocked: m.finishedCount >= 25 }),
  },
  {
    id: 'million_words',
    category: 'milestone',
    rarity: 'epic',
    points: 30,
    icon: '📜',
    title: '百万字大部头',
    desc: '已读完书籍的累计字数突破 100 万字，眼睛和大脑同时点了赞。',
    target: 100,
    unit: '万字',
    measure: (m) => {
      const wan = Math.floor(m.finishedTextWordSum / 10_000);
      return { current: wan, unlocked: m.finishedTextWordSum >= 1_000_000 };
    },
  },
  {
    id: 'multitasker',
    category: 'milestone',
    rarity: 'rare',
    points: 15,
    icon: '🐙',
    title: '多线并进',
    desc: '同时有 ≥ 5 本书处于“在读”状态——今天翻这本，明天换那本，绝不单调！',
    target: 5,
    unit: '本',
    measure: (m) => ({ current: m.inProgressCount, unlocked: m.inProgressCount >= 5 }),
  },
  {
    id: 'deep_water',
    category: 'milestone',
    rarity: 'rare',
    points: 15,
    icon: '🌊',
    title: '大浪淘沙',
    desc: '书库总藏书 ≥ 15 本且已读完 ≥ 3 本，不是光囤不看的“假仓鼠”。',
    target: 3,
    unit: '本',
    measure: (m) => ({
      current: m.bookCount >= 15 ? m.finishedCount : 0,
      unlocked: m.bookCount >= 15 && m.finishedCount >= 3,
    }),
  },

  // ======================== 4. 漫画笔记 (manga_notes) ========================
  {
    id: 'manga_pro',
    category: 'manga_notes',
    rarity: 'uncommon',
    points: 10,
    icon: '🎨',
    title: '二次元入场券',
    desc: '书架拥有 ≥ 1 本漫画绘本，黑白漫也是正经阅读！',
    target: 1,
    unit: '本',
    measure: (m) => ({ current: m.mangaCount, unlocked: m.mangaCount >= 1 }),
  },
  {
    id: 'manga_warlord',
    category: 'manga_notes',
    rarity: 'rare',
    points: 20,
    icon: '⚔️',
    title: '漫画战神',
    desc: '收集 ≥ 10 卷漫画（比如一整套《漂流教室》），分镜比台词还熟。',
    rewardTitle: '漫画战神',
    target: 10,
    unit: '卷',
    measure: (m) => ({ current: m.mangaCount, unlocked: m.mangaCount >= 10 }),
  },
  {
    id: 'manga_finale',
    category: 'manga_notes',
    rarity: 'rare',
    points: 15,
    icon: '🎇',
    title: '完结撒花！',
    desc: '完整读完 ≥ 1 卷漫画，看到最后一句“完”的感觉最爽。',
    target: 1,
    unit: '卷',
    measure: (m) => ({ current: m.finishedMangaCount, unlocked: m.finishedMangaCount >= 1 }),
  },
  {
    id: 'spread_connoisseur',
    category: 'manga_notes',
    rarity: 'rare',
    points: 15,
    icon: '🖼️',
    title: '大跨页鉴赏家',
    desc: '在漫画中开启“📖 拼跨页”拼接欣赏双页跨页名场面 ≥ 1 次。',
    rewardTitle: '跨页拼接师',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.spreadUsedCount,
      unlocked: m.flags.spreadUsedCount >= 1,
    }),
  },
  {
    id: 'microscope_reader',
    category: 'manga_notes',
    rarity: 'uncommon',
    points: 10,
    icon: '🔍',
    title: '显微镜看漫',
    desc: '调节漫画缩放比例 ≥ 1 次，细节和小字一个都别想逃。',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.zoomUsedCount,
      unlocked: m.flags.zoomUsedCount >= 1,
    }),
  },
  {
    id: 'first_note',
    category: 'manga_notes',
    rarity: 'uncommon',
    points: 10,
    icon: '🖍️',
    title: '雁过留痕',
    desc: '记下第 1 条划线或笔记想法，书房自用也能写出金句共鸣。',
    target: 1,
    unit: '条',
    measure: (m) => ({
      current: m.totalAnnotationsCount,
      unlocked: m.totalAnnotationsCount >= 1,
    }),
  },
  {
    id: 'note_master',
    category: 'manga_notes',
    rarity: 'rare',
    points: 15,
    icon: '✍️',
    title: '笔记达人',
    desc: '累计划线 + 批注数量达到 10 条。',
    target: 10,
    unit: '条',
    measure: (m) => ({
      current: m.totalAnnotationsCount + m.totalThoughtsCount,
      unlocked: m.totalAnnotationsCount + m.totalThoughtsCount >= 10,
    }),
  },
  {
    id: 'quote_collector',
    category: 'manga_notes',
    rarity: 'epic',
    points: 25,
    icon: '💎',
    title: '毒舌金句家',
    desc: '累计写下 ≥ 30 条想法/评语，离自己出一本语录不远了。',
    rewardTitle: '毒舌书评人',
    target: 30,
    unit: '条',
    measure: (m) => ({
      current: m.totalThoughtsCount,
      unlocked: m.totalThoughtsCount >= 30,
    }),
  },
  {
    id: 'manga_commentator',
    category: 'manga_notes',
    rarity: 'rare',
    points: 15,
    icon: '💬',
    title: '本页吐槽王',
    desc: '在漫画或 PDF 中发表 ≥ 3 条“本页说”页面吐槽，独自弹幕护体！',
    target: 3,
    unit: '条',
    measure: (m) => ({
      current: m.mangaPageCommentsCount,
      unlocked: m.mangaPageCommentsCount >= 3,
    }),
  },

  // ======================== 5. 光辉整活 (feats) ========================
  {
    id: 'weekend_hermit',
    category: 'feats',
    rarity: 'feat',
    points: 10,
    icon: '🛋️',
    title: '周末宅家读',
    desc: '周六或周日打开书架看书。“外面太阳再好，也不如窝在床上翻两章。”',
    secretHint: '提示：周末放假时打开任意一本书阅读即可点亮。',
    rewardTitle: '宅家书虫',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.weekendReadDays,
      unlocked: m.flags.weekendReadDays >= 1,
    }),
  },
  {
    id: 'cross_season_reader',
    category: 'feats',
    rarity: 'feat',
    points: 15,
    icon: '🍂',
    title: '四季书友',
    desc: '在 ≥ 3 个不同的月份都留下了阅读足迹，看书早已成为日常习惯。',
    secretHint: '提示：跨越 3 个不同月份保持阅读记录。',
    rewardTitle: '四季书友',
    target: 3,
    unit: '个月',
    measure: (m) => ({
      current: m.distinctReadMonths,
      unlocked: m.distinctReadMonths >= 3,
    }),
  },
  {
    id: 'midnight_cultivator',
    category: 'feats',
    rarity: 'feat',
    points: 15,
    icon: '🌙',
    title: '午夜修仙党',
    desc: '凌晨 00:00 – 04:59 还在翻书。道友，剧情再精彩也记得渡完这页劫就睡啊！',
    secretHint: '提示：在凌晨两点半还醒着点开一本书试试。',
    rewardTitle: '午夜修仙党',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.midnightReadDays,
      unlocked: m.flags.midnightReadDays >= 1,
    }),
  },
  {
    id: 'early_bird',
    category: 'feats',
    rarity: 'feat',
    points: 15,
    icon: '🌅',
    title: '早起卷王',
    desc: '清晨 05:00 – 07:30 已经翻开书页，属于全屋最卷的早八选手。',
    secretHint: '提示：清晨太阳刚出来（5:00 - 7:30）时打开阅读器。',
    rewardTitle: '晨光卷王',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.earlyBirdReadDays,
      unlocked: m.flags.earlyBirdReadDays >= 1,
    }),
  },
  {
    id: 'dark_eyes',
    category: 'feats',
    rarity: 'feat',
    points: 10,
    icon: '🕶️',
    title: '黑夜给了我黑色的眼睛',
    desc: '在夜间主题或全黑沉浸漫画底色下进行过阅读，和深夜背景融为一体。',
    secretHint: '提示：打开夜间模式或漫画黑底沉浸模式看书。',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.darkModeReadCount,
      unlocked: m.flags.darkModeReadCount >= 1,
    }),
  },
  {
    id: 'cyber_study',
    category: 'feats',
    rarity: 'feat',
    points: 15,
    icon: '📡',
    title: '双端互通·赛博书房',
    desc: '激活局域网 WiFi 传书或在电脑浏览器直连手机端看漫，彻底摆脱数据线！',
    secretHint: '提示：用过一次局域网 WiFi 传书或电脑端同步服务即可点亮。',
    rewardTitle: '赛博书房主',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.lanOrWifiUsedCount,
      unlocked: m.flags.lanOrWifiUsedCount >= 1,
    }),
  },
  {
    id: 'declutter_master',
    category: 'feats',
    rarity: 'feat',
    points: 10,
    icon: '🧹',
    title: '断舍离大师',
    desc: '移出/清理过至少 1 本书但保留了阅读灵魂（笔记与记录）。“读过的都留下了”。',
    secretHint: '提示：整理一次书架，删掉或移出一本看腻的书。',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.softRemovedCount,
      unlocked: m.flags.softRemovedCount >= 1,
    }),
  },
  {
    id: 'channel_hopper',
    category: 'feats',
    rarity: 'feat',
    points: 15,
    icon: '🤹',
    title: '今日串台王',
    desc: '同一天内翻阅 ≥ 3 本不同的书，脑内同时追更三条剧情线！',
    secretHint: '提示：今天多点开几本不同的书翻翻？',
    rewardTitle: '跨书串台王',
    target: 3,
    unit: '本',
    measure: (m) => ({
      current: m.flags.dailyUniqueBooksMax,
      unlocked: m.flags.dailyUniqueBooksMax >= 3,
    }),
  },
  {
    id: 'lore_researcher',
    category: 'feats',
    rarity: 'feat',
    points: 10,
    icon: '🔎',
    title: '考据党上线',
    desc: '使用过书架全局搜索或书内关键词搜索——“那句台词明明在前几卷出现过！”',
    secretHint: '提示：点一下放大镜搜索任意关键词吧。',
    rewardTitle: '耐心考据党',
    target: 1,
    unit: '次',
    measure: (m) => ({
      current: m.flags.searchUsedCount,
      unlocked: m.flags.searchUsedCount >= 1,
    }),
  },
];

export function computeReaderRank(earnedPoints: number): ReaderRankInfo {
  let current = READER_RANKS[0];
  let nextIdx = 1;
  for (let i = 0; i < READER_RANKS.length; i++) {
    if (earnedPoints >= READER_RANKS[i].minPoints) {
      current = READER_RANKS[i];
      nextIdx = i + 1;
    }
  }
  const next = nextIdx < READER_RANKS.length ? READER_RANKS[nextIdx] : null;
  return {
    level: current.level,
    title: current.title,
    reputation: current.reputation,
    minPoints: current.minPoints,
    nextRank: next
      ? { level: next.level, title: next.title, minPoints: next.minPoints }
      : null,
  };
}

/** Pure evaluation of all achievements, points, rank, and titles for given library data & flags. */
export function evaluateAchievements(ctx: AchievementEvalContext): AchievementSummary {
  const { books, annotations, logs, shelves, state } = ctx;
  const flags: AchievementEventFlags = state?.flags
    ? { ...DEFAULT_ACHIEVEMENT_FLAGS, ...state.flags }
    : { ...DEFAULT_ACHIEVEMENT_FLAGS };
  const unlockedAtMap = state?.unlockedAt ?? {};

  const isManga = (b: BookRecord): boolean => Boolean(b.isMangaMode || b.format === 'cbz');
  const isFinished = (b: BookRecord): boolean => Boolean(b.isFinished || (b.progress || 0) >= 0.98);

  const formats = new Set<string>();
  let unreadBookCount = 0;
  let finishedCount = 0;
  let finishedTextWordSum = 0;
  let inProgressCount = 0;
  let mangaCount = 0;
  let finishedMangaCount = 0;
  let booksTotalSeconds = 0;

  for (const b of books) {
    if (b.format) formats.add(b.format.toLowerCase());
    booksTotalSeconds += b.readingSeconds || 0;
    const finished = isFinished(b);
    const manga = isManga(b);
    if (manga) mangaCount += 1;
    if (finished) {
      finishedCount += 1;
      if (manga) finishedMangaCount += 1;
      else finishedTextWordSum += b.wordCount || 0;
    } else if (!b.isRemoved && (b.progress || 0) > 0) {
      inProgressCount += 1;
    }
    if (!finished && (b.progress || 0) <= 0.005) {
      unreadBookCount += 1;
    }
  }

  const logsTotalSeconds = logs.reduce((s, l) => s + (l.seconds || 0), 0);
  const totalSeconds = Math.max(logsTotalSeconds, booksTotalSeconds);
  const customShelfCount = shelves.filter((s) => !BUILTIN_SHELF_IDS.has(s.id)).length;
  const monthSet = new Set<string>();
  for (const log of logs) {
    if ((log.seconds || 0) > 0 && log.yearMonth) {
      monthSet.add(log.yearMonth);
    }
  }

  let totalThoughtsCount = 0;
  let mangaPageCommentsCount = 0;
  for (const ann of annotations) {
    const tCount = ann.thoughts?.length || 0;
    totalThoughtsCount += tCount;
    if (ann.isPageComment) {
      mangaPageCommentsCount += Math.max(1, tCount);
    }
  }

  const metrics: AchievementEvalMetrics = {
    bookCount: books.length,
    unreadBookCount,
    distinctFormats: formats.size,
    customShelfCount,
    totalSeconds,
    longestStreakDays: computeLongestReadingStreak(logs),
    maxSingleDaySeconds: computeMaxSingleDaySeconds(logs),
    distinctReadMonths: monthSet.size,
    finishedCount,
    finishedTextWordSum,
    inProgressCount,
    mangaCount,
    finishedMangaCount,
    totalAnnotationsCount: annotations.length,
    totalThoughtsCount,
    mangaPageCommentsCount,
    flags,
  };

  const byCategory = {} as Record<AchievementCategory, AchievementCategoryStats>;
  for (const cat of ACHIEVEMENT_CATEGORIES) {
    byCategory[cat.id] = {
      category: cat.id,
      label: cat.label,
      icon: cat.icon,
      unlocked: 0,
      total: 0,
      points: 0,
      maxPoints: 0,
    };
  }

  const items: EvaluatedAchievement[] = [];
  const unlockedTitles: AchievementSummary['unlockedTitles'] = [];
  let unlockedCount = 0;
  let earnedPoints = 0;
  let totalPoints = 0;

  for (const def of ACHIEVEMENT_CATALOG) {
    const m = def.measure(metrics);
    const previouslyUnlockedAt = unlockedAtMap[def.id];
    const unlocked = m.unlocked || Boolean(previouslyUnlockedAt);
    const current = unlocked ? Math.max(def.target, Math.floor(m.current)) : Math.max(0, Math.floor(m.current));

    totalPoints += def.points;
    const catStats = byCategory[def.category];
    catStats.total += 1;
    catStats.maxPoints += def.points;

    if (unlocked) {
      unlockedCount += 1;
      earnedPoints += def.points;
      catStats.unlocked += 1;
      catStats.points += def.points;
      if (def.rewardTitle) {
        unlockedTitles.push({
          title: def.rewardTitle,
          achievementId: def.id,
          icon: def.icon,
          rarity: def.rarity,
        });
      }
    }

    items.push({
      id: def.id,
      category: def.category,
      rarity: def.rarity,
      points: def.points,
      icon: def.icon,
      title: def.title,
      desc: def.desc,
      rewardTitle: def.rewardTitle,
      secretHint: def.secretHint,
      current,
      target: def.target,
      unit: def.unit,
      unlocked,
      unlockedAt: previouslyUnlockedAt,
    });
  }

  return {
    items,
    unlockedCount,
    totalCount: ACHIEVEMENT_CATALOG.length,
    earnedPoints,
    totalPoints,
    rank: computeReaderRank(earnedPoints),
    unlockedTitles,
    byCategory,
    metrics,
  };
}

export async function loadAchievementSummary(): Promise<AchievementSummary> {
  const [books, annotations, logs, shelves, state] = await Promise.all([
    getAllBooks({ includeRemoved: true }),
    getAllAnnotations(),
    getAllReadingLogs(),
    getAllShelves(),
    getAchievementState(),
  ]);
  return evaluateAchievements({ books, annotations, logs, shelves, state });
}

let activeToastTimer: ReturnType<typeof setTimeout> | null = null;

/** Non-blocking WoW-inspired top banner toast when one or more new achievements unlock. */
export function showAchievementToast(unlocked: EvaluatedAchievement[]): void {
  if (typeof document === 'undefined' || unlocked.length === 0) return;
  ensureToastStyles();
  document.querySelectorAll('.yj-ach-toast').forEach((el) => el.remove());
  if (activeToastTimer) {
    clearTimeout(activeToastTimer);
    activeToastTimer = null;
  }

  const primary = unlocked[0];
  const totalPts = unlocked.reduce((s, item) => s + item.points, 0);
  const toast = document.createElement('div');
  toast.className = 'yj-ach-toast';

  const kicker = document.createElement('div');
  kicker.className = 'yj-ach-toast-kicker';
  kicker.textContent =
    unlocked.length > 1
      ? `🏆 连续解锁 ${unlocked.length} 项成就 (+${totalPts} 点)`
      : `🏆 成就达成 · +${primary.points} 成就点`;

  const titleEl = document.createElement('div');
  titleEl.className = 'yj-ach-toast-title';
  titleEl.textContent =
    unlocked.length > 1
      ? `${primary.title} 等`
      : primary.rewardTitle
        ? `${primary.title}（获称号：${primary.rewardTitle}）`
        : primary.title;

  const iconEl = document.createElement('div');
  iconEl.className = 'yj-ach-toast-icon';
  iconEl.textContent = primary.icon;

  const body = document.createElement('div');
  body.className = 'yj-ach-toast-body';
  body.appendChild(kicker);
  body.appendChild(titleEl);

  toast.appendChild(iconEl);
  toast.appendChild(body);
  document.body.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add('show');
  });

  activeToastTimer = setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 320);
    activeToastTimer = null;
  }, 3200);
}

let syncChain: Promise<EvaluatedAchievement[]> = Promise.resolve([]);

/** Evaluate current progress against saved state, persist newly unlocked IDs, and toast if non-silent. */
export function syncAndCheckAchievements(opts?: { silent?: boolean }): Promise<EvaluatedAchievement[]> {
  const run = async (): Promise<EvaluatedAchievement[]> => {
    const [books, annotations, logs, shelves, state] = await Promise.all([
      getAllBooks({ includeRemoved: true }),
      getAllAnnotations(),
      getAllReadingLogs(),
      getAllShelves(),
      getAchievementState(),
    ]);
    const summary = evaluateAchievements({ books, annotations, logs, shelves, state });
    const now = Date.now();
    const newlyUnlocked: EvaluatedAchievement[] = [];
    let dirty = !state.initialized;

    for (const item of summary.items) {
      if (item.unlocked && !state.unlockedAt[item.id]) {
        state.unlockedAt[item.id] = now;
        item.unlockedAt = now;
        newlyUnlocked.push(item);
        dirty = true;
      }
    }

    const wasInitialized = state.initialized;
    if (!wasInitialized) {
      state.initialized = true;
      dirty = true;
    }

    if (dirty) {
      await saveAchievementState(state);
    }

    if (!opts?.silent && wasInitialized && newlyUnlocked.length > 0) {
      showAchievementToast(newlyUnlocked);
    }
    return newlyUnlocked;
  };

  syncChain = syncChain.then(run, run);
  return syncChain;
}

/** Record a behavioral achievement event (dark mode, spread, zoom, midnight/early bird, pay easter egg, etc.). */
export function recordAchievementAction(
  action: AchievementActionType,
  payload?: { bookId?: string; isDark?: boolean; nowDate?: Date }
): Promise<EvaluatedAchievement[]> {
  const run = async (): Promise<EvaluatedAchievement[]> => {
    const state = await getAchievementState();
    const now = payload?.nowDate ?? new Date();
    const { dateKey } = formatDateKey(now);
    const hour = now.getHours();
    const minute = now.getMinutes();
    const f = state.flags;

    if (action === 'bookOpened') {
      if (hour >= 0 && hour < 5 && f.lastMidnightDateKey !== dateKey) {
        f.midnightReadDays += 1;
        f.lastMidnightDateKey = dateKey;
      }
      if ((hour > 5 || (hour === 5 && minute >= 0)) && (hour < 7 || (hour === 7 && minute <= 30))) {
        if (f.lastEarlyBirdDateKey !== dateKey) {
          f.earlyBirdReadDays += 1;
          f.lastEarlyBirdDateKey = dateKey;
        }
      }
      const dayOfWeek = now.getDay();
      if ((dayOfWeek === 0 || dayOfWeek === 6) && f.lastWeekendDateKey !== dateKey) {
        f.weekendReadDays += 1;
        f.lastWeekendDateKey = dateKey;
      }
      if (payload?.isDark) {
        f.darkModeReadCount += 1;
      }
      if (payload?.bookId) {
        if (f.dailyOpenedDateKey !== dateKey) {
          f.dailyOpenedDateKey = dateKey;
          f.dailyOpenedBookIds = [payload.bookId];
        } else {
          const set = new Set(f.dailyOpenedBookIds ?? []);
          set.add(payload.bookId);
          f.dailyOpenedBookIds = Array.from(set);
        }
        f.dailyUniqueBooksMax = Math.max(f.dailyUniqueBooksMax, f.dailyOpenedBookIds.length);
      }
    } else if (action === 'darkModeUsed') {
      f.darkModeReadCount += 1;
    } else if (action === 'spreadUsed') {
      f.spreadUsedCount += 1;
    } else if (action === 'zoomUsed') {
      f.zoomUsedCount += 1;
    } else if (action === 'searchUsed') {
      f.searchUsedCount += 1;
    } else if (action === 'lanOrWifiUsed') {
      f.lanOrWifiUsedCount += 1;
    } else if (action === 'softRemoved') {
      f.softRemovedCount += 1;
    }

    await saveAchievementState(state);
    return [];
  };

  // Update flags sequentially, then evaluate & toast cleanly
  syncChain = syncChain.then(run, run);
  return syncAndCheckAchievements();
}

const VALID_TITLES_SET = new Set(
  ACHIEVEMENT_CATALOG.map((a) => a.rewardTitle).filter((t): t is string => Boolean(t))
);

/** Verify that a saved profile title exists in the current achievement catalog. */
export function isValidAchievementTitle(title?: string): boolean {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  return trimmed.length > 0 && VALID_TITLES_SET.has(trimmed);
}
