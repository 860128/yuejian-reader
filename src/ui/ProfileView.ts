import type {
  AnnotationItem,
  BookRecord,
  ReaderSettings,
  ReadingDailyLog,
  ShelfGroup,
  UserProfile,
} from '../types/models';
import {
  exportBackupJson,
  exportNotesAsMarkdown,
  getAllAnnotations,
  getAllBooks,
  getAllReadingLogs,
  getAllShelves,
  getReaderSettings,
  getUserProfile,
  importBackupJson,
  saveReaderSettings,
  saveUserProfile,
} from '../services/db';
import { getProgressBucket } from '../services/bookClassifier';
import { AchievementSummary, isValidAchievementTitle, loadAchievementSummary } from '../services/achievements';
import {
  MASCOT_MOOD_META,
  MASCOT_NEGLECT_ORDER,
  MASCOT_POSITIVE_ORDER,
  type MascotMood,
  applyMascotSelection,
  computeMascotMoodFromLogs,
  getMascotPreference,
} from '../services/mascotMood';
import { isNativeAndroid } from '../services/nativeBridge';

export interface ProfileCallbacks {
  onOpenReadingStats: () => void;
  onOpenAchievements: () => void;
  onOpenReadingBooks: () => void;
  onOpenFinishedBooks: () => void;
  onOpenNotes: () => void;
  onOpenShelves: () => void;
  onOpenWifi: () => void;
  onThemeChanged?: () => void;
  onDataImported?: () => void;
}

const PROFILE_STYLE_ID = 'yj-profile-view-styles';

