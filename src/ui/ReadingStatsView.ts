import type {
  AchievementState,
  AnnotationItem,
  BookRecord,
  ReadingDailyLog,
  ShelfGroup,
  UserProfile,
} from '../types/models';
import {
  getAchievementState,
  getAllAnnotations,
  getAllBooks,
  getAllReadingLogs,
  getAllShelves,
  getUserProfile,
} from '../services/db';
import { getProgressBucket } from '../services/bookClassifier';
import {
  AchievementSummary,
  RARITY_META,
  evaluateAchievements,
} from '../services/achievements';

type StatsTab = 'week' | 'month' | 'year' | 'total' | 'calendar';

interface ChartBucket {
  key: string;
  label: string;
  axisLabel: string;
  seconds: number;
}

interface WordCloudEntry {
  text: string;
  weight: number;
}

export interface ReadingStatsCallbacks {
  onClose: () => void;
  onOpenBook?: (book: BookRecord) => void;
  onOpenNotes?: () => void;
  onOpenFinished?: () => void;
  onOpenAchievements?: () => void;
}

const STATS_STYLE_ID = 'yj-stats-view-styles';

function ensureStatsStyles(): void {
  if (document.getElementById(STATS_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STATS_STYLE_ID;
  style.textContent = `
    .yj-stats-shell {
      position: fixed;
      inset: 0;
      z-index: 420;
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .yj-stats-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: calc(10px + env(safe-area-inset-top)) 14px 10px;
      background: var(--yj-card-bg);
      border-bottom: 1px solid var(--yj-border);
      flex-shrink: 0;
    }
    .yj-stats-top-btn {
      min-width: 44px;
      height: 36px;
      padding: 0 10px;
      border-radius: 10px;
      border: none;
      background: transparent;
      color: var(--yj-text-primary);
      font-size: 15px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      cursor: pointer;
    }
    .yj-stats-top-btn.export {
      color: var(--yj-primary);
      font-size: 14px;
    }
    .yj-stats-top-title {
      font-size: 17px;
      font-weight: 700;
      color: var(--yj-text-primary);
    }
    .yj-stats-scroll {
      flex: 1;
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      padding: 14px 16px calc(32px + env(safe-area-inset-bottom));
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .yj-stats-scroll > * {
      flex-shrink: 0;
    }
    .yj-stats-seg {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      background: var(--yj-hover);
      padding: 3px;
      border-radius: 999px;
      gap: 3px;
    }
    .yj-stats-seg-btn {
      border: none;
      background: transparent;
      color: var(--yj-text-secondary);
      padding: 7px 4px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.16s ease;
    }
    .yj-stats-seg-btn.active {
      background: var(--yj-card-bg);
      color: var(--yj-primary);
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
    }
    .yj-stats-card {
      background: var(--yj-card-bg);
      border: 1px solid var(--yj-border);
      border-radius: 16px;
      padding: 16px;
      box-shadow: var(--yj-shadow);
    }
    .yj-stats-hero {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .yj-stats-hero-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .yj-stats-duration {
      font-size: 30px;
      font-weight: 800;
      letter-spacing: -0.5px;
      color: var(--yj-text-primary);
      line-height: 1.2;
    }
    .yj-stats-duration-unit {
      font-size: 15px;
      font-weight: 600;
      color: var(--yj-text-secondary);
      margin: 0 3px;
    }
    .yj-stats-subtitle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 4px;
    }
    .yj-stats-subtitle {
      font-size: 12px;
      color: var(--yj-text-secondary);
    }
    .yj-stats-period-nav {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .yj-stats-nav-arrow {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 1px solid var(--yj-border);
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      font-size: 14px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .yj-stats-summary-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      padding-top: 12px;
      border-top: 1px solid var(--yj-border);
    }
    .yj-stats-summary-item {
      border: none;
      background: var(--yj-bg);
      border-radius: 12px;
      padding: 11px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      text-align: left;
      color: var(--yj-text-primary);
    }
    .yj-stats-summary-item:active {
      background: var(--yj-hover);
    }
    .yj-stats-summary-label {
      font-size: 13px;
      color: var(--yj-text-secondary);
    }
    .yj-stats-summary-val {
      font-size: 15px;
      font-weight: 700;
      color: var(--yj-text-primary);
      margin-left: 4px;
    }
    .yj-stats-annual-row {
      display: flex;
      flex-shrink: 0;
      gap: 10px;
      overflow-x: auto;
      padding-bottom: 4px;
      scrollbar-width: none;
    }
    .yj-stats-annual-row::-webkit-scrollbar {
      display: none;
    }
    .yj-stats-annual-card {
      flex: 0 0 148px;
      background: var(--yj-card-bg);
      border: 1px solid var(--yj-border);
      border-radius: 14px;
      padding: 12px;
      box-shadow: var(--yj-shadow);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 8px;
      text-align: left;
    }
    .yj-stats-annual-card:active {
      transform: scale(0.97);
    }
    .yj-stats-annual-title {
      font-size: 13px;
      font-weight: 700;
      color: var(--yj-text-primary);
    }
    .yj-stats-annual-sub {
      font-size: 11px;
      color: var(--yj-text-secondary);
    }
    .yj-stats-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
      gap: 8px;
    }
    .yj-stats-card-title {
      font-size: 16px;
      font-weight: 700;
      color: var(--yj-text-primary);
    }
    .yj-stats-card-meta {
      font-size: 12px;
      color: var(--yj-text-secondary);
    }
    .yj-stats-chart-wrap {
      width: 100%;
      overflow: hidden;
    }
    .yj-stats-banner {
      margin-top: 12px;
      background: #EAF6FF;
      color: #0284C7;
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 13px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    body.app-dark .yj-stats-banner {
      background: rgba(32, 128, 240, 0.16);
      color: #60A5FA;
    }
    .yj-stats-cal-weekdays {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      text-align: center;
      font-size: 12px;
      color: var(--yj-text-secondary);
      margin-bottom: 8px;
    }
    .yj-stats-cal-grid {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 6px 4px;
    }
    .yj-stats-cal-cell {
      height: 38px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 50%;
      border: 2px solid transparent;
      background: transparent;
      color: var(--yj-text-primary);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      margin: 0 auto;
      width: 36px;
      transition: all 0.14s ease;
    }
    .yj-stats-cal-cell.active-day {
      background: #2080F0;
      color: #ffffff;
      font-weight: 700;
    }
    .yj-stats-cal-cell.selected-day {
      border-color: #007AFF;
      box-shadow: 0 0 0 2px rgba(0, 122, 255, 0.22);
    }
    .yj-stats-cal-cell.today-day:not(.active-day) {
      border-color: var(--yj-primary);
      color: var(--yj-primary);
      font-weight: 700;
    }
    .yj-stats-day-detail {
      margin-top: 12px;
      padding: 12px;
      border-radius: 12px;
      background: var(--yj-bg);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .yj-stats-timeline-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 0;
      border-top: 1px solid var(--yj-border);
      cursor: pointer;
    }
    .yj-stats-timeline-item:first-child {
      border-top: none;
      padding-top: 0;
    }
    .yj-stats-wordcloud {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: center;
      gap: 10px 14px;
      padding: 8px 4px;
      min-height: 76px;
    }
    .yj-stats-cloud-word {
      font-weight: 700;
      line-height: 1.25;
      user-select: none;
      word-break: keep-all;
    }
    .yj-stats-medals-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .yj-stats-medal-pill {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 11px;
      border-radius: 12px;
      border: 1px solid var(--yj-border);
      background: var(--yj-bg);
    }
    .yj-stats-medal-pill.unlocked {
      background: #EAF6FF;
      border-color: rgba(32, 128, 240, 0.35);
    }
    body.app-dark .yj-stats-medal-pill.unlocked {
      background: rgba(32, 128, 240, 0.16);
      border-color: rgba(96, 165, 250, 0.35);
    }
    .yj-stats-medal-pill.locked {
      opacity: 0.56;
    }
    .yj-stats-medal-icon {
      font-size: 20px;
      flex-shrink: 0;
    }
    .yj-stats-medal-name {
      font-size: 13px;
      font-weight: 700;
      color: var(--yj-text-primary);
    }
    .yj-stats-medal-desc {
      font-size: 11px;
      color: var(--yj-text-secondary);
    }
    .yj-stats-sheet-backdrop {
      position: fixed;
      inset: 0;
      z-index: 540;
      background: rgba(0, 0, 0, 0.45);
      display: flex;
      align-items: flex-end;
      justify-content: center;
    }
    .yj-stats-sheet {
      width: 100%;
      max-width: 540px;
      max-height: 72vh;
      overflow-y: auto;
      background: var(--yj-card-bg);
      color: var(--yj-text-primary);
      border-top-left-radius: 20px;
      border-top-right-radius: 20px;
      padding: 14px 16px calc(22px + env(safe-area-inset-bottom));
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .yj-stats-toast {
      position: fixed;
      left: 50%;
      bottom: calc(32px + env(safe-area-inset-bottom));
      transform: translateX(-50%);
      z-index: 660;
      background: rgba(24, 24, 27, 0.9);
      color: #ffffff;
      padding: 9px 16px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 500;
      pointer-events: none;
    }
  `;
  document.head.appendChild(style);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getStartOfWeekMonday(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0=Sun..6=Sat
  const diff = (day + 6) % 7;
  d.setDate(d.getDate() - diff);
  return d;
}

function formatDurationHtml(totalSeconds: number): string {
  const minsTotal = Math.floor(Math.max(0, totalSeconds) / 60);
  const hours = Math.floor(minsTotal / 60);
  const mins = minsTotal % 60;
  if (hours > 0) {
    return `${hours}<span class="yj-stats-duration-unit">小时</span>${mins}<span class="yj-stats-duration-unit">分钟</span>`;
  }
  return `${mins}<span class="yj-stats-duration-unit">分钟</span>`;
}

function formatDurationPlain(totalSeconds: number): string {
  const minsTotal = Math.floor(Math.max(0, totalSeconds) / 60);
  const hours = Math.floor(minsTotal / 60);
  const mins = minsTotal % 60;
  if (hours > 0) return `${hours}小时${mins}分钟`;
  return `${mins}分钟`;
}

function formatDateCn(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function downloadMarkdown(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export class ReadingStatsView {
  private host: HTMLElement;
  private callbacks: ReadingStatsCallbacks;

  private rootEl: HTMLElement | null = null;
  private activeTab: StatsTab = 'week';
  private weekOffset = 0; // 0 = current week, -1 = previous week
  private selectedYear: number = new Date().getFullYear();
  private selectedMonth: number = new Date().getMonth() + 1; // 1..12
  private selectedDateKey: string = toLocalDateKey(new Date());
  private highlightedBarKey: string | null = null;

  private books: BookRecord[] = [];
  private logs: ReadingDailyLog[] = [];
  private annotations: AnnotationItem[] = [];
  private shelves: ShelfGroup[] = [];
  private achievementState: AchievementState | undefined = undefined;
  private profile: UserProfile = {
    nickname: '阅见读者',
    avatarText: '阅',
    joinedAt: Date.now(),
  };
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(host: HTMLElement, callbacks: ReadingStatsCallbacks) {
    this.host = host;
    this.callbacks = callbacks;
  }

  public isOpen(): boolean {
    return this.rootEl !== null && this.rootEl.isConnected;
  }

  public close(): void {
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    if (this.rootEl) {
      this.rootEl.remove();
      this.rootEl = null;
    }
    document.querySelectorAll('.yj-stats-sheet-backdrop').forEach((el) => el.remove());
  }

  public async mount(): Promise<void> {
    ensureStatsStyles();
    const [books, logs, annotations, shelves, achievementState, profile] = await Promise.all([
      getAllBooks({ includeRemoved: true }),
      getAllReadingLogs(),
      getAllAnnotations(),
      getAllShelves(),
      getAchievementState(),
      getUserProfile(),
    ]);
    this.books = books;
    this.logs = logs;
    this.annotations = annotations;
    this.shelves = shelves;
    this.achievementState = achievementState;
    this.profile = profile;

    this.close();
    const shell = document.createElement('div');
    shell.className = 'yj-stats-shell';
    this.host.appendChild(shell);
    this.rootEl = shell;

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isOpen()) {
        this.close();
        this.callbacks.onClose();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    this.render();
  }

  private render(): void {
    if (!this.rootEl) return;
    this.rootEl.innerHTML = '';

    // Top bar
    const topbar = document.createElement('div');
    topbar.className = 'yj-stats-topbar';
    topbar.innerHTML = `
      <button type="button" class="yj-stats-top-btn" id="yj-stats-back-btn" aria-label="返回">‹ 返回</button>
      <div class="yj-stats-top-title">我的阅读</div>
      <button type="button" class="yj-stats-top-btn export" id="yj-stats-export-btn">↗ 导出</button>
    `;
    topbar.querySelector('#yj-stats-back-btn')?.addEventListener('click', () => {
      this.close();
      this.callbacks.onClose();
    });
    topbar.querySelector('#yj-stats-export-btn')?.addEventListener('click', () => {
      this.exportSummaryMarkdown();
    });
    this.rootEl.appendChild(topbar);

    const scroll = document.createElement('div');
    scroll.className = 'yj-stats-scroll';

    // 5-Segment Pill Switcher
    const tabs: { id: StatsTab; label: string }[] = [
      { id: 'week', label: '周' },
      { id: 'month', label: '月' },
      { id: 'year', label: '年' },
      { id: 'total', label: '总' },
      { id: 'calendar', label: '阅历' },
    ];
    const seg = document.createElement('div');
    seg.className = 'yj-stats-seg';
    for (const tab of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `yj-stats-seg-btn ${this.activeTab === tab.id ? 'active' : ''}`;
      btn.textContent = tab.label;
      btn.addEventListener('click', () => {
        this.activeTab = tab.id;
        this.highlightedBarKey = null;
        this.render();
      });
      seg.appendChild(btn);
    }
    scroll.appendChild(seg);

    // Hero + 2x2 Summary Card
    scroll.appendChild(this.buildHeroCard());

    if (this.activeTab === 'total') {
      scroll.appendChild(this.buildAnnualReportSection());
    }

    if (this.activeTab === 'calendar') {
      scroll.appendChild(this.buildCalendarCard());
      scroll.appendChild(this.buildTimelineCard());
    } else {
      scroll.appendChild(this.buildBarChartCard());
    }

    // Word Clouds + Medals
    scroll.appendChild(this.buildWordCloudCard('偏好作者', this.computeAuthorWeights()));
    scroll.appendChild(this.buildWordCloudCard('偏好出版社 / 分类', this.computePublisherCategoryWeights()));
    scroll.appendChild(this.buildMedalsCard());

    this.rootEl.appendChild(scroll);
  }

  private getFilteredPeriodData(): {
    subtitle: string;
    totalSeconds: number;
    readBookIds: Set<string>;
    finishedBookIds: Set<string>;
    activeDaysCount: number;
    notesCount: number;
    canNavigate: boolean;
  } {
    const now = new Date();
    const booksWithLogs = new Set(this.logs.map((l) => l.bookId));

    if (this.activeTab === 'total') {
      const logsSeconds = this.logs.reduce((s, l) => s + (l.seconds || 0), 0);
      const booksSeconds = this.books.reduce((s, b) => s + (b.readingSeconds || 0), 0);
      const totalSeconds = Math.max(logsSeconds, booksSeconds);

      const readBookIds = new Set<string>();
      const finishedBookIds = new Set<string>();
      for (const b of this.books) {
        const bucket = getProgressBucket(b);
        if (b.isFinished || b.progress >= 0.98 || bucket === 'finished') {
          finishedBookIds.add(b.id);
          readBookIds.add(b.id);
        } else if (b.progress > 0 || (b.readingSeconds || 0) > 0 || booksWithLogs.has(b.id)) {
          readBookIds.add(b.id);
        }
      }
      for (const l of this.logs) {
        if (l.seconds > 0) readBookIds.add(l.bookId);
      }

      const activeDays = new Set(this.logs.filter((l) => l.seconds > 0).map((l) => l.dateKey));
      const notesCount = this.annotations.reduce((s, a) => s + 1 + (a.thoughts?.length || 0), 0);
      const joinedAt = this.profile.joinedAt || Date.now();
      const joinedDay = new Date(joinedAt);
      const startJoined = new Date(
        joinedDay.getFullYear(),
        joinedDay.getMonth(),
        joinedDay.getDate()
      ).getTime();
      const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const daysSinceJoined = Math.max(1, Math.floor((startToday - startJoined) / 86400000) + 1);

      return {
        subtitle: `${formatDateCn(joinedAt)}至今 · 与阅见相伴 ${daysSinceJoined} 天`,
        totalSeconds,
        readBookIds,
        finishedBookIds,
        activeDaysCount: activeDays.size,
        notesCount,
        canNavigate: false,
      };
    }

    if (this.activeTab === 'week') {
      const monday = getStartOfWeekMonday(now);
      monday.setDate(monday.getDate() + this.weekOffset * 7);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);

      const keySet = new Set<string>();
      for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        keySet.add(toLocalDateKey(d));
      }

      const startMs = monday.getTime();
      const endMs = new Date(
        sunday.getFullYear(),
        sunday.getMonth(),
        sunday.getDate(),
        23,
        59,
        59,
        999
      ).getTime();

      const periodLogs = this.logs.filter((l) => keySet.has(l.dateKey) && l.seconds > 0);
      const totalSeconds = periodLogs.reduce((s, l) => s + l.seconds, 0);
      const readBookIds = new Set(periodLogs.map((l) => l.bookId));
      const activeDays = new Set(periodLogs.map((l) => l.dateKey));

      const finishedBookIds = new Set<string>();
      for (const b of this.books) {
        if ((b.isFinished || b.progress >= 0.98) && b.finishedAt && b.finishedAt >= startMs && b.finishedAt <= endMs) {
          finishedBookIds.add(b.id);
        }
      }
      const notesCount = this.annotations
        .filter((a) => a.createdAt >= startMs && a.createdAt <= endMs)
        .reduce((s, a) => s + 1 + (a.thoughts?.length || 0), 0);

      const labelPrefix = this.weekOffset === 0 ? '本周' : this.weekOffset === -1 ? '上周' : '周报';
      const rangeStr = `${monday.getMonth() + 1}/${monday.getDate()} - ${sunday.getMonth() + 1}/${sunday.getDate()}`;
      return {
        subtitle: `${labelPrefix} · ${rangeStr}`,
        totalSeconds,
        readBookIds,
        finishedBookIds,
        activeDaysCount: activeDays.size,
        notesCount,
        canNavigate: true,
      };
    }

    if (this.activeTab === 'month' || this.activeTab === 'calendar') {
      const ym = `${this.selectedYear}-${String(this.selectedMonth).padStart(2, '0')}`;
      const startMs = new Date(this.selectedYear, this.selectedMonth - 1, 1).getTime();
      const endMs = new Date(this.selectedYear, this.selectedMonth, 0, 23, 59, 59, 999).getTime();

      const periodLogs = this.logs.filter((l) => l.yearMonth === ym && l.seconds > 0);
      const totalSeconds = periodLogs.reduce((s, l) => s + l.seconds, 0);
      const readBookIds = new Set(periodLogs.map((l) => l.bookId));
      const activeDays = new Set(periodLogs.map((l) => l.dateKey));

      const finishedBookIds = new Set<string>();
      for (const b of this.books) {
        if ((b.isFinished || b.progress >= 0.98) && b.finishedAt && b.finishedAt >= startMs && b.finishedAt <= endMs) {
          finishedBookIds.add(b.id);
        }
      }
      const notesCount = this.annotations
        .filter((a) => a.createdAt >= startMs && a.createdAt <= endMs)
        .reduce((s, a) => s + 1 + (a.thoughts?.length || 0), 0);

      return {
        subtitle: `${this.selectedYear}年${this.selectedMonth}月`,
        totalSeconds,
        readBookIds,
        finishedBookIds,
        activeDaysCount: activeDays.size,
        notesCount,
        canNavigate: true,
      };
    }

    // 'year'
    const yStr = String(this.selectedYear);
    const startMs = new Date(this.selectedYear, 0, 1).getTime();
    const endMs = new Date(this.selectedYear, 11, 31, 23, 59, 59, 999).getTime();

    const periodLogs = this.logs.filter((l) => l.year === yStr && l.seconds > 0);
    const totalSeconds = periodLogs.reduce((s, l) => s + l.seconds, 0);
    const readBookIds = new Set(periodLogs.map((l) => l.bookId));
    const activeDays = new Set(periodLogs.map((l) => l.dateKey));

    const finishedBookIds = new Set<string>();
    for (const b of this.books) {
      if ((b.isFinished || b.progress >= 0.98) && b.finishedAt && b.finishedAt >= startMs && b.finishedAt <= endMs) {
        finishedBookIds.add(b.id);
      }
    }
    const notesCount = this.annotations
      .filter((a) => a.createdAt >= startMs && a.createdAt <= endMs)
      .reduce((s, a) => s + 1 + (a.thoughts?.length || 0), 0);

    return {
      subtitle: `${this.selectedYear}年`,
      totalSeconds,
      readBookIds,
      finishedBookIds,
      activeDaysCount: activeDays.size,
      notesCount,
      canNavigate: true,
    };
  }

  private shiftPeriod(delta: -1 | 1): void {
    if (this.activeTab === 'week') {
      this.weekOffset = Math.min(0, this.weekOffset + delta);
    } else if (this.activeTab === 'month' || this.activeTab === 'calendar') {
      let m = this.selectedMonth + delta;
      let y = this.selectedYear;
      if (m < 1) {
        m = 12;
        y -= 1;
      } else if (m > 12) {
        m = 1;
        y += 1;
      }
      this.selectedYear = y;
      this.selectedMonth = m;
    } else if (this.activeTab === 'year') {
      this.selectedYear += delta;
    }
    this.highlightedBarKey = null;
    this.render();
  }

  private buildHeroCard(): HTMLElement {
    const info = this.getFilteredPeriodData();
    const card = document.createElement('div');
    card.className = 'yj-stats-card yj-stats-hero';

    card.innerHTML = `
      <div>
        <div class="yj-stats-hero-top">
          <div class="yj-stats-duration">${formatDurationHtml(info.totalSeconds)}</div>
          ${
            info.canNavigate
              ? `<div class="yj-stats-period-nav">
                  <button type="button" class="yj-stats-nav-arrow" id="yj-period-prev" aria-label="上一周期">‹</button>
                  <button type="button" class="yj-stats-nav-arrow" id="yj-period-next" aria-label="下一周期">›</button>
                </div>`
              : ''
          }
        </div>
        <div class="yj-stats-subtitle-row">
          <div class="yj-stats-subtitle">${escapeHtml(info.subtitle)}</div>
        </div>
      </div>

      <div class="yj-stats-summary-grid">
        <button type="button" class="yj-stats-summary-item" id="yj-sum-read">
          <span><span class="yj-stats-summary-label">读过</span><span class="yj-stats-summary-val">${info.readBookIds.size}</span><span class="yj-stats-summary-label"> 本</span></span>
          <span class="yj-stats-summary-label">›</span>
        </button>
        <button type="button" class="yj-stats-summary-item" id="yj-sum-finished">
          <span><span class="yj-stats-summary-label">读完</span><span class="yj-stats-summary-val">${info.finishedBookIds.size}</span><span class="yj-stats-summary-label"> 本</span></span>
          <span class="yj-stats-summary-label">›</span>
        </button>
        <button type="button" class="yj-stats-summary-item" id="yj-sum-days">
          <span><span class="yj-stats-summary-label">阅读</span><span class="yj-stats-summary-val">${info.activeDaysCount}</span><span class="yj-stats-summary-label"> 天</span></span>
          <span class="yj-stats-summary-label">›</span>
        </button>
        <button type="button" class="yj-stats-summary-item" id="yj-sum-notes">
          <span><span class="yj-stats-summary-label">笔记</span><span class="yj-stats-summary-val">${info.notesCount}</span><span class="yj-stats-summary-label"> 条</span></span>
          <span class="yj-stats-summary-label">›</span>
        </button>
      </div>
    `;

    card.querySelector('#yj-period-prev')?.addEventListener('click', () => this.shiftPeriod(-1));
    card.querySelector('#yj-period-next')?.addEventListener('click', () => this.shiftPeriod(1));

    card.querySelector('#yj-sum-read')?.addEventListener('click', () => {
      this.openBookListSheet('读过的书', info.readBookIds);
    });
    card.querySelector('#yj-sum-finished')?.addEventListener('click', () => {
      if (this.callbacks.onOpenFinished) {
        this.close();
        this.callbacks.onOpenFinished();
      } else {
        this.openBookListSheet('读完的书', info.finishedBookIds);
      }
    });
    card.querySelector('#yj-sum-days')?.addEventListener('click', () => {
      this.activeTab = 'calendar';
      this.render();
    });
    card.querySelector('#yj-sum-notes')?.addEventListener('click', () => {
      if (this.callbacks.onOpenNotes) {
        this.close();
        this.callbacks.onOpenNotes();
      }
    });

    return card;
  }

  private getActiveYears(): number[] {
    const currentYear = new Date().getFullYear();
    const years = new Set<number>([currentYear]);
    for (const log of this.logs) {
      const y = parseInt(log.year, 10);
      if (!Number.isNaN(y) && y > 1990) years.add(y);
    }
    for (const b of this.books) {
      if (b.addedAt) years.add(new Date(b.addedAt).getFullYear());
      if (b.finishedAt) years.add(new Date(b.finishedAt).getFullYear());
    }
    return Array.from(years).sort((a, b) => b - a);
  }

  private buildAnnualReportSection(): HTMLElement {
    const row = document.createElement('div');
    row.className = 'yj-stats-annual-row';
    const years = this.getActiveYears();

    for (const yr of years) {
      const monthlySeconds = new Array<number>(12).fill(0);
      let yearTotal = 0;
      for (const l of this.logs) {
        if (l.year === String(yr)) {
          const mIdx = parseInt(l.yearMonth.split('-')[1] || '0', 10) - 1;
          if (mIdx >= 0 && mIdx < 12) {
            monthlySeconds[mIdx] += l.seconds || 0;
          }
          yearTotal += l.seconds || 0;
        }
      }
      const maxM = Math.max(60, ...monthlySeconds);

      const barsSvg = monthlySeconds
        .map((sec, idx) => {
          const h = sec > 0 ? Math.max(3, Math.round((sec / maxM) * 24)) : 2;
          const x = idx * 10 + 1;
          const y = 26 - h;
          const fill = sec > 0 ? '#2080F0' : 'var(--yj-border)';
          return `<rect x="${x}" y="${y}" width="6" height="${h}" rx="2" fill="${fill}" />`;
        })
        .join('');

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'yj-stats-annual-card';
      card.innerHTML = `
        <div class="yj-stats-annual-title">${yr} 年度报告</div>
        <div class="yj-stats-annual-sub">累计 ${formatDurationPlain(yearTotal)}</div>
        <svg width="120" height="28" viewBox="0 0 120 28" aria-hidden="true">
          ${barsSvg}
        </svg>
      `;
      card.addEventListener('click', () => {
        this.selectedYear = yr;
        this.activeTab = 'year';
        this.highlightedBarKey = null;
        this.render();
      });
      row.appendChild(card);
    }

    return row;
  }

  private computeChartBuckets(): {
    buckets: ChartBucket[];
    peakPrefix: string;
  } {
    const now = new Date();

    if (this.activeTab === 'week') {
      const monday = getStartOfWeekMonday(now);
      monday.setDate(monday.getDate() + this.weekOffset * 7);
      const dayLabels = ['一', '二', '三', '四', '五', '六', '日'];
      const dayPrefix = this.weekOffset === 0 ? '本周阅读最久' : '该周阅读最久';

      const buckets: ChartBucket[] = dayLabels.map((lbl, idx) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + idx);
        const key = toLocalDateKey(d);
        const seconds = this.logs
          .filter((l) => l.dateKey === key)
          .reduce((s, l) => s + (l.seconds || 0), 0);
        return {
          key,
          label: `周${lbl}`,
          axisLabel: lbl,
          seconds,
        };
      });
      return { buckets, peakPrefix: dayPrefix };
    }

    if (this.activeTab === 'month') {
      const daysInMonth = new Date(this.selectedYear, this.selectedMonth, 0).getDate();
      const ym = `${this.selectedYear}-${String(this.selectedMonth).padStart(2, '0')}`;
      const labelMarks = new Set([1, 5, 10, 15, 20, 25, daysInMonth]);

      const dayTotals = new Map<string, number>();
      for (const l of this.logs) {
        if (l.yearMonth === ym) {
          dayTotals.set(l.dateKey, (dayTotals.get(l.dateKey) || 0) + (l.seconds || 0));
        }
      }

      const buckets: ChartBucket[] = [];
      for (let day = 1; day <= daysInMonth; day++) {
        const key = `${ym}-${String(day).padStart(2, '0')}`;
        buckets.push({
          key,
          label: `${this.selectedMonth}月${day}日`,
          axisLabel: labelMarks.has(day) ? String(day) : '',
          seconds: dayTotals.get(key) || 0,
        });
      }
      return { buckets, peakPrefix: `${this.selectedMonth}月阅读最久` };
    }

    if (this.activeTab === 'year') {
      const yStr = String(this.selectedYear);
      const monthTotals = new Array<number>(12).fill(0);
      for (const l of this.logs) {
        if (l.year === yStr) {
          const m = parseInt(l.yearMonth.split('-')[1] || '0', 10);
          if (m >= 1 && m <= 12) {
            monthTotals[m - 1] += l.seconds || 0;
          }
        }
      }
      const buckets: ChartBucket[] = monthTotals.map((sec, idx) => ({
        key: `${yStr}-${String(idx + 1).padStart(2, '0')}`,
        label: `${idx + 1}月`,
        axisLabel: `${idx + 1}月`,
        seconds: sec,
      }));
      return { buckets, peakPrefix: `${this.selectedYear}年阅读最久` };
    }

    // 'total'
    const yearsAsc = this.getActiveYears().slice(0, 5).sort((a, b) => a - b);
    const booksWithLogs = new Set(this.logs.map((l) => l.bookId));
    const buckets: ChartBucket[] = yearsAsc.map((yr) => {
      const yStr = String(yr);
      let sec = this.logs
        .filter((l) => l.year === yStr)
        .reduce((s, l) => s + (l.seconds || 0), 0);
      // Fallback for books with readingSeconds but no daily logs yet
      for (const b of this.books) {
        if (!booksWithLogs.has(b.id) && (b.readingSeconds || 0) > 0) {
          const refYr = new Date(b.lastReadAt || b.addedAt || Date.now()).getFullYear();
          if (refYr === yr) sec += b.readingSeconds || 0;
        }
      }
      return {
        key: yStr,
        label: `${yStr}年`,
        axisLabel: yStr,
        seconds: sec,
      };
    });
    return { buckets, peakPrefix: '累计阅读最久' };
  }

  private getNiceCeiling(maxSeconds: number): { ceilingSeconds: number; maxLabel: string } {
    const maxMins = maxSeconds / 60;
    if (maxMins <= 60) return { ceilingSeconds: 3600, maxLabel: '60m' };
    if (maxMins <= 120) return { ceilingSeconds: 7200, maxLabel: '2h' };
    if (maxMins <= 300) return { ceilingSeconds: 18000, maxLabel: '5h' };
    if (maxMins <= 600) return { ceilingSeconds: 36000, maxLabel: '10h' };
    if (maxMins <= 1800) return { ceilingSeconds: 108000, maxLabel: '30h' };
    if (maxMins <= 3600) return { ceilingSeconds: 216000, maxLabel: '60h' };
    if (maxMins <= 9000) return { ceilingSeconds: 540000, maxLabel: '150h' };
    const hours = Math.ceil(maxMins / 60 / 50) * 50;
    return { ceilingSeconds: hours * 3600, maxLabel: `${hours}h` };
  }

  private buildBarChartCard(): HTMLElement {
    const { buckets, peakPrefix } = this.computeChartBuckets();
    const maxVal = Math.max(0, ...buckets.map((b) => b.seconds));
    const { ceilingSeconds, maxLabel } = this.getNiceCeiling(maxVal);

    let peakBucket: ChartBucket | null = null;
    for (const b of buckets) {
      if (b.seconds > 0 && (!peakBucket || b.seconds > peakBucket.seconds)) {
        peakBucket = b;
      }
    }

    const activeBucket =
      (this.highlightedBarKey && buckets.find((b) => b.key === this.highlightedBarKey)) || null;

    const svgW = 320;
    const svgH = 156;
    const padLeft = 6;
    const padRight = 38;
    const padTop = 14;
    const padBottom = 24;
    const plotW = svgW - padLeft - padRight;
    const plotH = svgH - padTop - padBottom;
    const baselineY = padTop + plotH;

    const n = Math.max(1, buckets.length);
    const slotW = plotW / n;
    const barW = Math.max(4, Math.min(22, slotW * 0.56));

    const guideLines = [0, 0.5, 1]
      .map((ratio) => {
        const y = (padTop + plotH * (1 - ratio)).toFixed(1);
        return `<line x1="${padLeft}" y1="${y}" x2="${svgW - padRight}" y2="${y}" stroke="var(--yj-border)" stroke-width="1" stroke-dasharray="3 3" />`;
      })
      .join('');

    const barsSvg = buckets
      .map((b, idx) => {
        const cx = padLeft + slotW * idx + slotW / 2;
        const x = cx - barW / 2;
        const rawH = b.seconds > 0 ? Math.max(4, (b.seconds / ceilingSeconds) * plotH) : 0;
        const h = Math.min(plotH, rawH);
        const y = baselineY - h;
        const r = Math.min(4, barW / 2, h / 2);
        const isSelected = activeBucket?.key === b.key;

        let shapeSvg = '';
        if (h > 0) {
          // Top-rounded bar path with flat baseline
          const d = [
            `M ${x.toFixed(2)} ${baselineY.toFixed(2)}`,
            `L ${x.toFixed(2)} ${(y + r).toFixed(2)}`,
            `Q ${x.toFixed(2)} ${y.toFixed(2)} ${(x + r).toFixed(2)} ${y.toFixed(2)}`,
            `L ${(x + barW - r).toFixed(2)} ${y.toFixed(2)}`,
            `Q ${(x + barW).toFixed(2)} ${y.toFixed(2)} ${(x + barW).toFixed(2)} ${(y + r).toFixed(2)}`,
            `L ${(x + barW).toFixed(2)} ${baselineY.toFixed(2)}`,
            'Z',
          ].join(' ');
          shapeSvg = `<path d="${d}" fill="url(#yjBarGrad)" opacity="${activeBucket && !isSelected ? '0.45' : '1'}" />`;
        } else {
          shapeSvg = `<rect x="${x.toFixed(2)}" y="${(baselineY - 2).toFixed(2)}" width="${barW.toFixed(2)}" height="2" rx="1" fill="var(--yj-border)" opacity="0.65" />`;
        }

        const axisText = b.axisLabel
          ? `<text x="${cx.toFixed(2)}" y="${(svgH - 5).toFixed(2)}" text-anchor="middle" font-size="10" fill="var(--yj-text-secondary)">${escapeHtml(b.axisLabel)}</text>`
          : '';

        const hitArea = `<rect class="yj-bar-hit" data-key="${escapeHtml(b.key)}" x="${(padLeft + slotW * idx).toFixed(2)}" y="${padTop}" width="${slotW.toFixed(2)}" height="${plotH + padBottom}" fill="transparent" style="cursor:pointer;" />`;

        return `${shapeSvg}${axisText}${hitArea}`;
      })
      .join('');

    const card = document.createElement('div');
    card.className = 'yj-stats-card';

    const metaText = activeBucket
      ? `${activeBucket.label} · ${formatDurationPlain(activeBucket.seconds)}`
      : `峰值 ${maxLabel}`;

    const bannerText = activeBucket
      ? `${activeBucket.label} 阅读 ${formatDurationPlain(activeBucket.seconds)}`
      : peakBucket
        ? `${peakPrefix} · ${peakBucket.label} · ${formatDurationPlain(peakBucket.seconds)}`
        : '暂无阅读记录，去读几页书吧';

    card.innerHTML = `
      <div class="yj-stats-card-head">
        <div class="yj-stats-card-title">阅读时长分布</div>
        <div class="yj-stats-card-meta">${escapeHtml(metaText)}</div>
      </div>
      <div class="yj-stats-chart-wrap">
        <svg viewBox="0 0 ${svgW} ${svgH}" width="100%" style="display:block; overflow:visible;">
          <defs>
            <linearGradient id="yjBarGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#38BDF8" />
              <stop offset="100%" stop-color="#0088FF" />
            </linearGradient>
          </defs>
          ${guideLines}
          <text x="${svgW - padRight + 6}" y="${padTop + 4}" font-size="10" fill="var(--yj-text-secondary)">${escapeHtml(maxLabel)}</text>
          <text x="${svgW - padRight + 6}" y="${baselineY + 3}" font-size="10" fill="var(--yj-text-secondary)">0</text>
          ${barsSvg}
        </svg>
      </div>
      <div class="yj-stats-banner">
        <span>✨</span>
        <span>${escapeHtml(bannerText)}</span>
      </div>
    `;

    card.querySelectorAll('.yj-bar-hit').forEach((hit) => {
      hit.addEventListener('click', (e) => {
        const key = (e.currentTarget as Element).getAttribute('data-key');
        if (!key) return;
        this.highlightedBarKey = this.highlightedBarKey === key ? null : key;
        this.render();
      });
    });

    return card;
  }

  private buildCalendarCard(): HTMLElement {
    const card = document.createElement('div');
    card.className = 'yj-stats-card';

    const ym = `${this.selectedYear}-${String(this.selectedMonth).padStart(2, '0')}`;
    const firstDayWeekday = new Date(this.selectedYear, this.selectedMonth - 1, 1).getDay(); // 0=Sun
    const daysInMonth = new Date(this.selectedYear, this.selectedMonth, 0).getDate();
    const todayKey = toLocalDateKey(new Date());

    const dayLogsMap = new Map<string, ReadingDailyLog[]>();
    for (const l of this.logs) {
      if (l.seconds > 0) {
        if (!dayLogsMap.has(l.dateKey)) dayLogsMap.set(l.dateKey, []);
        dayLogsMap.get(l.dateKey)!.push(l);
      }
    }

    let cellsHtml = '';
    for (let i = 0; i < firstDayWeekday; i++) {
      cellsHtml += '<div></div>';
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dateKey = `${ym}-${String(d).padStart(2, '0')}`;
      const dayLogs = dayLogsMap.get(dateKey) || [];
      const isActive = dayLogs.length > 0;
      const isSelected = this.selectedDateKey === dateKey;
      const isToday = todayKey === dateKey;
      const classes = [
        'yj-stats-cal-cell',
        isActive ? 'active-day' : '',
        isSelected ? 'selected-day' : '',
        isToday ? 'today-day' : '',
      ]
        .filter(Boolean)
        .join(' ');
      cellsHtml += `<button type="button" class="${classes}" data-date="${dateKey}">${d}</button>`;
    }

    const selectedLogs = dayLogsMap.get(this.selectedDateKey) || [];
    const selectedSeconds = selectedLogs.reduce((s, l) => s + (l.seconds || 0), 0);
    const selectedBookMap = new Map<string, number>();
    for (const l of selectedLogs) {
      selectedBookMap.set(l.bookId, (selectedBookMap.get(l.bookId) || 0) + l.seconds);
    }

    let detailBooksHtml = '';
    if (selectedBookMap.size === 0) {
      detailBooksHtml = `<div style="font-size:12px; color:var(--yj-text-secondary);">当日暂无阅读记录</div>`;
    } else {
      for (const [bookId, secs] of selectedBookMap.entries()) {
        const book = this.books.find((b) => b.id === bookId);
        const canOpen = Boolean(book && !book.isRemoved);
        const title = book ? `《${book.title}》${book.isRemoved ? ' · 已删文件' : ''}` : '已移除书籍';
        detailBooksHtml += `
          <div class="yj-cal-book-row" data-bookid="${escapeHtml(bookId)}" style="display:flex; justify-content:space-between; align-items:center; font-size:13px; padding:6px 8px; border-radius:8px; background:var(--yj-card-bg); border:1px solid var(--yj-border); cursor:${canOpen ? 'pointer' : 'default'};">
            <span style="font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; ${!canOpen ? 'color:var(--yj-text-secondary);' : ''}">${escapeHtml(title)}</span>
            <span style="font-size:12px; color:var(--yj-primary); flex-shrink:0; margin-left:8px;">${formatDurationPlain(secs)}</span>
          </div>
        `;
      }
    }

    card.innerHTML = `
      <div class="yj-stats-card-head">
        <div class="yj-stats-card-title">阅读日历 · ${this.selectedYear}年${this.selectedMonth}月</div>
        <div class="yj-stats-period-nav">
          <button type="button" class="yj-stats-nav-arrow" id="yj-cal-prev" aria-label="上个月">‹</button>
          <button type="button" class="yj-stats-nav-arrow" id="yj-cal-next" aria-label="下个月">›</button>
        </div>
      </div>
      <div class="yj-stats-cal-weekdays">
        <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
      </div>
      <div class="yj-stats-cal-grid">${cellsHtml}</div>
      <div class="yj-stats-day-detail">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <span style="font-size:13px; font-weight:700;">${escapeHtml(this.selectedDateKey)}</span>
          <span style="font-size:12px; color:var(--yj-primary); font-weight:600;">阅读 ${formatDurationPlain(selectedSeconds)}</span>
        </div>
        ${detailBooksHtml}
      </div>
    `;

    card.querySelector('#yj-cal-prev')?.addEventListener('click', () => this.shiftPeriod(-1));
    card.querySelector('#yj-cal-next')?.addEventListener('click', () => this.shiftPeriod(1));

    card.querySelectorAll('.yj-stats-cal-cell').forEach((cell) => {
      cell.addEventListener('click', (e) => {
        const dateKey = (e.currentTarget as HTMLElement).dataset.date;
        if (!dateKey) return;
        this.selectedDateKey = dateKey;
        this.render();
      });
    });

    card.querySelectorAll('.yj-cal-book-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        const bookId = (e.currentTarget as HTMLElement).dataset.bookid;
        const book = this.books.find((b) => b.id === bookId);
        if (book && !book.isRemoved && this.callbacks.onOpenBook) {
          this.close();
          this.callbacks.onOpenBook(book);
        }
      });
    });

    return card;
  }

  private buildTimelineCard(): HTMLElement {
    const card = document.createElement('div');
    card.className = 'yj-stats-card';

    const timelineBooks = this.books
      .filter((b) => b.isFinished || b.progress > 0 || b.lastReadAt > 0)
      .sort((a, b) => {
        const ta = a.finishedAt || a.lastReadAt || a.addedAt;
        const tb = b.finishedAt || b.lastReadAt || b.addedAt;
        return tb - ta;
      })
      .slice(0, 20);

    let listHtml = '';
    if (timelineBooks.length === 0) {
      listHtml = `<div style="font-size:13px; color:var(--yj-text-secondary); text-align:center; padding:14px 0;">暂无阅读历程记录</div>`;
    } else {
      for (const b of timelineBooks) {
        const isDone = Boolean(b.isFinished || b.progress >= 0.98);
        const ts = b.finishedAt || b.lastReadAt || b.addedAt;
        const dateStr = formatDateCn(ts);
        const statusText = isDone ? '已读完' : `在读 ${Math.round(b.progress * 100)}%`;
        const statusColor = isDone ? '#10B981' : '#2080F0';
        const removedSuffix = b.isRemoved ? ' · 已删文件' : '';
        listHtml += `
          <div class="yj-stats-timeline-item" data-bookid="${escapeHtml(b.id)}" style="cursor:${b.isRemoved ? 'default' : 'pointer'};">
            <div style="min-width:0; flex:1;">
              <div style="font-size:14px; font-weight:600; color:${b.isRemoved ? 'var(--yj-text-secondary)' : 'var(--yj-text-primary)'}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">《${escapeHtml(b.title)}》</div>
              <div style="font-size:12px; color:var(--yj-text-secondary); margin-top:2px;">${escapeHtml(dateStr)} · ${escapeHtml(b.author || '未知作者')}${removedSuffix}</div>
            </div>
            <div style="font-size:12px; font-weight:600; color:${statusColor}; flex-shrink:0;">${statusText}</div>
          </div>
        `;
      }
    }

    card.innerHTML = `
      <div class="yj-stats-card-head">
        <div class="yj-stats-card-title">阅读历程</div>
        <div class="yj-stats-card-meta">近期在读与读完</div>
      </div>
      <div>${listHtml}</div>
    `;

    card.querySelectorAll('.yj-stats-timeline-item').forEach((item) => {
      item.addEventListener('click', (e) => {
        const bookId = (e.currentTarget as HTMLElement).dataset.bookid;
        const book = this.books.find((b) => b.id === bookId);
        if (book && !book.isRemoved && this.callbacks.onOpenBook) {
          this.close();
          this.callbacks.onOpenBook(book);
        }
      });
    });

    return card;
  }

  private getBookActivityWeight(book: BookRecord): number {
    const logSecs = this.logs
      .filter((l) => l.bookId === book.id)
      .reduce((s, l) => s + (l.seconds || 0), 0);
    const secs = Math.max(logSecs, book.readingSeconds || 0);
    const annCount = this.annotations.filter((a) => a.bookId === book.id).length;
    const finishedBonus = book.isFinished || book.progress >= 0.98 ? 3 : 0;
    return 2 + secs / 600 + annCount * 1.5 + finishedBonus;
  }

  private computeAuthorWeights(): WordCloudEntry[] {
    const map = new Map<string, number>();
    for (const book of this.books) {
      if (book.id.startsWith('book_sample_')) continue;
      const author = (book.author || '').trim();
      if (!author || author === '未知作者') continue;
      const w = this.getBookActivityWeight(book);
      map.set(author, (map.get(author) || 0) + w);
    }
    return Array.from(map.entries())
      .map(([text, weight]) => ({ text, weight }))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 18);
  }

  private computePublisherCategoryWeights(): WordCloudEntry[] {
    const map = new Map<string, number>();
    for (const book of this.books) {
      if (book.id.startsWith('book_sample_')) continue;
      const w = this.getBookActivityWeight(book);
      const pub = (book.publisher || '').trim();
      const cat = (book.category || '').trim();
      if (pub) map.set(pub, (map.get(pub) || 0) + w);
      if (cat && cat !== pub) map.set(cat, (map.get(cat) || 0) + w * 0.9);
      if (!pub && !cat) {
        const fallbackTag = book.isMangaMode || book.format === 'cbz' ? '漫画' : book.format.toUpperCase();
        map.set(fallbackTag, (map.get(fallbackTag) || 0) + w * 0.6);
      }
    }
    return Array.from(map.entries())
      .map(([text, weight]) => ({ text, weight }))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 18);
  }

  private buildWordCloudCard(title: string, entries: WordCloudEntry[]): HTMLElement {
    const card = document.createElement('div');
    card.className = 'yj-stats-card';

    if (entries.length === 0) {
      card.innerHTML = `
        <div class="yj-stats-card-head">
          <div class="yj-stats-card-title">${escapeHtml(title)}</div>
        </div>
        <div style="text-align:center; font-size:13px; color:var(--yj-text-secondary); padding:16px 0;">
          导入并阅读更多书籍后将生成偏好词云
        </div>
      `;
      return card;
    }

    const maxW = Math.max(...entries.map((e) => e.weight));
    const minW = Math.min(...entries.map((e) => e.weight));
    const palette = ['#1E88E5', '#2080F0', '#60A5FA', '#93C5FD'];

    // Interleave high and medium weights around the center for a balanced cloud layout
    const arranged: WordCloudEntry[] = [];
    entries.forEach((entry, i) => {
      if (i % 2 === 0) arranged.push(entry);
      else arranged.unshift(entry);
    });

    const wordsHtml = arranged
      .map((entry) => {
        const ratio = maxW > minW ? (entry.weight - minW) / (maxW - minW) : 0.7;
        const fontSize = Math.round(12 + ratio * 14); // 12px..26px
        const colorIdx = ratio >= 0.75 ? 0 : ratio >= 0.5 ? 1 : ratio >= 0.25 ? 2 : 3;
        const opacity = (0.72 + ratio * 0.28).toFixed(2);
        return `<span class="yj-stats-cloud-word" style="font-size:${fontSize}px; color:${palette[colorIdx]}; opacity:${opacity};">${escapeHtml(entry.text)}</span>`;
      })
      .join('');

    card.innerHTML = `
      <div class="yj-stats-card-head">
        <div class="yj-stats-card-title">${escapeHtml(title)}</div>
        <div class="yj-stats-card-meta">基于阅读与批注权重</div>
      </div>
      <div class="yj-stats-wordcloud">${wordsHtml}</div>
    `;
    return card;
  }

  private computeAchievementSummary(): AchievementSummary {
    return evaluateAchievements({
      books: this.books,
      annotations: this.annotations,
      logs: this.logs,
      shelves: this.shelves,
      state: this.achievementState,
    });
  }

  private buildMedalsCard(): HTMLElement {
    const summary = this.computeAchievementSummary();
    const spotlight = [...summary.items]
      .sort((a, b) => {
        if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
        const roDiff = RARITY_META[b.rarity].order - RARITY_META[a.rarity].order;
        if (roDiff !== 0) return roDiff;
        return b.points - a.points;
      })
      .slice(0, 8);

    const card = document.createElement('div');
    card.className = 'yj-stats-card';

    const pillsHtml = spotlight
      .map((m) => {
        const rarity = RARITY_META[m.rarity];
        return `
        <div class="yj-stats-medal-pill ${m.unlocked ? 'unlocked' : 'locked'}" style="${m.unlocked ? `border-color:${rarity.border};` : ''}">
          <div class="yj-stats-medal-icon">${m.icon}</div>
          <div style="min-width:0; flex:1;">
            <div class="yj-stats-medal-name">${escapeHtml(m.title)}</div>
            <div class="yj-stats-medal-desc">+${m.points}点 · ${escapeHtml(rarity.label)}</div>
          </div>
        </div>
      `;
      })
      .join('');

    card.innerHTML = `
      <div class="yj-stats-card-head">
        <div class="yj-stats-card-title">成就与勋章</div>
        <div class="yj-stats-card-meta">${summary.earnedPoints} 成就点 · ${summary.unlockedCount} / ${summary.totalCount} 枚</div>
      </div>
      <div class="yj-stats-medals-grid">${pillsHtml}</div>
      ${
        this.callbacks.onOpenAchievements
          ? `<button type="button" id="yj-stats-open-achievements" style="width:100%; margin-top:12px; padding:10px 12px; border-radius:12px; border:1px solid var(--yj-border); background:var(--yj-bg); color:var(--yj-primary); font-size:13px; font-weight:700; cursor:pointer;">查看全部成就馆（${summary.totalCount} 项成就 · ${summary.unlockedTitles.length} 个称号） ›</button>`
          : ''
      }
    `;

    card.querySelector('#yj-stats-open-achievements')?.addEventListener('click', () => {
      this.callbacks.onOpenAchievements?.();
    });
    return card;
  }

  private openBookListSheet(title: string, bookIds: Set<string>): void {
    const matched = this.books.filter((b) => bookIds.has(b.id));
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-stats-sheet-backdrop';
    const sheet = document.createElement('div');
    sheet.className = 'yj-stats-sheet';

    let rowsHtml = '';
    if (matched.length === 0) {
      rowsHtml = `<div style="text-align:center; padding:18px; font-size:13px; color:var(--yj-text-secondary);">该周期暂无相关书籍</div>`;
    } else {
      for (const b of matched) {
        const pct = Math.round((b.progress || 0) * 100);
        const isRemoved = Boolean(b.isRemoved);
        rowsHtml += `
          <button type="button" class="yj-sheet-book-btn" data-bookid="${escapeHtml(b.id)}" style="width:100%; padding:11px 12px; border-radius:12px; border:1px solid var(--yj-border); background:var(--yj-bg); color:${isRemoved ? 'var(--yj-text-secondary)' : 'var(--yj-text-primary)'}; display:flex; justify-content:space-between; align-items:center; gap:8px; cursor:${isRemoved ? 'default' : 'pointer'}; text-align:left;">
            <span style="font-size:14px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">《${escapeHtml(b.title)}》${isRemoved ? ' · 已删文件' : ''}</span>
            <span style="font-size:12px; color:var(--yj-primary); flex-shrink:0;">${b.isFinished || pct >= 98 ? '已读完' : `${pct}%`}</span>
          </button>
        `;
      }
    }

    sheet.innerHTML = `
      <div style="font-size:16px; font-weight:700; text-align:center; padding-bottom:8px; border-bottom:1px solid var(--yj-border);">${escapeHtml(title)}（${matched.length} 本）</div>
      <div style="display:flex; flex-direction:column; gap:8px;">${rowsHtml}</div>
    `;

    sheet.querySelectorAll('.yj-sheet-book-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const id = (e.currentTarget as HTMLElement).dataset.bookid;
        const book = this.books.find((b) => b.id === id);
        if (!book || book.isRemoved) return;
        backdrop.remove();
        if (this.callbacks.onOpenBook) {
          this.close();
          this.callbacks.onOpenBook(book);
        }
      });
    });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    backdrop.appendChild(sheet);
    document.body.appendChild(backdrop);
  }

  private exportSummaryMarkdown(): void {
    const info = this.getFilteredPeriodData();
    const summary = this.computeAchievementSummary();
    const medals = summary.items.filter((m) => m.unlocked);
    const authors = this.computeAuthorWeights().slice(0, 8);
    const finishedBooks = this.books.filter((b) => b.isFinished || b.progress >= 0.98);

    const lines: string[] = [
      `# ${this.profile.nickname || '阅见读者'}的阅见阅读总结`,
      '',
      `- **阅读境界**: Lv.${summary.rank.level} ${summary.rank.title} (${summary.rank.reputation})`,
      `- **统计周期**: ${info.subtitle}`,
      `- **阅读时长**: ${formatDurationPlain(info.totalSeconds)}`,
      `- **读过书籍**: ${info.readBookIds.size} 本`,
      `- **读完书籍**: ${info.finishedBookIds.size} 本`,
      `- **阅读天数**: ${info.activeDaysCount} 天`,
      `- **笔记与想法**: ${info.notesCount} 条`,
      `- **成就勋章**: ${medals.length}/${summary.totalCount} 枚 · ${summary.earnedPoints} 成就点 (${medals.map((m) => m.title).join('、') || '暂无'})`,
      '',
    ];

    if (authors.length > 0) {
      lines.push('## 偏好作者');
      authors.forEach((a, idx) => lines.push(`${idx + 1}. ${a.text}`));
      lines.push('');
    }

    if (finishedBooks.length > 0) {
      lines.push('## 已读完书单');
      finishedBooks.forEach((b) => {
        lines.push(`- 《${b.title}》${b.author ? ` — ${b.author}` : ''}`);
      });
      lines.push('');
    }

    const stamp = toLocalDateKey(new Date()).replace(/-/g, '');
    downloadMarkdown(lines.join('\n'), `yuejian_reading_summary_${stamp}.md`);
    this.showToast('阅读总结已导出为 Markdown');
  }

  private showToast(message: string): void {
    document.querySelectorAll('.yj-stats-toast').forEach((el) => el.remove());
    const toast = document.createElement('div');
    toast.className = 'yj-stats-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toast.remove();
      this.toastTimer = null;
    }, 2200);
  }
}