function ensureProfileStyles(): void {
  if (document.getElementById(PROFILE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PROFILE_STYLE_ID;
  style.textContent = `
    .yj-profile-shell {
      min-height: 100%;
      padding: 12px 16px calc(88px + env(safe-area-inset-bottom));
      display: flex;
      flex-direction: column;
      gap: 14px;
      background: var(--yj-bg);
      color: var(--yj-text-primary);
    }
    .yj-profile-topbar {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      padding-top: env(safe-area-inset-top);
      min-height: 40px;
    }
    .yj-profile-icon-btn {
      width: 40px;
      height: 40px;
      border-radius: 999px;
      border: 1px solid var(--yj-border);
      background: var(--yj-card-bg);
      color: var(--yj-text-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      cursor: pointer;
      box-shadow: var(--yj-shadow);
      transition: transform 0.15s ease;
    }
    .yj-profile-icon-btn:active {
      transform: scale(0.94);
    }
    .yj-profile-user-row {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 4px 4px 8px;
    }
    .yj-profile-avatar {
      width: 64px;
      height: 64px;
      border-radius: 50%;
      background: linear-gradient(135deg, #38BDF8 0%, #007AFF 100%);
      color: #ffffff;
      font-size: 24px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      box-shadow: 0 6px 16px rgba(0, 122, 255, 0.28);
      user-select: none;
    }
    .yj-profile-user-meta {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
      flex: 1;
    }
    .yj-profile-nickname-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: none;
      background: transparent;
      padding: 0;
      margin: 0;
      color: var(--yj-text-primary);
      font-size: 21px;
      font-weight: 700;
      text-align: left;
      cursor: pointer;
      max-width: 100%;
    }
    .yj-profile-nickname-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .yj-profile-edit-hint {
      font-size: 13px;
      color: var(--yj-text-secondary);
      opacity: 0.85;
      flex-shrink: 0;
    }
    .yj-profile-tagline {
      font-size: 12px;
      color: var(--yj-text-secondary);
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .yj-profile-main-card {
      background: var(--yj-card-bg);
      border: 1px solid var(--yj-border);
      border-radius: 16px;
      padding: 18px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      box-shadow: var(--yj-shadow);
      cursor: pointer;
      transition: transform 0.15s ease, background-color 0.15s ease;
    }
    .yj-profile-main-card:active {
      transform: scale(0.985);
    }
    .yj-profile-main-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
      flex: 1;
    }
    .yj-profile-circle-icon {
      width: 42px;
      height: 42px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .yj-profile-circle-icon.pink {
      background: rgba(255, 77, 106, 0.13);
      color: #FF4D6A;
    }
    .yj-profile-circle-icon.green {
      background: rgba(16, 185, 129, 0.13);
      color: #10B981;
    }
    .yj-profile-circle-icon.cyan {
      background: rgba(6, 182, 212, 0.13);
      color: #06B6D4;
    }
    .yj-profile-circle-icon.blue {
      background: rgba(32, 128, 240, 0.13);
      color: #2080F0;
    }
    .yj-profile-circle-icon.purple {
      background: rgba(139, 92, 246, 0.13);
      color: #8B5CF6;
    }
    .yj-profile-circle-icon.gold {
      background: rgba(245, 158, 11, 0.15);
      color: #D97706;
    }
    .yj-profile-title-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.35);
      color: #D97706;
      font-size: 11px;
      font-weight: 700;
    }
    body.app-dark .yj-profile-title-badge {
      color: #FBBF24;
    }
    .yj-profile-ach-icons {
      font-size: 15px;
      letter-spacing: 2px;
      line-height: 1.25;
      white-space: nowrap;
    }
    .yj-profile-main-title {
      font-size: 16px;
      font-weight: 600;
      color: var(--yj-text-primary);
    }
    .yj-profile-main-right {
      display: flex;
      align-items: center;
      gap: 10px;
      text-align: right;
      flex-shrink: 0;
    }
    .yj-profile-duration-total {
      font-size: 17px;
      font-weight: 700;
      color: var(--yj-text-primary);
      line-height: 1.25;
    }
    .yj-profile-duration-month {
      font-size: 12px;
      color: var(--yj-text-secondary);
      margin-top: 2px;
    }
    .yj-profile-chevron {
      color: var(--yj-text-tertiary);
      font-size: 18px;
      line-height: 1;
      font-weight: 600;
    }
    .yj-profile-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    .yj-profile-grid-card {
      background: var(--yj-card-bg);
      border: 1px solid var(--yj-border);
      border-radius: 16px;
      padding: 16px 14px;
      display: flex;
      align-items: center;
      gap: 12px;
      box-shadow: var(--yj-shadow);
      cursor: pointer;
      text-align: left;
      transition: transform 0.15s ease;
    }
    .yj-profile-grid-card:active {
      transform: scale(0.975);
    }
    .yj-profile-grid-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .yj-profile-grid-title {
      font-size: 15px;
      font-weight: 600;
      color: var(--yj-text-primary);
    }
    .yj-profile-grid-sub {
      font-size: 12px;
      color: var(--yj-text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .yj-profile-util-card {
      background: var(--yj-card-bg);
      border: 1px solid var(--yj-border);
      border-radius: 16px;
      overflow: hidden;
      box-shadow: var(--yj-shadow);
    }
    .yj-mascot-card {
      background: var(--yj-card-bg);
      border: 1px solid var(--yj-border);
      border-radius: 16px;
      padding: 15px 16px;
      box-shadow: var(--yj-shadow);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .yj-mascot-header {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .yj-mascot-preview {
      width: 60px;
      height: 60px;
      border-radius: 15px;
      object-fit: cover;
      flex-shrink: 0;
      border: 1px solid var(--yj-border);
      box-shadow: 0 5px 14px rgba(109, 40, 217, 0.18);
      background: var(--yj-bg);
    }
    .yj-mascot-info {
      min-width: 0;
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .yj-mascot-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .yj-mascot-title {
      font-size: 15px;
      font-weight: 700;
      color: var(--yj-text-primary);
    }
    .yj-mascot-mode-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(139, 92, 246, 0.14);
      color: #7C3AED;
    }
    body.app-dark .yj-mascot-mode-badge {
      color: #C4B5FD;
      background: rgba(139, 92, 246, 0.24);
    }
    .yj-mascot-quote {
      font-size: 12px;
      line-height: 1.45;
      color: var(--yj-text-secondary);
    }
    .yj-mascot-auto-btn {
      flex-shrink: 0;
      border: 1px solid var(--yj-border);
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      border-radius: 999px;
      padding: 7px 11px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition: transform 0.12s ease, border-color 0.15s ease, background-color 0.15s ease;
    }
    .yj-mascot-auto-btn:active {
      transform: scale(0.95);
    }
    .yj-mascot-auto-btn.active {
      border-color: #7C3AED;
      background: rgba(124, 58, 237, 0.14);
      color: #6D28D9;
    }
    body.app-dark .yj-mascot-auto-btn.active {
      border-color: #A78BFA;
      background: rgba(139, 92, 246, 0.28);
      color: #EDE9FE;
    }
    .yj-mascot-section {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .yj-mascot-section-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--yj-text-secondary);
    }
    .yj-mascot-grid-5 {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 7px;
    }
    .yj-mascot-grid-4 {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 7px;
    }
    .yj-mascot-tile {
      border: 1.5px solid transparent;
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      border-radius: 12px;
      padding: 6px 2px 5px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      cursor: pointer;
      min-width: 0;
      transition: transform 0.12s ease, border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
    }
    .yj-mascot-tile:active {
      transform: scale(0.94);
    }
    .yj-mascot-tile img {
      width: 40px;
      height: 40px;
      border-radius: 10px;
      object-fit: cover;
      display: block;
    }
    .yj-mascot-tile span {
      font-size: 10.5px;
      font-weight: 600;
      line-height: 1.15;
      color: var(--yj-text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .yj-mascot-tile.active {
      border-color: #7C3AED;
      background: rgba(124, 58, 237, 0.11);
      box-shadow: 0 0 0 2px rgba(124, 58, 237, 0.14);
    }
    .yj-mascot-tile.active span {
      color: #6D28D9;
      font-weight: 700;
    }
    body.app-dark .yj-mascot-tile.active {
      border-color: #A78BFA;
      background: rgba(139, 92, 246, 0.24);
      box-shadow: 0 0 0 2px rgba(167, 139, 250, 0.18);
    }
    body.app-dark .yj-mascot-tile.active span {
      color: #EDE9FE;
    }
    .yj-mascot-hint {
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--yj-text-tertiary);
    }
    .yj-profile-util-row {
      width: 100%;
      border: none;
      background: transparent;
      padding: 15px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      color: var(--yj-text-primary);
      font-size: 15px;
      font-weight: 500;
      cursor: pointer;
      text-align: left;
    }
    .yj-profile-util-row + .yj-profile-util-row {
      border-top: 1px solid var(--yj-border);
    }
    .yj-profile-util-row:active {
      background: var(--yj-hover);
    }
    .yj-profile-sheet-backdrop {
      position: fixed;
      inset: 0;
      z-index: 520;
      background: rgba(0, 0, 0, 0.45);
      display: flex;
      align-items: flex-end;
      justify-content: center;
      backdrop-filter: blur(2px);
    }
    .yj-profile-sheet {
      width: 100%;
      max-width: 540px;
      background: var(--yj-card-bg);
      color: var(--yj-text-primary);
      border-top-left-radius: 20px;
      border-top-right-radius: 20px;
      padding: 14px 16px calc(22px + env(safe-area-inset-bottom));
      box-shadow: 0 -8px 28px rgba(0, 0, 0, 0.2);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .yj-profile-sheet-handle {
      width: 36px;
      height: 4px;
      border-radius: 999px;
      background: var(--yj-border);
      margin: 0 auto 6px;
    }
    .yj-profile-sheet-title {
      font-size: 16px;
      font-weight: 700;
      text-align: center;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--yj-border);
    }
    .yj-profile-sheet-item {
      width: 100%;
      padding: 13px 14px;
      border-radius: 12px;
      border: 1px solid var(--yj-border);
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      font-size: 14px;
      font-weight: 500;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      text-align: left;
    }
    .yj-profile-sheet-item:active {
      background: var(--yj-hover);
    }
    .yj-profile-switch {
      width: 44px;
      height: 24px;
      border-radius: 999px;
      background: var(--yj-border);
      position: relative;
      transition: background-color 0.2s ease;
      flex-shrink: 0;
    }
    .yj-profile-switch.on {
      background: var(--yj-primary);
    }
    .yj-profile-switch-knob {
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: #ffffff;
      position: absolute;
      top: 2px;
      left: 2px;
      transition: transform 0.2s ease;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.22);
    }
    .yj-profile-switch.on .yj-profile-switch-knob {
      transform: translateX(20px);
    }
    .yj-profile-input {
      width: 100%;
      padding: 11px 12px;
      border-radius: 10px;
      border: 1px solid var(--yj-border);
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      font-size: 15px;
      outline: none;
    }
    .yj-profile-input:focus {
      border-color: var(--yj-primary);
    }
    .yj-profile-btn-row {
      display: flex;
      gap: 10px;
      margin-top: 4px;
    }
    .yj-profile-btn {
      flex: 1;
      padding: 11px 14px;
      border-radius: 10px;
      border: 1px solid var(--yj-border);
      background: var(--yj-hover);
      color: var(--yj-text-primary);
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    .yj-profile-btn.primary {
      background: var(--yj-primary);
      border-color: var(--yj-primary);
      color: #ffffff;
    }
    .yj-profile-toast {
      position: fixed;
      left: 50%;
      bottom: calc(96px + env(safe-area-inset-bottom));
      transform: translateX(-50%);
      z-index: 650;
      background: rgba(24, 24, 27, 0.9);
      color: #ffffff;
      padding: 9px 16px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 500;
      pointer-events: none;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
      white-space: nowrap;
      max-width: calc(100vw - 32px);
      overflow: hidden;
      text-overflow: ellipsis;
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

function getCurrentYearMonth(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function downloadTextFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export class ProfileView {
  private container: HTMLElement;
  private callbacks: ProfileCallbacks;

  private books: BookRecord[] = [];
  private annotations: AnnotationItem[] = [];
  private shelves: ShelfGroup[] = [];
  private logs: ReadingDailyLog[] = [];
  private profile: UserProfile = {
    nickname: '阅见读者',
    avatarText: '阅',
    joinedAt: Date.now(),
  };
  private settings: ReaderSettings | null = null;
  private achievementSummary: AchievementSummary | null = null;
  private activeSheetEl: HTMLElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: HTMLElement, callbacks: ProfileCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public async mount(): Promise<void> {
    ensureProfileStyles();
    await this.refreshAndRender();
  }

  public async refreshAndRender(): Promise<void> {
    ensureProfileStyles();
    const [books, annotations, shelves, logs, profile, settings, achievementSummary] = await Promise.all([
      getAllBooks({ includeRemoved: true }),
      getAllAnnotations(),
      getAllShelves(),
      getAllReadingLogs(),
      getUserProfile(),
      getReaderSettings(),
      loadAchievementSummary(),
    ]);
    this.books = books;
    this.annotations = annotations;
    this.shelves = shelves;
    this.logs = logs;
    this.profile = profile;
    this.settings = settings;
    this.achievementSummary = achievementSummary;
    this.render();
  }

  private render(): void {
    this.container.innerHTML = '';

    const logsTotalSeconds = this.logs.reduce((sum, l) => sum + (l.seconds || 0), 0);
    const booksTotalSeconds = this.books.reduce((sum, b) => sum + (b.readingSeconds || 0), 0);
    const totalSeconds = Math.max(logsTotalSeconds, booksTotalSeconds);
    const totalMinutes = Math.floor(totalSeconds / 60);
    const totalHours = Math.floor(totalMinutes / 60);
    const remMinutes = totalMinutes % 60;

    const currentYm = getCurrentYearMonth();
    const monthSeconds = this.logs
      .filter((l) => l.yearMonth === currentYm)
      .reduce((sum, l) => sum + (l.seconds || 0), 0);
    const monthMins = Math.floor(monthSeconds / 60);

    let readingCount = 0;
    let unreadCount = 0;
    let finishedCount = 0;
    for (const book of this.books) {
      const bucket = getProgressBucket(book);
      if (book.isFinished || book.progress >= 0.98 || bucket === 'finished') {
        finishedCount += 1;
      } else if (!book.isRemoved && book.progress > 0) {
        readingCount += 1;
      } else if (!book.isRemoved) {
        unreadCount += 1;
      }
    }

    const totalThoughtsAndHighlights = this.annotations.reduce(
      (sum, ann) => sum + 1 + (ann.thoughts?.length || 0),
      0
    );

    const avatarChar = (this.profile.avatarText || this.profile.nickname || '阅').trim().slice(0, 1) || '阅';
    const nickname = (this.profile.nickname || '阅见读者').trim() || '阅见读者';
    const rawTitle = (this.profile.equippedTitle || '').trim();
    const equippedTitle = isValidAchievementTitle(rawTitle) ? rawTitle : '';
    const achSummary = this.achievementSummary;
    const achUnlocked = achSummary?.unlockedCount ?? 0;
    const achTotal = achSummary?.totalCount ?? 0;
    const achPoints = achSummary?.earnedPoints ?? 0;
    const achRankLabel = achSummary ? `Lv.${achSummary.rank.level} ${achSummary.rank.title}` : '离线私人书房';
    const achIconsPreview = (achSummary?.items ?? [])
      .filter((i) => i.unlocked)
      .slice(0, 4)
      .map((i) => i.icon)
      .join('');

    const mascotPref = getMascotPreference();
    const mascotEasterEggEnabled = mascotPref.mode !== 'clean';
    const mascotEval = computeMascotMoodFromLogs(this.logs);
    const mascotDisplayMood: MascotMood =
      mascotPref.mode === 'manual' ? mascotPref.manualMood : mascotEval.mood;
    const mascotMeta = MASCOT_MOOD_META[mascotDisplayMood];
    const mascotModeText = !mascotEasterEggEnabled
      ? '已关闭'
      : mascotPref.mode === 'manual'
      ? '手动固定'
      : '自动轮换';
    const mascotSummaryText = mascotEval.hasLogs
      ? mascotEval.idleDays === 0
        ? `当前连读 ${mascotEval.streakDays} 天`
        : `已 ${mascotEval.idleDays} 天未读`
      : '尚无阅读记录';
    const mascotDefaultHint = isNativeAndroid()
      ? `自动规则：${mascotSummaryText} →「${MASCOT_MOOD_META[mascotEval.mood].label}」；点任意缩略图可立即切换桌面图标体验。`
      : `自动规则：${mascotSummaryText} →「${MASCOT_MOOD_META[mascotEval.mood].label}」；当前为电脑端预览，桌面图标切换仅在手机 App 内生效。`;

    const shell = document.createElement('div');
    shell.className = 'yj-profile-shell';
    shell.innerHTML = `
      <div class="yj-profile-topbar">
        <button type="button" class="yj-profile-icon-btn" id="yj-prof-settings-btn" aria-label="设置" title="设置">⚙️</button>
      </div>

      <div class="yj-profile-user-row">
        <div class="yj-profile-avatar">${escapeHtml(avatarChar)}</div>
        <div class="yj-profile-user-meta">
          <button type="button" class="yj-profile-nickname-btn" id="yj-prof-nickname-btn" title="点击修改昵称">
            <span class="yj-profile-nickname-text">${escapeHtml(nickname)}</span>
            <span class="yj-profile-edit-hint">✎</span>
          </button>
          <div class="yj-profile-tagline" style="flex-wrap:wrap;">
            ${equippedTitle ? `<span class="yj-profile-title-badge" id="yj-prof-equipped-title">🏅 〈${escapeHtml(equippedTitle)}〉</span>` : ''}
            <span>${escapeHtml(achRankLabel)} · 离线私人书房</span>
          </div>
        </div>
      </div>

      <div class="yj-profile-main-card" id="yj-prof-stats-card" role="button" tabindex="0">
        <div class="yj-profile-main-left">
          <div class="yj-profile-circle-icon pink">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9"></circle>
              <polyline points="12 7 12 12 15.5 14"></polyline>
            </svg>
          </div>
          <div class="yj-profile-main-title">阅读时长</div>
        </div>
        <div class="yj-profile-main-right">
          <div>
            <div class="yj-profile-duration-total">${totalHours} 小时 ${remMinutes} 分钟</div>
            <div class="yj-profile-duration-month">本月 ${monthMins} 分钟</div>
          </div>
          <span class="yj-profile-chevron">›</span>
        </div>
      </div>

      <div class="yj-profile-main-card" id="yj-prof-achievements-card" role="button" tabindex="0">
        <div class="yj-profile-main-left">
          <div class="yj-profile-circle-icon gold" style="font-size:21px;">🏆</div>
          <div style="min-width:0;">
            <div class="yj-profile-main-title">成就与勋章</div>
            <div class="yj-profile-duration-month" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${achPoints} 点 · ${escapeHtml(achRankLabel)}</div>
          </div>
        </div>
        <div class="yj-profile-main-right">
          <div>
            <div class="yj-profile-ach-icons">${achIconsPreview || '🏅'}</div>
            <div class="yj-profile-duration-month">已解锁 ${achUnlocked} / ${achTotal} 枚</div>
          </div>
          <span class="yj-profile-chevron">›</span>
        </div>
      </div>

      <div class="yj-profile-grid">
        <button type="button" class="yj-profile-grid-card" id="yj-prof-reading-card">
          <div class="yj-profile-circle-icon green">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path>
              <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path>
            </svg>
          </div>
          <div class="yj-profile-grid-text">
            <div class="yj-profile-grid-title">在读</div>
            <div class="yj-profile-grid-sub">${unreadCount > 0 ? `在读 ${readingCount} · 未读 ${unreadCount}` : `已开读 ${readingCount} 本`}</div>
          </div>
        </button>

        <button type="button" class="yj-profile-grid-card" id="yj-prof-finished-card">
          <div class="yj-profile-circle-icon cyan">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9"></circle>
              <polyline points="8.5 12.5 11 15 15.5 9.5"></polyline>
            </svg>
          </div>
          <div class="yj-profile-grid-text">
            <div class="yj-profile-grid-title">读完</div>
            <div class="yj-profile-grid-sub">累计 ${finishedCount} 本</div>
          </div>
        </button>

        <button type="button" class="yj-profile-grid-card" id="yj-prof-notes-card">
          <div class="yj-profile-circle-icon blue">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"></path>
              <line x1="16" y1="8" x2="2" y2="22"></line>
              <line x1="17.5" y1="15" x2="9" y2="15"></line>
            </svg>
          </div>
          <div class="yj-profile-grid-text">
            <div class="yj-profile-grid-title">笔记</div>
            <div class="yj-profile-grid-sub">累计 ${totalThoughtsAndHighlights} 个</div>
          </div>
        </button>

        <button type="button" class="yj-profile-grid-card" id="yj-prof-shelves-card">
          <div class="yj-profile-circle-icon purple">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <line x1="8" y1="6" x2="21" y2="6"></line>
              <line x1="8" y1="12" x2="21" y2="12"></line>
              <line x1="8" y1="18" x2="21" y2="18"></line>
              <line x1="3" y1="6" x2="3.01" y2="6"></line>
              <line x1="3" y1="12" x2="3.01" y2="12"></line>
              <line x1="3" y1="18" x2="3.01" y2="18"></line>
            </svg>
          </div>
          <div class="yj-profile-grid-text">
            <div class="yj-profile-grid-title">书单</div>
            <div class="yj-profile-grid-sub">共 ${this.shelves.length} 个</div>
          </div>
        </button>
      </div>

      <div class="yj-mascot-card" id="yj-prof-mascot-card">
        <div class="yj-mascot-header">
          <div id="yj-mascot-clean-badge" style="display:${mascotEasterEggEnabled ? 'none' : 'flex'}; width:48px; height:48px; border-radius:12px; background:linear-gradient(135deg,#2595f5,#1b88ee); color:#fff; align-items:center; justify-content:center; font-size:22px; flex-shrink:0;">📖</div>
          <img class="yj-mascot-preview" id="yj-mascot-preview-img" src="${mascotMeta.previewUrl}" alt="${escapeHtml(mascotMeta.label)}" style="display:${mascotEasterEggEnabled ? 'block' : 'none'};" />
          <div class="yj-mascot-info">
            <div class="yj-mascot-title-row">
              <span class="yj-mascot-title">${mascotEasterEggEnabled ? '猫娘桌面图标' : '应用图标 · 简约书房'}</span>
              <span class="yj-mascot-mode-badge" id="yj-mascot-mode-badge">${mascotModeText}</span>
            </div>
            <div class="yj-mascot-quote" id="yj-mascot-quote">${
              mascotEasterEggEnabled
                ? escapeHtml(mascotMeta.getQuote(mascotEval))
                : '默认使用简约蓝色书本图标；喜欢彩蛋可随时开启猫娘动态皮肤。'
            }</div>
          </div>
          <button type="button" class="yj-mascot-auto-btn${mascotEasterEggEnabled ? ' active' : ''}" id="yj-mascot-easter-toggle">${
            mascotEasterEggEnabled ? '关闭彩蛋' : '开启彩蛋'
          }</button>
        </div>
        <div id="yj-mascot-panel-body" style="display:${mascotEasterEggEnabled ? 'block' : 'none'}; margin-top:10px;">
          <div style="display:flex; justify-content:flex-end; margin-bottom:8px;">
            <button type="button" class="yj-mascot-auto-btn${mascotPref.mode === 'auto' ? ' active' : ''}" data-mascot-choice="auto">✨ 每日自动轮换</button>
          </div>
          <div class="yj-mascot-section">
            <div class="yj-mascot-section-label">正向皮肤 · 7 款日常轮换 + 3 款连读限定</div>
            <div class="yj-mascot-grid-5">
              ${MASCOT_POSITIVE_ORDER.map((mood) => {
                const meta = MASCOT_MOOD_META[mood];
                const active = mascotPref.mode === 'manual' && mascotPref.manualMood === mood;
                return `<button type="button" class="yj-mascot-tile${active ? ' active' : ''}" data-mascot-choice="${mood}" title="${escapeHtml(meta.label)} · ${escapeHtml(meta.ruleText)}"><img src="${meta.previewUrl}" alt="${escapeHtml(meta.label)}" loading="lazy" /><span>${escapeHtml(meta.shortLabel)}</span></button>`;
              }).join('')}
            </div>
          </div>
          <div class="yj-mascot-section">
            <div class="yj-mascot-section-label">断更整活 · 搞笑提醒 (4)</div>
            <div class="yj-mascot-grid-4">
              ${MASCOT_NEGLECT_ORDER.map((mood) => {
                const meta = MASCOT_MOOD_META[mood];
                const active = mascotPref.mode === 'manual' && mascotPref.manualMood === mood;
                return `<button type="button" class="yj-mascot-tile${active ? ' active' : ''}" data-mascot-choice="${mood}" title="${escapeHtml(meta.label)} · ${escapeHtml(meta.ruleText)}"><img src="${meta.previewUrl}" alt="${escapeHtml(meta.label)}" loading="lazy" /><span>${escapeHtml(meta.shortLabel)}</span></button>`;
              }).join('')}
            </div>
          </div>
          <div class="yj-mascot-hint" id="yj-mascot-hint">${escapeHtml(mascotDefaultHint)}</div>
        </div>
      </div>

      <div class="yj-profile-util-card">
        <button type="button" class="yj-profile-util-row" id="yj-prof-wifi-row">
          <span>📡 局域网 WiFi 传书</span>
          <span class="yj-profile-chevron">›</span>
        </button>
        <button type="button" class="yj-profile-util-row" id="yj-prof-backup-row">
          <span>💾 一键备份书籍数据与笔记</span>
          <span class="yj-profile-chevron">›</span>
        </button>
      </div>
    `;

    this.container.appendChild(shell);

    shell.querySelector('#yj-prof-settings-btn')?.addEventListener('click', () => {
      this.openSettingsSheet();
    });
    shell.querySelector('#yj-prof-nickname-btn')?.addEventListener('click', () => {
      this.openNicknameModal();
    });

    const statsCard = shell.querySelector('#yj-prof-stats-card');
    statsCard?.addEventListener('click', () => this.callbacks.onOpenReadingStats());
    statsCard?.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault();
        this.callbacks.onOpenReadingStats();
      }
    });

    const achCard = shell.querySelector('#yj-prof-achievements-card');
    achCard?.addEventListener('click', () => this.callbacks.onOpenAchievements());
    achCard?.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault();
        this.callbacks.onOpenAchievements();
      }
    });

    shell.querySelector('#yj-prof-reading-card')?.addEventListener('click', () => {
      this.callbacks.onOpenReadingBooks();
    });
    shell.querySelector('#yj-prof-finished-card')?.addEventListener('click', () => {
      this.callbacks.onOpenFinishedBooks();
    });
    shell.querySelector('#yj-prof-notes-card')?.addEventListener('click', () => {
      this.callbacks.onOpenNotes();
    });
    shell.querySelector('#yj-prof-shelves-card')?.addEventListener('click', () => {
      this.callbacks.onOpenShelves();
    });
    shell.querySelector('#yj-prof-wifi-row')?.addEventListener('click', () => {
      this.callbacks.onOpenWifi();
    });
    shell.querySelector('#yj-prof-backup-row')?.addEventListener('click', () => {
      this.openBackupSheet();
    });

    const mascotCard = shell.querySelector('#yj-prof-mascot-card');
    if (mascotCard) {
      const previewImg = mascotCard.querySelector<HTMLImageElement>('#yj-mascot-preview-img');
      const cleanBadge = mascotCard.querySelector<HTMLElement>('#yj-mascot-clean-badge');
      const titleEl = mascotCard.querySelector<HTMLElement>('.yj-mascot-title');
      const panelBody = mascotCard.querySelector<HTMLElement>('#yj-mascot-panel-body');
      const easterToggle = mascotCard.querySelector<HTMLButtonElement>('#yj-mascot-easter-toggle');
      const modeBadge = mascotCard.querySelector<HTMLElement>('#yj-mascot-mode-badge');
      const quoteEl = mascotCard.querySelector<HTMLElement>('#yj-mascot-quote');
      const hintEl = mascotCard.querySelector<HTMLElement>('#yj-mascot-hint');
      const pillButtons = Array.from(
        mascotCard.querySelectorAll<HTMLButtonElement>('[data-mascot-choice]')
      );

      easterToggle?.addEventListener('click', () => {
        const currentPref = getMascotPreference();
        const turnOn = currentPref.mode === 'clean';
        void (async () => {
          const res = await applyMascotSelection({
            mode: turnOn ? 'auto' : 'clean',
            logs: this.logs,
          });
          if (cleanBadge) cleanBadge.style.display = turnOn ? 'none' : 'flex';
          if (previewImg) {
            previewImg.style.display = turnOn ? 'block' : 'none';
            if (turnOn && res.activeMood !== 'default') {
              const m = MASCOT_MOOD_META[res.activeMood];
              previewImg.src = m.previewUrl;
              previewImg.alt = m.label;
            }
          }
          if (panelBody) panelBody.style.display = turnOn ? 'block' : 'none';
          if (titleEl) titleEl.textContent = turnOn ? '猫娘桌面图标' : '应用图标 · 简约书房';
          if (easterToggle) {
            easterToggle.textContent = turnOn ? '关闭彩蛋' : '开启彩蛋';
            easterToggle.classList.toggle('active', turnOn);
          }
          if (modeBadge) modeBadge.textContent = turnOn ? '自动轮换' : '已关闭';
          if (quoteEl) {
            quoteEl.textContent =
              turnOn && res.activeMood !== 'default'
                ? MASCOT_MOOD_META[res.activeMood].getQuote(res.evaluation)
                : '默认使用简约蓝色书本图标；喜欢彩蛋可随时开启猫娘动态皮肤。';
          }
          for (const b of pillButtons) {
            b.classList.toggle('active', turnOn && b.dataset.mascotChoice === 'auto');
          }
          this.showToast(
            turnOn ? '已开启猫娘动态图标彩蛋' : '已切回简约默认图标'
          );
        })();
      });

      for (const btn of pillButtons) {
        btn.addEventListener('click', () => {
          const choice = btn.dataset.mascotChoice || 'auto';
          void (async () => {
            const isAuto = choice === 'auto';
            const res = await applyMascotSelection(
              isAuto
                ? { mode: 'auto', logs: this.logs }
                : { mode: 'manual', manualMood: choice as MascotMood, logs: this.logs }
            );
            const activeMoodKey: MascotMood =
              res.activeMood === 'default' ? 'classic' : res.activeMood;
            const activeMeta = MASCOT_MOOD_META[activeMoodKey];
            if (previewImg) {
              previewImg.src = activeMeta.previewUrl;
              previewImg.alt = activeMeta.label;
            }
            if (modeBadge) {
              modeBadge.textContent = res.mode === 'manual' ? '手动固定' : '自动轮换';
            }
            if (quoteEl) {
              quoteEl.textContent = activeMeta.getQuote(res.evaluation);
            }
            for (const b of pillButtons) {
              b.classList.toggle('active', b.dataset.mascotChoice === choice);
            }
            if (hintEl) {
              if (res.isNative) {
                hintEl.textContent = isAuto
                  ? `已恢复自动轮换（当前：${activeMeta.label}），返回桌面即可看到效果（系统刷新约 1–3 秒）`
                  : `已切换桌面图标为「${activeMeta.label}」（${activeMeta.ruleText}），返回桌面即可看到效果`;
              } else {
                hintEl.textContent = '当前为电脑端预览，桌面图标切换仅在手机 App 内生效';
              }
            }
          })();
        });
      }
    }
  }

  private closeSheet(): void {
    if (this.activeSheetEl) {
      this.activeSheetEl.remove();
      this.activeSheetEl = null;
    }
  }

  private createSheet(title: string): { backdrop: HTMLElement; sheet: HTMLElement } {
    this.closeSheet();
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-profile-sheet-backdrop';
    const sheet = document.createElement('div');
    sheet.className = 'yj-profile-sheet';
    sheet.innerHTML = `
      <div class="yj-profile-sheet-handle"></div>
      <div class="yj-profile-sheet-title">${escapeHtml(title)}</div>
    `;
    backdrop.appendChild(sheet);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        this.closeSheet();
      }
    });
    document.body.appendChild(backdrop);
    this.activeSheetEl = backdrop;
    return { backdrop, sheet };
  }

  private openSettingsSheet(): void {
    const isDark =
      this.settings?.theme === 'dark' || document.body.classList.contains('app-dark');
    const { sheet } = this.createSheet('设置与数据');

    const darkRow = document.createElement('button');
    darkRow.type = 'button';
    darkRow.className = 'yj-profile-sheet-item';
    darkRow.innerHTML = `
      <span>🌙 深色外观</span>
      <span class="yj-profile-switch ${isDark ? 'on' : ''}">
        <span class="yj-profile-switch-knob"></span>
      </span>
    `;
    darkRow.addEventListener('click', async () => {
      const current = this.settings || (await getReaderSettings());
      const nextIsDark = current.theme !== 'dark';
      const updated: ReaderSettings = {
        ...current,
        theme: nextIsDark ? 'dark' : 'light',
      };
      await saveReaderSettings(updated);
      this.settings = updated;
      document.body.classList.remove('app-dark', 'app-sepia', 'app-mist');
      if (nextIsDark) {
        document.body.classList.add('app-dark');
      }
      const switchEl = darkRow.querySelector('.yj-profile-switch');
      switchEl?.classList.toggle('on', nextIsDark);
      this.callbacks.onThemeChanged?.();
      this.showToast(nextIsDark ? '已开启深色外观' : '已切换浅色外观');
    });

    const nickRow = document.createElement('button');
    nickRow.type = 'button';
    nickRow.className = 'yj-profile-sheet-item';
    nickRow.innerHTML = `<span>✏️ 修改昵称</span><span class="yj-profile-chevron">›</span>`;
    nickRow.addEventListener('click', () => {
      this.openNicknameModal();
    });

    const mdRow = document.createElement('button');
    mdRow.type = 'button';
    mdRow.className = 'yj-profile-sheet-item';
    mdRow.innerHTML = `<span>📝 导出笔记 Markdown</span><span class="yj-profile-chevron">›</span>`;
    mdRow.addEventListener('click', async () => {
      await this.handleExportMarkdown();
      this.closeSheet();
    });

    const jsonExportRow = document.createElement('button');
    jsonExportRow.type = 'button';
    jsonExportRow.className = 'yj-profile-sheet-item';
    jsonExportRow.innerHTML = `<span>📦 导出全量 JSON 备份</span><span class="yj-profile-chevron">›</span>`;
    jsonExportRow.addEventListener('click', async () => {
      await this.handleExportBackupJson();
      this.closeSheet();
    });

    const jsonImportRow = document.createElement('button');
    jsonImportRow.type = 'button';
    jsonImportRow.className = 'yj-profile-sheet-item';
    jsonImportRow.innerHTML = `<span>📥 从 JSON 备份恢复</span><span class="yj-profile-chevron">›</span>`;
    jsonImportRow.addEventListener('click', () => {
      this.triggerImportBackup();
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'yj-profile-btn';
    cancelBtn.textContent = '关闭';
    cancelBtn.addEventListener('click', () => this.closeSheet());

    sheet.append(darkRow, nickRow, mdRow, jsonExportRow, jsonImportRow, cancelBtn);
  }

  private openBackupSheet(): void {
    const { sheet } = this.createSheet('备份与恢复');

    const mdRow = document.createElement('button');
    mdRow.type = 'button';
    mdRow.className = 'yj-profile-sheet-item';
    mdRow.innerHTML = `<span>📝 导出笔记 Markdown (.md)</span><span class="yj-profile-chevron">›</span>`;
    mdRow.addEventListener('click', async () => {
      await this.handleExportMarkdown();
      this.closeSheet();
    });

    const jsonExportRow = document.createElement('button');
    jsonExportRow.type = 'button';
    jsonExportRow.className = 'yj-profile-sheet-item';
    jsonExportRow.innerHTML = `<span>📦 导出全量 JSON 备份 (.json)</span><span class="yj-profile-chevron">›</span>`;
    jsonExportRow.addEventListener('click', async () => {
      await this.handleExportBackupJson();
      this.closeSheet();
    });

    const jsonImportRow = document.createElement('button');
    jsonImportRow.type = 'button';
    jsonImportRow.className = 'yj-profile-sheet-item';
    jsonImportRow.innerHTML = `<span>📥 从 JSON 备份恢复</span><span class="yj-profile-chevron">›</span>`;
    jsonImportRow.addEventListener('click', () => {
      this.triggerImportBackup();
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'yj-profile-btn';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => this.closeSheet());

    sheet.append(mdRow, jsonExportRow, jsonImportRow, cancelBtn);
  }

  private openNicknameModal(): void {
    const { sheet } = this.createSheet('修改昵称');

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'yj-profile-input';
    input.maxLength = 24;
    input.placeholder = '请输入昵称';
    input.value = this.profile.nickname || '';

    const btnRow = document.createElement('div');
    btnRow.className = 'yj-profile-btn-row';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'yj-profile-btn';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => this.closeSheet());

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'yj-profile-btn primary';
    saveBtn.textContent = '保存';
    saveBtn.addEventListener('click', async () => {
      const nextNick = input.value.trim();
      if (!nextNick) {
        this.showToast('昵称不能为空');
        input.focus();
        return;
      }
      const nextAvatar = nextNick.slice(0, 1);
      const updated: UserProfile = {
        ...this.profile,
        nickname: nextNick,
        avatarText: nextAvatar,
      };
      await saveUserProfile(updated);
      this.profile = updated;
      this.closeSheet();
      this.render();
      this.showToast('昵称已更新');
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        saveBtn.click();
      }
    });

    btnRow.append(cancelBtn, saveBtn);
    sheet.append(input, btnRow);
    setTimeout(() => input.focus(), 50);
  }

  private async handleExportMarkdown(): Promise<void> {
    try {
      const md = await exportNotesAsMarkdown();
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      downloadTextFile(md, `yuejian_notes_${stamp}.md`, 'text/markdown;charset=utf-8');
      this.showToast('笔记 Markdown 已导出');
    } catch (err) {
      console.error('Export markdown failed:', err);
      this.showToast('导出失败，请重试');
    }
  }

  private async handleExportBackupJson(): Promise<void> {
    try {
      const json = await exportBackupJson();
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      downloadTextFile(json, `yuejian_backup_${stamp}.json`, 'application/json;charset=utf-8');
      this.showToast('全量 JSON 备份已导出');
    } catch (err) {
      console.error('Export backup json failed:', err);
      this.showToast('导出备份失败');
    }
  }

  private triggerImportBackup(): void {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.remove();
      if (!file) return;
      try {
        const text = await file.text();
        await importBackupJson(text);
        this.closeSheet();
        await this.refreshAndRender();
        this.callbacks.onDataImported?.();
        this.showToast('备份数据已恢复');
      } catch (err) {
        console.error('Import backup failed:', err);
        this.showToast('备份文件格式无效，恢复失败');
      }
    });
    document.body.appendChild(fileInput);
    fileInput.click();
  }

  private showToast(message: string): void {
    document.querySelectorAll('.yj-profile-toast').forEach((el) => el.remove());
    const toast = document.createElement('div');
    toast.className = 'yj-profile-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toast.remove();
      this.toastTimer = null;
    }, 2400);
  }
}
