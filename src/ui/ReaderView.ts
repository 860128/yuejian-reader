import type {
  AnnotationItem,
  BookRecord,
  HighlightColor,
  HighlightStyle,
  ReaderSettings,
  ThoughtReply,
} from '../types/models';
import {
  deleteAnnotation,
  getAnnotationsByBook,
  getBook,
  getBookBlob,
  getReaderSettings,
  saveAnnotation,
  saveBook,
  saveReaderSettings,
} from '../services/db';
import { ReadingTracker } from '../services/readingTracker';
import { estimateWordCount } from '../services/bookClassifier';
import { isLanClientActive, pullStateFromPhone, pushStateToPhone } from '../services/lanSync';
import { recordAchievementAction, syncAndCheckAchievements } from '../services/achievements';
import { isNativeAndroid, loadBookFile, setNativeSelectionMenuSuppressed } from '../services/nativeBridge';
import { isRemoteRangeFile, type RemoteRangeFile } from '../services/remoteRangeFile';
import { copyTextToClipboard } from '../services/clipboard';
import { BookNotesFilter, buildBookNoteEntries } from './bookNotesEntries';
import { FoliateEngine, RelocateInfo, SelectionInfo, TocItem } from '../reader/FoliateEngine';
import {
  computeTocPageNumber,
  formatProgressDisplay,
  previewProgressAtFraction,
  ProgressDisplayInput,
} from '../reader/progressFormat';
import {
  OverscrollDirection,
  ScrolledOverscrollGuard,
  setScrolledNavArmed,
  syncScrolledChapterNavInDoc,
} from '../reader/scrolledNav';
import { BookSearchHit } from '../services/globalSearch';
import { QidianOverlay } from '../reader/QidianOverlay';
import { MangaController } from '../reader/MangaController';
import { FoliateBookLike, MangaScrollView } from '../reader/MangaScrollView';
import { MangaSpreadModal } from '../reader/MangaSpreadModal';
import { CurlPaperTheme, PageCurlEngine } from '../reader/PageCurlEngine';
import { MilestoneThreshold, ReadingMilestoneTracker } from '../reader/readingMilestone';

const HIGHLIGHT_HEX: Record<Exclude<HighlightColor, 'none'>, string> = {
  yellow: '#facc15',
  green: '#4ade80',
  blue: '#60a5fa',
  pink: '#f472b6',
  purple: '#c084fc',
};

const PRIVATE_THOUGHT_EMPTY_QUOTES: readonly string[] = [
  '这里没有第二个人。想写点什么也好，只是静静停在这里看一会儿，也挺不错的。',
  '大概是因为刚才那句话，才让你在这里停了一下吧。写下来也好，不写也无妨——反正它已经落在心里了。',
  '私人书房的好处，就是连叹气和碎碎念都不用顾忌别人。当然，什么都不说，安安静静翻下一页也很好。',
  '有些念头就像夏天的碳酸汽水，不趁现在记下来，等会儿气泡就散了。……不过，就这么看着它散掉，好像也蛮惬意的。',
  '这间书房里只有你和这一页字。如果有什么想对以后的自己说的，就留在这里；不想说的话，保持沉默也很体面。',
  '顺手划下这一句的时候，心里一定掠过了什么吧。懒得组织语言也没关系，这一道线本身就已经算答案了。',
  '没有别人会来抢沙发，这里永远只留给你一个人。想吐槽就写两句，想发呆就看着它发会儿呆吧。',
  '与其说是在做笔记，不如说是给未来的自己递一张小纸条。……当然，今天不想写纸条的话，直接合上也完全可以。',
  '此刻的想法大概只属于今天的你。记一笔挺好，不记、让它只留在这一刻的空气里，也别有一番风味。',
  '空白的地方并不是非要填满不可。不过，要是刚好冒出了什么只可意会的碎碎念，这里随时接得住。',
];

const DEVICE_MANGA_SCROLL_ZOOM_KEY = 'yj_device_manga_scroll_zoom';
const DEVICE_MANGA_PAGED_ZOOM_KEY = 'yj_device_manga_paged_zoom';

function readSavedMediaZoom(mode: 'scroll' | 'paged'): number {
  try {
    const key = mode === 'scroll' ? DEVICE_MANGA_SCROLL_ZOOM_KEY : DEVICE_MANGA_PAGED_ZOOM_KEY;
    const raw = localStorage?.getItem(key);
    if (!raw) return 1;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return 1;
    const clamped = Math.max(0.4, Math.min(2.5, parsed));
    return Math.abs(clamped - 1) < 0.03 ? 1 : clamped;
  } catch {
    return 1;
  }
}

function saveMediaZoom(mode: 'scroll' | 'paged', scale: number): void {
  try {
    const key = mode === 'scroll' ? DEVICE_MANGA_SCROLL_ZOOM_KEY : DEVICE_MANGA_PAGED_ZOOM_KEY;
    localStorage?.setItem(key, scale.toFixed(2));
  } catch {
    // ignore storage errors
  }
}

export interface ReaderViewCallbacks {
  onExit: () => void;
  onBookUpdated?: (book: BookRecord) => void;
}

export class ReaderView {
  private host: HTMLElement;
  private book: BookRecord;
  private callbacks: ReaderViewCallbacks;

  private settings!: ReaderSettings;
  private annotations: AnnotationItem[] = [];
  private engine: FoliateEngine;
  private qidian: QidianOverlay;
  private manga: MangaController;
  private pageCurl: PageCurlEngine;
  private mangaScroll: MangaScrollView | null = null;
  private mangaScrollHostEl: HTMLDivElement | null = null;
  private readingTracker: ReadingTracker;
  private finishPromptShown = false;
  private finishBannerEl: HTMLDivElement | null = null;
  private milestoneTracker: ReadingMilestoneTracker | null = null;
  private milestoneBannerEl: HTMLDivElement | null = null;
  private milestoneBannerTimer: ReturnType<typeof setTimeout> | null = null;

  private shellEl!: HTMLDivElement;
  private stageEl!: HTMLDivElement;
  private viewportEl!: HTMLDivElement;
  private topHudEl!: HTMLDivElement;
  private bottomHudEl!: HTMLDivElement;
  private statusStripEl!: HTMLDivElement;
  private selectionPillEl: HTMLDivElement | null = null;
  private pageCommentFabEl: HTMLButtonElement | null = null;
  private spreadFabEl: HTMLButtonElement | null = null;
  private zoomBarEl: HTMLDivElement | null = null;
  private zoomBarHideTimer: ReturnType<typeof setTimeout> | null = null;
  private zoomBarRemoveTimer: ReturnType<typeof setTimeout> | null = null;
  private zoomBarHovered = false;
  private zoomAchievementRecorded = false;
  private isClosed = false;
  private loadingOverlayEl: HTMLDivElement | null = null;
  private mountAbortCtrl: AbortController | null = null;
  private activeRangeFile: RemoteRangeFile | null = null;
  private prewarmedIndices = new Set<number>();
  private lastStageTapAt = 0;
  private spreadModal: MangaSpreadModal | null = null;
  private sheetBackdropEl: HTMLDivElement | null = null;
  private pcTocSidebarEl: HTMLElement | null = null;
  private pcTocToggleEl: HTMLButtonElement | null = null;
  private pcTocOpen = false;
  private pcTocRows: Array<{ item: TocItem; rowEl: HTMLDivElement }> = [];
  private lastPcTocActiveItem: TocItem | null = null;
  private searchStepperEl: HTMLDivElement | null = null;
  private activeSearchQuery = '';
  private activeSearchMatches: BookSearchHit[] = [];
  private activeSearchIndex = 0;

  private hudVisible = false;
  private isDraggingProgressSlider = false;
  private isCurling = false;
  private activeCurl: {
    sourceDoc: Document | null;
    visualDir: 'next' | 'prev';
    logicalDir: 'next' | 'prev';
    startScreenX: number;
    startScreenY: number;
    dragAnchorScreenX: number;
    startRelY: number;
    prevMoveScreenX: number;
    prevMoveT: number;
    lastScreenX: number;
    lastScreenY: number;
    lastMoveT: number;
    navPromise: Promise<void>;
    finalizing: boolean;
  } | null = null;
  private curlLockedAt = 0;
  private curlSafetyAbort: AbortController | null = null;
  private docCurlAborts = new Map<Document, AbortController>();
  private currentRelocate: RelocateInfo = {
    fraction: 0,
    cfi: '',
    index: 0,
    chapterTitle: '',
  };
  private currentSelection: SelectionInfo | null = null;
  private touchSwipeStart: { x: number; y: number; t: number } | null = null;
  private saveProgressTimer: ReturnType<typeof setTimeout> | null = null;
  private focusGuardAbort: AbortController | null = null;
  private desktopInputAbort: AbortController | null = null;
  private lastWheelTurnAt = 0;
  private scrolledOverscroll = new ScrolledOverscrollGuard();
  private scrolledNavPending = false;
  private scrolledArmResetTimer: ReturnType<typeof setTimeout> | null = null;
  private scrolledToastEl: HTMLDivElement | null = null;
  private scrolledToastTimer: ReturnType<typeof setTimeout> | null = null;
  private loadingSlowTimer: ReturnType<typeof setTimeout> | null = null;
  private notesSheetFilter: BookNotesFilter = 'all';
  private notesSheetScrollTop = 0;
  private lastClickedNoteId: string | null = null;
  private lastRelocatedSectionIndex: number | null = null;

  constructor(
    host: HTMLElement,
    book: BookRecord,
    callbacks: ReaderViewCallbacks,
    private initialJump?: { cfi?: string; sectionIndex?: number; searchQuery?: string }
  ) {
    this.host = host;
    this.book = { ...book };
    this.callbacks = callbacks;
    this.engine = new FoliateEngine({
      onRelocate: (info) => this.handleRelocate(info),
      onSelection: (sel) => this.handleSelection(sel),
      onDocLoad: (doc, index) => this.handleDocLoad(doc, index),
      onTapStage: (x, y) => this.handleStageTap(x, y),
    });
    this.qidian = new QidianOverlay(this.engine, {
      onSelectAnnotation: (ann) => this.openCommentDrawer(ann),
      onBadgeClick: (ann) => this.openCommentDrawer(ann),
      onOpenParagraphComment: (cfi, sectionIndex, text) =>
        this.openOrCreateParagraphComment(cfi, sectionIndex, text),
    });
    this.manga = new MangaController({
      isMangaMode: Boolean(book.isMangaMode),
      mangaRtl: Boolean(book.mangaRtl),
      mangaBleed: Boolean(book.mangaBleed),
    });
    this.pageCurl = new PageCurlEngine();
    this.readingTracker = new ReadingTracker();
  }

  public async mount(): Promise<void> {
    this.isClosed = false;
    this.settings = await getReaderSettings();
    this.annotations = await getAnnotationsByBook(this.book.id);
    if (this.isClosed) return;

    this.buildShell();
    this.applyAppThemeToShell();
    this.mountAbortCtrl?.abort();
    this.mountAbortCtrl = new AbortController();
    this.activeRangeFile?.abort();
    this.activeRangeFile = null;
    this.prewarmedIndices.clear();
    const loadStartedAt = Date.now();
    const sizeLabel = this.book.fileSize > 0 ? ` (${(this.book.fileSize / 1024 / 1024).toFixed(1)} MB)` : '';
    this.showLoadingOverlay(
      `正在准备打开${sizeLabel}…`,
      this.book.progress > 0.01 ? `将自动定位到上次进度 ${Math.round(this.book.progress * 100)}%` : '正在连接书籍资源…'
    );

    await this.engine.mount(this.viewportEl);
    if (this.isClosed) return;
    this.pageCurl.mount(this.stageEl);
    this.qidian.mount(this.stageEl);
    this.readingTracker.start(this.book.id);
    this.setupNativeSelectionMenuSuppression();
    this.bindDesktopNavigation();
    this.qidian.setTheme(this.settings.theme);
    this.qidian.setShowBadges(this.settings.showQidianBadges);
    this.qidian.setTapParagraphToComment(this.settings.tapParagraphToComment);
    this.qidian.setAnnotations(this.annotations);

    this.manga.attachTouchZoom(this.stageEl, this.viewportEl, (scale) => {
      this.updateZoomFab(scale, true);
      this.markZoomAchievementUsed(scale);
    });

    const loadOpts = {
      preferRange: true,
      signal: this.mountAbortCtrl.signal,
      onStage: (stage: 'range-ready' | 'downloading' | 'reading-local') => {
        if (this.isClosed) return;
        if (stage === 'range-ready') {
          const mb = this.book.fileSize > 0 ? `${(this.book.fileSize / 1024 / 1024).toFixed(1)} MB` : '大文件';
          this.setLoadingState(`已开启按需流式加载（${mb}，仅拉取当前页）`, '正在解析目录与定位进度…', null);
        } else if (stage === 'downloading') {
          this.setLoadingState('正在从手机端缓存书籍…', '首次加载需传输文件，请保持屏幕常亮', 0);
        } else {
          this.setLoadingState('正在读取本地书籍文件…', '', 0);
        }
      },
      onProgress: (loaded: number, total: number) => {
        if (this.isClosed) return;
        const prefix = isNativeAndroid() ? '正在读取本地文件…' : '正在从手机端下载…';
        this.updateLoadingProgress(loaded, total, loadStartedAt, prefix);
      },
    };

    try {
      const blob = await getBookBlob(this.book.id);
      if (this.isClosed) return;
      let file: File;
      try {
        file = await loadBookFile(this.book, blob, loadOpts);
      } catch (loadErr) {
        if (this.isClosed || (loadErr as Error)?.name === 'AbortError') {
          return;
        }
        const msg = (loadErr as Error)?.message || '';
        if (!isNativeAndroid() && isLanClientActive() && msg.includes('HTTP 404')) {
          this.setLoadingState('正在同步最新文件路径…', '', null);
          const synced = await pullStateFromPhone();
          if (this.isClosed) return;
          const refreshed = await getBook(this.book.id);
          if (synced && refreshed && refreshed.nativePath && refreshed.nativePath !== this.book.nativePath) {
            this.book = refreshed;
            file = await loadBookFile(this.book, blob, loadOpts);
          } else {
            throw loadErr;
          }
        } else {
          throw loadErr;
        }
      }
      if (this.isClosed) return;

      if (isRemoteRangeFile(file)) {
        this.activeRangeFile = file;
        const mb = `${(file.size / 1024 / 1024).toFixed(1)} MB`;
        this.setLoadingState(
          `已开启按需流式加载（${mb}，仅加载当前页）`,
          '正在解析目录并定位到上次阅读位置…',
          null
        );
      } else {
        const pctHint =
          this.book.progress > 0.01 ? `准备定位到 ${Math.round(this.book.progress * 100)}%` : '马上就绪…';
        this.setLoadingState('正在解析目录与排版…', pctHint, null);
      }

      await this.engine.openFile(file, this.book, this.settings);
      if (this.isClosed) return;

      this.qidian.reconnectView();
      this.manga.setView(this.engine.view);
      this.manga.setFixedLayout(this.engine.isFixedLayout());
      this.syncBottomHudButtons();
      if (this.book.isMangaMode) {
        this.manga.setConfig({
          isMangaMode: true,
          mangaRtl: Boolean(this.book.mangaRtl),
          mangaBleed: Boolean(this.book.mangaBleed),
        });
      }

      if (this.initialJump?.cfi) {
        const ok = await this.engine.goTo(this.initialJump.cfi);
        if (!ok && typeof this.initialJump.sectionIndex === 'number') {
          await this.engine.goTo(this.initialJump.sectionIndex);
        }
      } else if (typeof this.initialJump?.sectionIndex === 'number') {
        await this.engine.goTo(this.initialJump.sectionIndex);
      }
      if (this.isClosed) return;

      const shouldEnterMangaScroll =
        Boolean(this.book.mangaScroll) ||
        (this.settings.flow === 'scrolled' &&
          Boolean(this.book.isMangaMode) &&
          this.book.mangaScroll !== false);

      if (shouldEnterMangaScroll) {
        this.setLoadingState('正在加载当前漫画页面…', '周边页面会在阅读时自动缓冲', null);
        await this.enterMangaScrollMode(
          typeof this.initialJump?.sectionIndex === 'number'
            ? this.initialJump.sectionIndex
            : this.currentRelocate.index
        );
      } else if (this.isMediaBook()) {
        const savedZoom = readSavedMediaZoom('paged');
        if (Math.abs(savedZoom - 1) >= 0.03) {
          this.setMediaZoom(savedZoom, false, false);
        }
      }
      if (this.isClosed) return;

      this.hideLoadingOverlay();
      this.stageEl.focus({ preventScroll: true });
      this.maybeShowFirstReadGuide();

      this.milestoneTracker = new ReadingMilestoneTracker({
        bookId: this.book.id,
        isFinished: Boolean(this.book.isFinished),
        initialBookSeconds: this.book.readingSeconds || 0,
        initialFraction: this.currentRelocate.fraction || this.book.progress || 0,
        wordCount: this.book.wordCount || 0,
        isMangaMode: Boolean(this.book.isMangaMode),
        isPageBased:
          this.engine.isFixedLayout() || Boolean(this.book.isMangaMode) || Boolean(this.mangaScroll),
        sectionTotal: this.engine.getSectionCount(),
      });

      if (this.initialJump?.searchQuery) {
        const q = this.initialJump.searchQuery;
        const matches = await this.engine.searchFast(q);
        if (matches.length > 0) {
          let matchIdx = matches.findIndex(
            (m) =>
              (this.initialJump?.cfi && m.cfi === this.initialJump.cfi) ||
              (typeof this.initialJump?.sectionIndex === 'number' &&
                m.sectionIndex === this.initialJump.sectionIndex)
          );
          if (matchIdx < 0) matchIdx = 0;
          this.activateSearchStepper(q, matches, matchIdx);
        }
      }

      this.qidian.setAnnotations(this.annotations);
      this.updateFixedPageFab();
      void recordAchievementAction('bookOpened', {
        bookId: this.book.id,
        isDark: this.settings.theme === 'dark' || Boolean(this.book.mangaBleed),
      });
    } catch (e) {
      if (this.isClosed || (e as Error)?.name === 'AbortError') return;
      this.hideLoadingOverlay();
      this.viewportEl.style.display = '';
      this.viewportEl.innerHTML = `<div style="padding:48px 24px; text-align:center; color:#d4d4d8; display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%; box-sizing:border-box;">
        <div style="font-size:28px; margin-bottom:10px;">⚠️</div>
        <div style="font-weight:700; font-size:16px; margin-bottom:6px;">无法打开本书</div>
        <div style="font-size:13px; opacity:0.8; max-width:360px; line-height:1.5;">${escapeHtml((e as Error).message || '文件格式不受支持或已损坏')}</div>
        <div style="display:flex; gap:10px; margin-top:18px;">
          <button id="yj-err-retry" class="yj-pill-btn-primary">🔄 重试加载</button>
          <button id="yj-err-back" class="yj-small-btn">返回书架</button>
        </div>
      </div>`;
      this.viewportEl.querySelector('#yj-err-retry')?.addEventListener('click', () => {
        void (async () => {
          if (isLanClientActive()) {
            await pullStateFromPhone();
          }
          const latest = await getBook(this.book.id);
          if (latest) {
            this.book = latest;
          }
          if (!this.isClosed) {
            void this.mount();
          }
        })();
      });
      this.viewportEl.querySelector('#yj-err-back')?.addEventListener('click', () => this.close());
    }
  }

  private buildShell(): void {
    this.host.innerHTML = '';
    this.shellEl = document.createElement('div');
    this.shellEl.className = 'yj-reader-shell';

    this.topHudEl = document.createElement('div');
    this.topHudEl.className = 'yj-hud-top hidden';
    this.topHudEl.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
        <button id="yj-rd-back" class="yj-icon-btn">← 返回</button>
        <div style="font-weight:700; font-size:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(this.book.title)}</div>
      </div>
      <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
        <button id="yj-rd-finish" class="yj-icon-btn ${this.book.isFinished ? 'active' : ''}" title="标记读完">${this.book.isFinished ? '✓ 已读完' : '读完'}</button>
        <button id="yj-rd-search" class="yj-icon-btn" title="书内搜索">🔍</button>
        <button id="yj-rd-para-mode" class="yj-icon-btn ${this.settings.showQidianBadges ? 'active' : ''}" title="显示/隐藏段尾本章说气泡">段评</button>
      </div>
    `;

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'yj-reader-stage';
    this.stageEl.tabIndex = -1;
    this.stageEl.style.outline = 'none';

    this.viewportEl = document.createElement('div');
    this.viewportEl.className = 'yj-reader-viewport';
    this.stageEl.appendChild(this.viewportEl);

    this.statusStripEl = document.createElement('div');
    this.statusStripEl.className = 'yj-reader-status-strip';
    this.statusStripEl.innerHTML = `<span id="yj-st-chapter">${escapeHtml(this.book.title)}</span><span id="yj-st-pct">0%</span>`;
    this.stageEl.appendChild(this.statusStripEl);

    if (!isNativeAndroid()) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'yj-pc-toc-toggle';
      toggleBtn.setAttribute('aria-label', '展开或收起目录');
      toggleBtn.title = '目录 (快捷键 T)';
      toggleBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg><span>目录</span>`;
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.togglePcTocSidebar();
      });
      this.stageEl.appendChild(toggleBtn);
      this.pcTocToggleEl = toggleBtn;

      const stChapterEl = this.statusStripEl.querySelector<HTMLElement>('#yj-st-chapter');
      if (stChapterEl) {
        stChapterEl.classList.add('yj-st-chapter-pc');
        stChapterEl.title = '点击展开/收起目录 (快捷键 T)';
        stChapterEl.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.isPcTocSidebarMode()) {
            this.togglePcTocSidebar();
          }
        });
      }
    }

    this.bottomHudEl = document.createElement('div');
    this.bottomHudEl.className = 'yj-hud-bottom hidden';
    this.bottomHudEl.innerHTML = `
      <div class="yj-hud-progress-meta">
        <span id="yj-rd-progress-chapter" class="yj-hud-progress-chapter">${escapeHtml(this.book.title)}</span>
        <span id="yj-rd-progress-readout" class="yj-hud-progress-readout">0%</span>
      </div>
      <div style="display:flex; align-items:center; gap:10px; padding:0 6px;">
        <button id="yj-rd-prev-sec" class="yj-small-btn">上一章</button>
        <input id="yj-rd-progress-slider" type="range" min="0" max="1000" value="0" style="flex:1; accent-color:var(--yj-primary);" />
        <button id="yj-rd-next-sec" class="yj-small-btn">下一章</button>
      </div>
      <div class="yj-hud-actions">
        <button id="yj-rd-toc" class="yj-hud-btn" aria-label="目录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>
          <span>目录</span>
        </button>
        <button id="yj-rd-notes" class="yj-hud-btn" aria-label="笔记">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
          <span>笔记</span>
        </button>
        <button id="yj-rd-manga" class="yj-hud-btn ${this.book.isMangaMode ? 'active' : ''}" style="display:${this.shouldShowMangaButton() ? '' : 'none'};" aria-label="漫画版式">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
          <span>漫画版式</span>
        </button>
        <button id="yj-rd-theme-toggle" class="yj-hud-btn" aria-label="切换日间或夜间">
          ${this.getThemeToggleInnerHtml()}
        </button>
        <button id="yj-rd-settings" class="yj-hud-btn" aria-label="排版设置">
          <span style="font-size:18px;font-weight:500;line-height:20px;height:20px;">A</span>
          <span>排版</span>
        </button>
      </div>
    `;

    this.shellEl.appendChild(this.topHudEl);
    this.shellEl.appendChild(this.stageEl);
    this.shellEl.appendChild(this.bottomHudEl);
    this.host.appendChild(this.shellEl);

    // Attach stage touch drag / interactive 3D page-curl & non-curl swipe fallback
    this.bindStageTouchGestures();

    // Margin tap fallback: clicking dark margins or scaled outer areas still toggles HUD
    let stageTapStart: { x: number; y: number; t: number; pointerId: number } | null = null;
    this.stageEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) {
        stageTapStart = null;
        return;
      }
      const target = e.target as Element | null;
      if (
        target &&
        (target.closest('.yj-zoom-bar, .yj-page-comment-fab, .yj-spread-fab, .yj-search-stepper, .yj-manga-scroll-host, .yj-reader-status-strip, .yj-toc-sidebar, .yj-pc-toc-toggle, button, input, a'))
      ) {
        stageTapStart = null;
        return;
      }
      stageTapStart = { x: e.clientX, y: e.clientY, t: Date.now(), pointerId: e.pointerId };
    });
    this.stageEl.addEventListener('pointerup', (e: PointerEvent) => {
      if (!stageTapStart || e.pointerId !== stageTapStart.pointerId) {
        stageTapStart = null;
        return;
      }
      const dx = Math.abs(e.clientX - stageTapStart.x);
      const dy = Math.abs(e.clientY - stageTapStart.y);
      const dt = Date.now() - stageTapStart.t;
      stageTapStart = null;
      if (dx > 8 || dy > 8 || dt > 450) return;

      setTimeout(() => {
        if (this.isClosed || this.sheetBackdropEl || this.spreadModal) return;
        this.handleStageTap(e.clientX, e.clientY);
      }, 60);
    });

    // HUD buttons
    this.topHudEl.querySelector('#yj-rd-back')?.addEventListener('click', () => this.close());
    this.topHudEl.querySelector('#yj-rd-finish')?.addEventListener('click', () => void this.toggleFinishedState());
    this.topHudEl.querySelector('#yj-rd-search')?.addEventListener('click', () => this.openSearchSheet());
    this.topHudEl.querySelector('#yj-rd-para-mode')?.addEventListener('click', async (e) => {
      this.settings.showQidianBadges = !this.settings.showQidianBadges;
      (e.currentTarget as HTMLElement).classList.toggle('active', this.settings.showQidianBadges);
      this.qidian.setShowBadges(this.settings.showQidianBadges);
      await saveReaderSettings(this.settings);
    });

    const slider = this.bottomHudEl.querySelector('#yj-rd-progress-slider') as HTMLInputElement | null;
    if (slider) {
      slider.addEventListener('pointerdown', () => {
        this.isDraggingProgressSlider = true;
      });
      slider.addEventListener('touchstart', () => {
        this.isDraggingProgressSlider = true;
      }, { passive: true });
      slider.addEventListener('pointerup', () => {
        this.isDraggingProgressSlider = false;
      });
      slider.addEventListener('pointercancel', () => {
        this.isDraggingProgressSlider = false;
      });
      slider.addEventListener('input', () => {
        this.isDraggingProgressSlider = true;
        this.updateProgressHudDisplay(this.currentRelocate, Number(slider.value) / 1000);
      });
      slider.addEventListener('change', () => {
        this.isDraggingProgressSlider = false;
        this.milestoneTracker?.markNonSequentialJump();
        const frac = Number(slider.value) / 1000;
        if (this.mangaScroll) {
          this.mangaScroll.goToFraction(frac);
        } else {
          void this.engine.goToFraction(frac);
        }
      });
    }

    this.bottomHudEl.querySelector('#yj-rd-prev-sec')?.addEventListener('click', () => {
      this.milestoneTracker?.markNonSequentialJump();
      const target = Math.max(0, this.currentRelocate.index - 1);
      if (this.mangaScroll) {
        this.mangaScroll.goTo(target);
      } else {
        void this.engine.goTo(target);
      }
    });
    this.bottomHudEl.querySelector('#yj-rd-next-sec')?.addEventListener('click', () => {
      this.milestoneTracker?.markNonSequentialJump();
      const max = Math.max(0, this.engine.getSectionCount() - 1);
      const target = Math.min(max, this.currentRelocate.index + 1);
      if (this.mangaScroll) {
        this.mangaScroll.goTo(target);
      } else {
        void this.engine.goTo(target);
      }
    });

    this.bottomHudEl.querySelector('#yj-rd-toc')?.addEventListener('click', () => {
      if (this.isPcTocSidebarMode()) {
        this.togglePcTocSidebar();
      } else {
        this.openTocSheet();
      }
    });
    this.bottomHudEl.querySelector('#yj-rd-notes')?.addEventListener('click', () => this.openNotesSheet());
    this.bottomHudEl.querySelector('#yj-rd-manga')?.addEventListener('click', () => this.openMangaSheet());
    this.bottomHudEl.querySelector('#yj-rd-settings')?.addEventListener('click', () => this.openSettingsSheet());
    this.bottomHudEl.querySelector('#yj-rd-theme-toggle')?.addEventListener('click', async () => {
      this.settings.theme = this.settings.theme === 'dark' ? 'light' : 'dark';
      await this.applyAndPersistSettings();
      if (this.settings.theme === 'dark') {
        void recordAchievementAction('darkModeUsed');
      }
      this.syncBottomHudButtons();
    });
  }

  private getThemeToggleInnerHtml(): string {
    if (this.settings.theme === 'dark') {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.07" y2="4.93"/></svg><span>日间</span>`;
    }
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><span>夜间</span>`;
  }

  private shouldShowMangaButton(): boolean {
    return Boolean(
      this.mangaScroll ||
        this.book.isMangaMode ||
        this.book.format === 'pdf' ||
        this.book.format === 'cbz' ||
        this.engine.isFixedLayout()
    );
  }

  private syncBottomHudButtons(): void {
    const mangaBtn = this.bottomHudEl?.querySelector<HTMLElement>('#yj-rd-manga');
    if (mangaBtn) {
      mangaBtn.style.display = this.shouldShowMangaButton() ? '' : 'none';
      mangaBtn.classList.toggle('active', Boolean(this.book.isMangaMode));
    }
    const themeBtn = this.bottomHudEl?.querySelector<HTMLElement>('#yj-rd-theme-toggle');
    if (themeBtn) {
      themeBtn.innerHTML = this.getThemeToggleInnerHtml();
    }
    const tocBtn = this.bottomHudEl?.querySelector<HTMLElement>('#yj-rd-toc');
    if (tocBtn) {
      tocBtn.classList.toggle('active', this.pcTocOpen && this.isPcTocSidebarMode());
    }
  }

  private applyAppThemeToShell(): void {
    const bgMap: Record<ReaderSettings['theme'], string> = {
      light: '#ffffff',
      sepia: '#f4ecd8',
      mist: '#e3ece6',
      dark: '#141416',
    };
    const fgMap: Record<ReaderSettings['theme'], string> = {
      light: '#1c1c1e',
      sepia: '#3b2e1e',
      mist: '#243028',
      dark: '#d4d4d8',
    };
    const isBleed = Boolean(this.book.isMangaMode && this.book.mangaBleed);
    this.shellEl.style.background = isBleed ? '#0d0d0f' : bgMap[this.settings.theme];
    this.shellEl.style.color = isBleed ? '#e4e4e7' : fgMap[this.settings.theme];
    this.shellEl.dataset.readerTheme = isBleed ? 'dark' : this.settings.theme;
    this.statusStripEl?.classList.toggle('is-bleed', isBleed);
  }

  private handleDocLoad(doc: Document, index?: number): void {
    if (this.activeCurl && this.activeCurl.sourceDoc !== doc) {
      void this.finalizeActiveCurl(true, 0.35);
    }
    this.manga.attachDocument(doc);
    this.pageCurl.precacheDocumentSvg(doc);
    this.attachCurlTouchToDoc(doc);
    const docCtrl = this.docCurlAborts.get(doc);
    if (docCtrl) {
      doc.addEventListener('keydown', (e) => this.handleReaderKeydown(e), {
        capture: true,
        signal: docCtrl.signal,
      });
      doc.addEventListener('wheel', (e) => this.handleReaderWheel(e), {
        passive: false,
        signal: docCtrl.signal,
      });
      this.attachScrolledTouchOverscroll(doc, docCtrl.signal);
    }
    if (this.book.isMangaMode && this.book.mangaBleed) {
      this.manga.applyBleedCss(doc, this.engine.isFixedLayout());
    }
    this.refreshScrolledChapterNav(doc, index);
    this.engine.expandView();
  }

  private refreshScrolledChapterNav(doc?: Document, sectionIndex?: number): void {
    const active = this.engine.getActiveDocument();
    const targetDoc = doc ?? active?.doc;
    if (!targetDoc) return;

    const resolvedIndex =
      typeof sectionIndex === 'number'
        ? sectionIndex
        : active?.index ?? this.currentRelocate.index ?? 0;

    const enabled =
      this.settings.flow === 'scrolled' &&
      !this.engine.isFixedLayout() &&
      !this.mangaScroll;

    const edge = this.engine.getScrollEdgeInfo();
    const total = this.engine.getSectionCount();
    const prevIndex = edge.scrolled ? edge.prevIndex : resolvedIndex > 0 ? resolvedIndex - 1 : null;
    const nextIndex = edge.scrolled
      ? edge.nextIndex
      : total > 0 && resolvedIndex + 1 < total
        ? resolvedIndex + 1
        : null;

    syncScrolledChapterNavInDoc(targetDoc, {
      enabled,
      hasPrevSection: prevIndex != null,
      hasNextSection: nextIndex != null,
      prevTitle: prevIndex != null ? this.engine.getSectionLabel(prevIndex) : '',
      nextTitle: nextIndex != null ? this.engine.getSectionLabel(nextIndex) : '',
      isFinished: Boolean(this.book.isFinished),
      onPrevSection: () => void this.navigateScrolledSection('prev'),
      onNextSection: () => void this.navigateScrolledSection('next'),
      onFinishBook: () => void this.toggleFinishedState(true),
    });

    this.engine.expandView();
    requestAnimationFrame(() => this.engine.expandView());
  }

  private clearScrolledNavArmed(): void {
    if (this.scrolledArmResetTimer) {
      clearTimeout(this.scrolledArmResetTimer);
      this.scrolledArmResetTimer = null;
    }
    const activeDoc = this.engine.getActiveDocument()?.doc;
    setScrolledNavArmed(activeDoc, null);
  }

  private armScrolledNavVisual(
    doc: Document | null | undefined,
    dir: OverscrollDirection,
    customText?: string,
    autoClearMs = 1500
  ): void {
    setScrolledNavArmed(doc, dir, customText);
    if (this.scrolledArmResetTimer) {
      clearTimeout(this.scrolledArmResetTimer);
      this.scrolledArmResetTimer = null;
    }
    if (autoClearMs > 0) {
      this.scrolledArmResetTimer = setTimeout(() => {
        this.scrolledArmResetTimer = null;
        setScrolledNavArmed(doc, null);
      }, autoClearMs);
    }
  }

  private showScrolledToast(message: string): void {
    if (!this.stageEl) return;
    if (this.scrolledToastTimer) {
      clearTimeout(this.scrolledToastTimer);
      this.scrolledToastTimer = null;
    }
    this.scrolledToastEl?.remove();
    const toast = document.createElement('div');
    toast.style.cssText =
      'position:absolute; bottom:calc(36px + env(safe-area-inset-bottom)); left:50%; transform:translateX(-50%); z-index:44; background:rgba(24,24,27,0.88); color:#fff; padding:6px 14px; border-radius:999px; font-size:12px; pointer-events:none; box-shadow:0 4px 14px rgba(0,0,0,0.22); white-space:nowrap; max-width:86%; overflow:hidden; text-overflow:ellipsis;';
    toast.textContent = message;
    this.stageEl.appendChild(toast);
    this.scrolledToastEl = toast;
    this.scrolledToastTimer = setTimeout(() => {
      this.scrolledToastTimer = null;
      toast.remove();
      if (this.scrolledToastEl === toast) {
        this.scrolledToastEl = null;
      }
    }, 1500);
  }

  private async navigateScrolledSection(dir: OverscrollDirection): Promise<void> {
    if (this.scrolledNavPending) return;
    this.scrolledNavPending = true;
    this.scrolledOverscroll.markSectionChanged();
    this.clearScrolledNavArmed();
    this.readingTracker.notifyActivity();

    try {
      const edge = this.engine.getScrollEdgeInfo();
      const targetIndex = dir === 'next' ? edge.nextIndex : edge.prevIndex;
      const moved =
        dir === 'next' ? await this.engine.nextSection() : await this.engine.prevSectionAtEnd();
      if (moved) {
        const label =
          typeof targetIndex === 'number' ? this.engine.getSectionLabel(targetIndex) : '';
        this.showScrolledToast(
          dir === 'next'
            ? label
              ? `已进入下一章 · ${label}`
              : '已进入下一章'
            : label
              ? `已返回上一章 · ${label}`
              : '已返回上一章'
        );
      }
    } finally {
      this.scrolledNavPending = false;
    }
  }

  private attachScrolledTouchOverscroll(doc: Document, signal: AbortSignal): void {
    let candidate: OverscrollDirection | null = null;
    let startY = 0;
    let startX = 0;
    let maxPull = 0;
    let cancelled = false;

    const resetTouch = () => {
      candidate = null;
      maxPull = 0;
      cancelled = false;
      this.clearScrolledNavArmed();
    };

    doc.addEventListener(
      'touchstart',
      (rawEvent: Event) => {
        const e = rawEvent as TouchEvent;
        if (
          e.touches.length !== 1 ||
          this.settings.flow !== 'scrolled' ||
          this.mangaScroll ||
          this.engine.isFixedLayout() ||
          this.manga.isZoomed()
        ) {
          candidate = null;
          return;
        }
        const edge = this.engine.getScrollEdgeInfo();
        if (!edge.scrolled) {
          candidate = null;
          return;
        }
        if (edge.atBottom && edge.hasNextSection) {
          candidate = 'next';
        } else if (edge.atTop && edge.hasPrevSection) {
          candidate = 'prev';
        } else {
          candidate = null;
          return;
        }
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        maxPull = 0;
        cancelled = false;
      },
      { passive: true, signal }
    );

    doc.addEventListener(
      'touchmove',
      (rawEvent: Event) => {
        if (!candidate || cancelled) return;
        const e = rawEvent as TouchEvent;
        if (e.touches.length !== 1) {
          resetTouch();
          return;
        }
        const dx = Math.abs(e.touches[0].clientX - startX);
        const pull =
          candidate === 'next' ? startY - e.touches[0].clientY : e.touches[0].clientY - startY;
        if (dx > 40 && dx > Math.abs(pull)) {
          cancelled = true;
          this.clearScrolledNavArmed();
          return;
        }
        if (pull > maxPull) maxPull = pull;
        if (pull >= 36) {
          const ready = pull >= 72;
          const hintText =
            candidate === 'next'
              ? ready
                ? '松开立即进入下一章 ↑'
                : '继续上拉进入下一章 ↑'
              : ready
                ? '松开返回上一章 ↓'
                : '继续下拉返回上一章 ↓';
          this.armScrolledNavVisual(doc, candidate, hintText, 0);
        } else {
          this.clearScrolledNavArmed();
        }
      },
      { passive: true, signal }
    );

    doc.addEventListener(
      'touchend',
      () => {
        if (!candidate || cancelled) {
          resetTouch();
          return;
        }
        const dir = candidate;
        const pulledEnough = maxPull >= 72;
        resetTouch();
        if (!pulledEnough) return;
        const edge = this.engine.getScrollEdgeInfo();
        const stillAtEdge =
          edge.scrolled &&
          ((dir === 'next' && edge.atBottom && edge.hasNextSection) ||
            (dir === 'prev' && edge.atTop && edge.hasPrevSection));
        if (stillAtEdge) {
          void this.navigateScrolledSection(dir);
        }
      },
      { passive: true, signal }
    );

    doc.addEventListener('touchcancel', resetTouch, { passive: true, signal });
  }

  private isMediaBook(): boolean {
    return Boolean(this.mangaScroll || this.book.isMangaMode || this.engine.isFixedLayout());
  }

  private getCurrentMediaZoom(): number {
    if (this.mangaScroll) {
      return this.manga.isZoomed() ? this.manga.getScale() : this.mangaScroll.getZoomScale();
    }
    return this.manga.getScale();
  }

  private markZoomAchievementUsed(scale: number): void {
    if (!this.zoomAchievementRecorded && Math.abs(scale - 1) > 0.05) {
      this.zoomAchievementRecorded = true;
      void recordAchievementAction('zoomUsed');
    }
  }

  private setMediaZoom(nextScale: number, persist = true, showBar = true): number {
    const clamped = Math.max(0.4, Math.min(2.5, Number.isFinite(nextScale) ? nextScale : 1));
    const snapped = Math.abs(clamped - 1) < 0.03 ? 1 : Number(clamped.toFixed(2));
    let applied = snapped;

    if (this.mangaScroll) {
      if (this.manga.getScale() !== 1) {
        this.manga.resetZoom(false);
      }
      applied = this.mangaScroll.setZoomScale(snapped);
    } else {
      applied = this.manga.setScale(snapped, false);
    }

    if (persist) {
      saveMediaZoom(this.mangaScroll ? 'scroll' : 'paged', applied);
    }
    this.updateZoomFab(applied, showBar);
    if (showBar) {
      this.markZoomAchievementUsed(applied);
    }
    const sheetPctEl = document.getElementById('yj-m-zoom-pct');
    if (sheetPctEl) {
      sheetPctEl.textContent = `${Math.round(applied * 100)}%`;
    }
    return applied;
  }

  private adjustMediaZoom(delta: number): void {
    const next = this.getCurrentMediaZoom() + delta;
    this.setMediaZoom(next, true);
  }

  private resetMediaZoom(): void {
    this.setMediaZoom(1, true);
  }

  private bindDesktopNavigation(): void {
    this.desktopInputAbort?.abort();
    const ctrl = new AbortController();
    this.desktopInputAbort = ctrl;
    window.addEventListener('keydown', (e) => this.handleReaderKeydown(e), {
      capture: true,
      signal: ctrl.signal,
    });
    window.addEventListener('wheel', (e) => this.handleReaderWheel(e), {
      passive: false,
      capture: true,
      signal: ctrl.signal,
    });
    window.addEventListener('resize', () => this.handlePcViewportResize(), {
      signal: ctrl.signal,
    });
  }

  private isPcTocSidebarMode(): boolean {
    return !isNativeAndroid() && window.innerWidth >= 900;
  }

  private handlePcViewportResize(): void {
    if (this.pcTocOpen && !this.isPcTocSidebarMode()) {
      this.togglePcTocSidebar(false);
    }
  }

  private handleReaderKeydown(e: KeyboardEvent): void {
    this.readingTracker.notifyActivity();
    const active = document.activeElement as HTMLElement | null;
    const evtTarget = e.target as HTMLElement | null;
    const isTyping = [active, evtTarget].some(
      (el) =>
        el &&
        (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
    );
    if (isTyping) return;

    if ((e.ctrlKey || e.metaKey) && !this.sheetBackdropEl && !this.spreadModal && this.isMediaBook()) {
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        this.adjustMediaZoom(0.1);
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        this.adjustMediaZoom(-0.1);
        return;
      }
      if (e.key === '0') {
        e.preventDefault();
        this.resetMediaZoom();
        return;
      }
    }

    if (
      !isNativeAndroid() &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      (e.key === 't' || e.key === 'T') &&
      !this.sheetBackdropEl &&
      !this.spreadModal &&
      this.isPcTocSidebarMode()
    ) {
      e.preventDefault();
      this.togglePcTocSidebar();
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (!this.hasOpenOverlay()) {
        this.toggleHud(!this.hudVisible);
      }
      return;
    }

    if (this.sheetBackdropEl || this.spreadModal) return;

    const rtl = Boolean(this.book.isMangaMode && this.book.mangaRtl);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') {
      e.preventDefault();
      void this.turnPageWithAnimation(rtl ? 'prev' : 'next');
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
      e.preventDefault();
      void this.turnPageWithAnimation(rtl ? 'next' : 'prev');
    }
  }

  private handleReaderWheel(e: WheelEvent): void {
    const targetEl = e.target as Element | null;
    if (targetEl?.closest?.('.yj-toc-sidebar')) return;

    if ((e.ctrlKey || e.metaKey) && !this.sheetBackdropEl && !this.spreadModal && this.isMediaBook()) {
      e.preventDefault();
      const step =
        Math.abs(e.deltaY) >= 40
          ? e.deltaY < 0
            ? 0.1
            : -0.1
          : Math.max(-0.08, Math.min(0.08, -e.deltaY * 0.005));
      if (step !== 0) {
        this.adjustMediaZoom(step);
      }
      return;
    }

    if (
      this.mangaScroll ||
      this.sheetBackdropEl ||
      this.spreadModal ||
      e.ctrlKey ||
      e.metaKey
    ) {
      return;
    }

    if (this.settings.flow === 'scrolled' && !this.engine.isFixedLayout()) {
      const edge = this.engine.getScrollEdgeInfo();
      if (!edge.scrolled) return;

      const now = Date.now();
      const activeDoc = this.engine.getActiveDocument()?.doc;

      if (e.deltaY > 0 && edge.atBottom && edge.hasNextSection) {
        const action = this.scrolledOverscroll.onWheelAtEdge('next', Math.abs(e.deltaY), now);
        if (action === 'arm') {
          this.armScrolledNavVisual(activeDoc, 'next');
        } else if (action === 'trigger') {
          e.preventDefault();
          this.clearScrolledNavArmed();
          void this.navigateScrolledSection('next');
        }
        return;
      }

      if (e.deltaY < 0 && edge.atTop && edge.hasPrevSection) {
        const action = this.scrolledOverscroll.onWheelAtEdge('prev', Math.abs(e.deltaY), now);
        if (action === 'arm') {
          this.armScrolledNavVisual(activeDoc, 'prev');
        } else if (action === 'trigger') {
          e.preventDefault();
          this.clearScrolledNavArmed();
          void this.navigateScrolledSection('prev');
        }
        return;
      }

      if (Math.abs(e.deltaY) >= 4) {
        this.scrolledOverscroll.noteNormalScroll(now);
        this.clearScrolledNavArmed();
        this.readingTracker.notifyActivity();
      }
      return;
    }

    if (
      this.settings.flow !== 'paginated' ||
      Math.abs(e.deltaY) < 20
    ) {
      return;
    }
    e.preventDefault();
    const now = Date.now();
    if (now - this.lastWheelTurnAt < 260) return;
    this.lastWheelTurnAt = now;
    this.readingTracker.notifyActivity();

    const rtl = Boolean(this.book.isMangaMode && this.book.mangaRtl);
    if (e.deltaY > 0) {
      void this.turnPageWithAnimation(rtl ? 'prev' : 'next');
    } else {
      void this.turnPageWithAnimation(rtl ? 'next' : 'prev');
    }
  }

  private buildProgressInput(info: RelocateInfo): ProgressDisplayInput {
    const isPageBased =
      this.engine.isFixedLayout() || Boolean(this.book.isMangaMode) || Boolean(this.mangaScroll);
    return {
      fraction: info.fraction || 0,
      sectionIndex: info.index || 0,
      sectionTotal: info.sectionTotal ?? this.engine.getSectionCount(),
      isPageBased,
      locationCurrent: info.locationCurrent,
      locationTotal: info.locationTotal,
    };
  }

  private updateProgressHudDisplay(info: RelocateInfo, previewFraction?: number): void {
    const input = this.buildProgressInput(info);
    const display =
      previewFraction !== undefined
        ? previewProgressAtFraction(input, previewFraction)
        : formatProgressDisplay(input);

    const hudChapterEl = this.bottomHudEl.querySelector('#yj-rd-progress-chapter');
    const hudReadoutEl = this.bottomHudEl.querySelector('#yj-rd-progress-readout');
    if (hudChapterEl) hudChapterEl.textContent = info.chapterTitle || this.book.title;
    if (hudReadoutEl) hudReadoutEl.textContent = display.fullText;

    const prevSecBtn = this.bottomHudEl.querySelector('#yj-rd-prev-sec');
    const nextSecBtn = this.bottomHudEl.querySelector('#yj-rd-next-sec');
    if (prevSecBtn) prevSecBtn.textContent = input.isPageBased ? '上一页' : '上一章';
    if (nextSecBtn) nextSecBtn.textContent = input.isPageBased ? '下一页' : '下一章';
  }

  private handleRelocate(info: RelocateInfo): void {
    if (this.lastRelocatedSectionIndex !== null && this.lastRelocatedSectionIndex !== info.index) {
      this.scrolledOverscroll.markSectionChanged();
      this.clearScrolledNavArmed();
    }
    this.lastRelocatedSectionIndex = info.index;
    this.currentRelocate = info;
    this.readingTracker.notifyActivity();
    const input = this.buildProgressInput(info);
    const display = formatProgressDisplay(input);
    const chEl = this.statusStripEl.querySelector('#yj-st-chapter');
    const pctEl = this.statusStripEl.querySelector('#yj-st-pct');
    if (chEl) chEl.textContent = info.chapterTitle || this.book.title;
    const pageCommentCount = input.isPageBased ? this.qidian.getFixedPageComments(info.index) : 0;
    if (pctEl) {
      pctEl.textContent =
        pageCommentCount > 0 ? `💬 ${pageCommentCount} · ${display.fullText}` : display.fullText;
    }

    if (!this.isDraggingProgressSlider) {
      const slider = this.bottomHudEl.querySelector('#yj-rd-progress-slider') as HTMLInputElement | null;
      if (slider) slider.value = String(Math.round((info.fraction || 0) * 1000));
      this.updateProgressHudDisplay(info);
    }

    if (this.pcTocOpen) {
      this.syncPcTocSidebarActive(false);
    }

    this.updateFixedPageFab();

    if (this.activeRangeFile && this.isMediaBook() && !this.mangaScroll) {
      const nextIdx = info.index + 1;
      const sections = (this.engine.view?.book as FoliateBookLike | undefined)?.sections;
      if (sections && nextIdx >= 0 && nextIdx < sections.length && !this.prewarmedIndices.has(nextIdx)) {
        this.prewarmedIndices.add(nextIdx);
        void sections[nextIdx]?.load?.().catch(() => {});
      }
    }

    if ((info.fraction || 0) >= 0.98 && !this.book.isFinished && !this.finishPromptShown) {
      this.finishPromptShown = true;
      this.showFinishPromptBanner();
    }

    const milestoneHit = this.milestoneTracker?.onRelocate({
      fraction: info.fraction || 0,
      activeSessionSeconds: this.readingTracker.getSessionActiveSeconds(),
      sectionTotal: input.sectionTotal,
    });
    if (milestoneHit) {
      this.showMilestoneEtaBanner(milestoneHit.milestone, milestoneHit.remainingLabel);
    }

    if (this.saveProgressTimer) clearTimeout(this.saveProgressTimer);
    this.saveProgressTimer = setTimeout(() => {
      void (async () => {
        const latest = await getBook(this.book.id);
        const merged: BookRecord = {
          ...(latest ?? this.book),
          ...this.book,
          readingSeconds: latest?.readingSeconds ?? this.book.readingSeconds ?? 0,
          progress: info.fraction || 0,
          lastLocation: info.cfi || String(info.fraction || 0),
          lastReadAt: Date.now(),
        };
        this.book = merged;
        await saveBook(merged);
        this.callbacks.onBookUpdated?.(merged);
      })();
    }, 350);
  }

  private async toggleFinishedState(forceFinished?: boolean): Promise<void> {
    const next = forceFinished !== undefined ? forceFinished : !this.book.isFinished;
    const latest = await getBook(this.book.id);
    const merged: BookRecord = {
      ...(latest ?? this.book),
      ...this.book,
      readingSeconds: latest?.readingSeconds ?? this.book.readingSeconds ?? 0,
      isFinished: next,
      finishedAt: next ? (this.book.finishedAt ?? Date.now()) : undefined,
      progress: next ? Math.max(this.book.progress || 0, 1) : this.book.progress,
    };
    this.book = merged;
    await saveBook(merged);
    this.callbacks.onBookUpdated?.(merged);

    const btn = this.topHudEl.querySelector('#yj-rd-finish');
    if (btn) {
      btn.classList.toggle('active', next);
      btn.textContent = next ? '✓ 已读完' : '读完';
    }
    this.finishBannerEl?.remove();
    this.finishBannerEl = null;
    this.clearMilestoneEtaBanner();
    this.milestoneTracker?.setFinished(next);
    if (next) {
      this.clearMilestoneEtaBanner();
    }
    this.refreshScrolledChapterNav();
    if (next) {
      void syncAndCheckAchievements();
    }
  }

  private clearMilestoneEtaBanner(): void {
    if (this.milestoneBannerTimer) {
      clearTimeout(this.milestoneBannerTimer);
      this.milestoneBannerTimer = null;
    }
    this.milestoneBannerEl?.remove();
    this.milestoneBannerEl = null;
  }

  private showMilestoneEtaBanner(milestone: MilestoneThreshold, remainingLabel: string): void {
    if (this.finishBannerEl) return;
    this.clearMilestoneEtaBanner();

    const message =
      milestone === 50
        ? `📖 已读过半 · 按当前速度，预计还需 ${remainingLabel} 读完`
        : `✨ 已读 80% · 即将收尾，预计还需 ${remainingLabel} 读完`;

    const banner = document.createElement('div');
    banner.style.cssText =
      'position:absolute; top:calc(16px + env(safe-area-inset-top)); left:50%; transform:translateX(-50%); z-index:44; background:rgba(24,24,27,0.92); color:#fff; padding:8px 14px; border-radius:999px; display:flex; align-items:center; gap:10px; font-size:12px; box-shadow:0 6px 18px rgba(0,0,0,0.28); white-space:nowrap; max-width:calc(100% - 28px); transition:opacity 240ms ease;';
    banner.innerHTML = `
      <span style="overflow:hidden; text-overflow:ellipsis;">${escapeHtml(message)}</span>
      <button id="yj-eta-dismiss-btn" aria-label="关闭提醒" style="background:none; color:#a1a1aa; border:none; font-size:14px; cursor:pointer; padding:0 2px; flex-shrink:0;">✕</button>
    `;
    banner.querySelector('#yj-eta-dismiss-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.clearMilestoneEtaBanner();
    });
    this.stageEl.appendChild(banner);
    this.milestoneBannerEl = banner;
    this.milestoneBannerTimer = setTimeout(() => {
      if (this.milestoneBannerEl !== banner) return;
      banner.style.opacity = '0';
      this.milestoneBannerTimer = setTimeout(() => {
        if (this.milestoneBannerEl === banner) {
          this.clearMilestoneEtaBanner();
        }
      }, 260);
    }, 6500);
  }

  private showFinishPromptBanner(): void {
    if (this.finishBannerEl) return;
    const banner = document.createElement('div');
    banner.style.cssText =
      'position:absolute; top:calc(16px + env(safe-area-inset-top)); left:50%; transform:translateX(-50%); z-index:45; background:rgba(24,24,27,0.92); color:#fff; padding:8px 14px; border-radius:999px; display:flex; align-items:center; gap:10px; font-size:12px; box-shadow:0 6px 18px rgba(0,0,0,0.28); white-space:nowrap;';
    banner.innerHTML = `
      <span>🎉 已读至全书末尾</span>
      <button id="yj-banner-finish-btn" style="background:#F5A623; color:#fff; border:none; border-radius:999px; padding:4px 10px; font-size:12px; font-weight:700; cursor:pointer;">标记为已读完</button>
      <button id="yj-banner-dismiss-btn" style="background:none; color:#a1a1aa; border:none; font-size:14px; cursor:pointer;">✕</button>
    `;
    banner.querySelector('#yj-banner-finish-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.toggleFinishedState(true);
    });
    banner.querySelector('#yj-banner-dismiss-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      banner.remove();
      this.finishBannerEl = null;
    });
    this.stageEl.appendChild(banner);
    this.finishBannerEl = banner;
  }

  private handleStageTap(clientX: number, _clientY: number): void {
    const now = Date.now();
    if (now - this.lastStageTapAt < 160) return;
    this.lastStageTapAt = now;

    this.readingTracker.notifyActivity();
    if (
      this.isCurling &&
      !this.activeCurl &&
      this.curlLockedAt > 0 &&
      now - this.curlLockedAt > 1500
    ) {
      this.forceResetCurl();
    }
    if (this.isCurling) return;
    if (this.currentSelection) {
      this.engine.clearSelection();
      this.hideSelectionPill();
      return;
    }

    if (this.manga.isZoomed()) {
      this.toggleHud(!this.hudVisible);
      return;
    }

    const w = this.stageEl.clientWidth || window.innerWidth;
    const ratio = clientX / Math.max(1, w);

    if (this.settings.flow === 'paginated' && !this.mangaScroll) {
      const rtl = Boolean(this.book.isMangaMode && this.book.mangaRtl);
      if (ratio < 0.28) {
        if (this.hudVisible) this.toggleHud(false);
        void this.turnPageWithAnimation(rtl ? 'next' : 'prev');
        return;
      }
      if (ratio > 0.72) {
        if (this.hudVisible) this.toggleHud(false);
        void this.turnPageWithAnimation(rtl ? 'prev' : 'next');
        return;
      }
    }

    this.toggleHud(!this.hudVisible);
  }

  private getThemeColorsForCurl(): { bg: string; fg: string; paperTheme: CurlPaperTheme } {
    const isBleed = Boolean(this.book.isMangaMode && this.book.mangaBleed);
    if (isBleed) {
      return { bg: '#0d0d0f', fg: '#e4e4e7', paperTheme: 'bleed' };
    }
    const map: Record<ReaderSettings['theme'], { bg: string; fg: string }> = {
      light: { bg: '#ffffff', fg: '#1c1c1e' },
      sepia: { bg: '#f4ecd8', fg: '#3b2e1e' },
      mist: { bg: '#e3ece6', fg: '#243028' },
      dark: { bg: '#141416', fg: '#d4d4d8' },
    };
    const colors = map[this.settings.theme] ?? map.light;
    return { ...colors, paperTheme: this.settings.theme };
  }

  private captureSnapshotForCurl(): HTMLCanvasElement {
    const active = this.engine.getActiveDocument();
    const { bg, fg } = this.getThemeColorsForCurl();
    const isFixedLayout = this.engine.isFixedLayout();
    const iframeOffset = active
      ? this.engine.getIframeOffset(active.doc, active.index)
      : { left: 0, top: 0, scaleX: 1, scaleY: 1 };
    const pct = Math.round((this.currentRelocate.fraction || 0) * 100);
    return this.pageCurl.captureCurrentPage(active?.doc ?? null, this.stageEl, {
      bg,
      fg,
      isFixedLayout,
      iframeOffset,
      chapterTitle: this.currentRelocate.chapterTitle || this.book.title,
      progressText: `${pct}%`,
    });
  }

  private forceResetCurl(): void {
    this.activeCurl = null;
    this.pageCurl.cancel();
    this.isCurling = false;
    this.curlLockedAt = 0;
  }

  private computeVirtualCurlTip(
    screenX: number,
    screenY: number,
    startRelY: number,
    startScreenY: number,
    dragAnchorScreenX: number,
    visualDir: 'next' | 'prev'
  ): { curlX: number; curlY: number } {
    const stageRect = this.stageEl.getBoundingClientRect();
    const W = Math.max(1, stageRect.width || this.stageEl.clientWidth || window.innerWidth);
    const H = Math.max(1, stageRect.height || this.stageEl.clientHeight || window.innerHeight);
    const relDx = screenX - dragAnchorScreenX;
    const relY = startRelY + (screenY - startScreenY);
    const curlX =
      visualDir === 'next'
        ? Math.max(-W * 0.85, Math.min(W * 0.99, W + relDx * 1.08))
        : Math.min(W * 1.85, Math.max(2, relDx * 1.08));
    const dampedY = H * 0.65 + (relY - H * 0.65) * 0.45;
    const curlY = Math.max(H * 0.2, Math.min(H * 0.88, dampedY));
    return { curlX, curlY };
  }

  private async finalizeActiveCurl(forceCommit?: boolean, overrideVelocity?: number): Promise<void> {
    const session = this.activeCurl;
    if (!session || session.finalizing) return;
    session.finalizing = true;
    this.activeCurl = null;

    const dx = session.lastScreenX - session.startScreenX;
    const pausedBeforeLift = Date.now() - session.lastMoveT > 80;
    const recentDt = Math.max(8, session.lastMoveT - session.prevMoveT);
    const signedVel =
      typeof overrideVelocity === 'number'
        ? session.visualDir === 'next'
          ? -Math.abs(overrideVelocity)
          : Math.abs(overrideVelocity)
        : pausedBeforeLift
          ? 0
          : Math.max(-2.5, Math.min(2.5, (session.lastScreenX - session.prevMoveScreenX) / recentDt));
    const stageW = Math.max(1, this.stageEl.clientWidth || window.innerWidth);
    const distThreshold = Math.min(52, stageW * 0.12);
    const isSameDir = session.visualDir === 'next' ? dx < 0 : dx > 0;
    const isReversing = session.visualDir === 'next' ? signedVel > 0.15 : signedVel < -0.15;
    const absDx = Math.abs(dx);
    const releaseVelocity = Math.abs(signedVel);
    const commit =
      forceCommit !== undefined
        ? forceCommit
        : isSameDir &&
          !isReversing &&
          (absDx > distThreshold || (absDx > 18 && releaseVelocity > 0.22));

    try {
      await this.pageCurl.finishInteractiveTurn(commit, releaseVelocity);
      if (!commit) {
        await Promise.race([session.navPromise, new Promise<void>((r) => setTimeout(r, 1200))]);
        if (session.logicalDir === 'next') await this.engine.prev().catch(() => {});
        else await this.engine.next().catch(() => {});
      }
    } catch {
      this.pageCurl.cancel();
    } finally {
      this.isCurling = false;
      this.curlLockedAt = 0;
    }
  }

  private async turnPageWithAnimation(logicalDir: 'next' | 'prev'): Promise<void> {
    if (this.mangaScroll) {
      if (logicalDir === 'next') this.mangaScroll.scrollNext();
      else this.mangaScroll.scrollPrev();
      return;
    }

    if (this.settings.flow !== 'paginated' || this.settings.pageTurnMode !== 'curl') {
      if (logicalDir === 'next') await this.engine.next();
      else await this.engine.prev();
      return;
    }

    if (!this.engine.canTurn(logicalDir)) return;
    if (this.isCurling) return;
    this.isCurling = true;
    this.curlLockedAt = Date.now();

    try {
      const frontCanvas = this.captureSnapshotForCurl();
      const rtl = Boolean(this.book.isMangaMode && this.book.mangaRtl);
      const visualDir: 'next' | 'prev' = rtl
        ? logicalDir === 'next'
          ? 'prev'
          : 'next'
        : logicalDir;
      const { paperTheme } = this.getThemeColorsForCurl();

      // Immediately show initial curl frame BEFORE waiting on async chapter/page load so there is zero blank frame
      const stageRect = this.stageEl.getBoundingClientRect();
      const W = stageRect.width || this.stageEl.clientWidth || window.innerWidth;
      const H = stageRect.height || this.stageEl.clientHeight || window.innerHeight;
      this.pageCurl.renderCurlFrame(
        frontCanvas,
        visualDir,
        visualDir === 'next' ? W * 0.985 : W * 0.015,
        H * 0.72,
        paperTheme
      );

      await Promise.race([
        (logicalDir === 'next' ? this.engine.next() : this.engine.prev()).catch(() => {}),
        new Promise<void>((r) => setTimeout(r, 2500)),
      ]);
      await this.pageCurl.playAutoTurn(frontCanvas, visualDir, paperTheme, 480);
    } catch {
      this.pageCurl.cancel();
    } finally {
      if (this.pageCurl.isActive()) {
        this.pageCurl.cancel();
      }
      this.isCurling = false;
      this.curlLockedAt = 0;
    }
  }

  private bindStageTouchGestures(): void {
    this.curlSafetyAbort?.abort();
    const safetyCtrl = new AbortController();
    this.curlSafetyAbort = safetyCtrl;

    window.addEventListener(
      'blur',
      () => {
        if (this.activeCurl || this.isCurling) this.forceResetCurl();
      },
      { signal: safetyCtrl.signal }
    );
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden && (this.activeCurl || this.isCurling)) this.forceResetCurl();
      },
      { signal: safetyCtrl.signal }
    );

    this.attachCurlTouchTarget(this.stageEl, null, safetyCtrl.signal);
  }

  private attachCurlTouchToDoc(doc: Document): void {
    const prev = this.docCurlAborts.get(doc);
    prev?.abort();
    const controller = new AbortController();
    this.docCurlAborts.set(doc, controller);
    this.attachCurlTouchTarget(doc, doc, controller.signal);
  }

  private attachCurlTouchTarget(target: EventTarget, doc: Document | null, signal?: AbortSignal): void {
    let startScreenX = 0;
    let startScreenY = 0;
    let startTime = 0;
    let dragAnchorScreenX = 0;
    let startRelY = 0;
    let prevMoveScreenX = 0;
    let prevMoveT = 0;
    let lastScreenX = 0;
    let lastScreenY = 0;
    let lastMoveT = 0;
    let dragMode: 'none' | 'curl' | 'ignore' = 'none';

    const toHostCoords = (touch: Touch): { x: number; y: number } => {
      if (!doc) return { x: touch.clientX, y: touch.clientY };
      return this.engine.toHostPoint(doc, touch.clientX, touch.clientY);
    };

    const onTouchStart = (rawEvent: Event) => {
      const e = rawEvent as TouchEvent;
      if (e.touches.length === 1 && this.activeCurl) {
        void this.finalizeActiveCurl();
        dragMode = 'ignore';
        return;
      }
      if (
        this.isCurling &&
        !this.activeCurl &&
        this.curlLockedAt > 0 &&
        Date.now() - this.curlLockedAt > 1500
      ) {
        this.forceResetCurl();
      }
      if (
        e.touches.length !== 1 ||
        this.manga.isZoomed() ||
        this.mangaScroll ||
        this.isCurling ||
        this.settings.flow !== 'paginated'
      ) {
        dragMode = 'ignore';
        return;
      }
      const touch = e.touches[0];
      const hostPt = toHostCoords(touch);
      const stageRect = this.stageEl.getBoundingClientRect();
      startScreenX = touch.screenX;
      startScreenY = touch.screenY;
      dragAnchorScreenX = touch.screenX;
      startRelY = hostPt.y - stageRect.top;
      prevMoveScreenX = touch.screenX;
      lastScreenX = touch.screenX;
      lastScreenY = touch.screenY;
      startTime = Date.now();
      prevMoveT = startTime;
      lastMoveT = startTime;
      dragMode = 'none';
      this.touchSwipeStart = { x: touch.screenX, y: touch.screenY, t: startTime };
    };

    const onTouchMove = (rawEvent: Event) => {
      const e = rawEvent as TouchEvent;
      if (dragMode === 'curl') {
        if (e.touches.length !== 1 || this.manga.isZoomed() || this.mangaScroll) {
          dragMode = 'ignore';
          void this.finalizeActiveCurl();
          return;
        }
        const session = this.activeCurl;
        if (!session || session.sourceDoc !== doc || session.finalizing) {
          dragMode = 'ignore';
          return;
        }
        const touch = e.touches[0];
        const now = Date.now();
        prevMoveScreenX = lastScreenX;
        prevMoveT = lastMoveT;
        lastScreenX = touch.screenX;
        lastScreenY = touch.screenY;
        lastMoveT = now;

        session.prevMoveScreenX = prevMoveScreenX;
        session.prevMoveT = prevMoveT;
        session.lastScreenX = lastScreenX;
        session.lastScreenY = lastScreenY;
        session.lastMoveT = now;

        if (e.cancelable) e.preventDefault();
        if (doc) e.stopPropagation();
        const { curlX, curlY } = this.computeVirtualCurlTip(
          touch.screenX,
          touch.screenY,
          session.startRelY,
          session.startScreenY,
          session.dragAnchorScreenX,
          session.visualDir
        );
        this.pageCurl.updateInteractiveTurn(curlX, curlY);
        return;
      }

      if (dragMode === 'ignore' || e.touches.length !== 1 || this.manga.isZoomed() || this.mangaScroll) {
        return;
      }

      const touch = e.touches[0];
      const now = Date.now();
      prevMoveScreenX = lastScreenX;
      prevMoveT = lastMoveT;
      lastScreenX = touch.screenX;
      lastScreenY = touch.screenY;
      lastMoveT = now;
      const dx = touch.screenX - startScreenX;
      const dy = touch.screenY - startScreenY;

      if (dragMode === 'none') {
        const activeSel = doc?.getSelection()?.toString().trim() ?? '';
        if (activeSel.length > 0 || this.currentSelection) {
          dragMode = 'ignore';
          return;
        }
        if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
          dragMode = 'ignore';
          return;
        }
        if (this.settings.pageTurnMode === 'curl' && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          const dragVisualDir: 'next' | 'prev' = dx < 0 ? 'next' : 'prev';
          const rtl = Boolean(this.book.isMangaMode && this.book.mangaRtl);
          const dragLogicalDir: 'next' | 'prev' = rtl
            ? dragVisualDir === 'next'
              ? 'prev'
              : 'next'
            : dragVisualDir;

          if (!this.engine.canTurn(dragLogicalDir)) {
            dragMode = 'ignore';
            return;
          }

          if (this.engine.willCrossSection(dragLogicalDir)) {
            dragMode = 'ignore';
            if (e.cancelable) e.preventDefault();
            if (doc) e.stopPropagation();
            void this.turnPageWithAnimation(dragLogicalDir);
            return;
          }

          dragMode = 'curl';
          dragAnchorScreenX = touch.screenX;
          prevMoveScreenX = touch.screenX;
          prevMoveT = now;
          this.isCurling = true;
          this.curlLockedAt = now;

          try {
            const frontCanvas = this.captureSnapshotForCurl();
            const { paperTheme } = this.getThemeColorsForCurl();
            const { curlX, curlY } = this.computeVirtualCurlTip(
              touch.screenX,
              touch.screenY,
              startRelY,
              startScreenY,
              dragAnchorScreenX,
              dragVisualDir
            );

            const navPromise = (
              dragLogicalDir === 'next' ? this.engine.next() : this.engine.prev()
            ).catch(() => {});

            this.activeCurl = {
              sourceDoc: doc,
              visualDir: dragVisualDir,
              logicalDir: dragLogicalDir,
              startScreenX,
              startScreenY,
              dragAnchorScreenX,
              startRelY,
              prevMoveScreenX: touch.screenX,
              prevMoveT: now,
              lastScreenX: touch.screenX,
              lastScreenY: touch.screenY,
              lastMoveT: now,
              navPromise,
              finalizing: false,
            };

            this.pageCurl.beginInteractiveTurn(frontCanvas, dragVisualDir, curlX, curlY, paperTheme);
            if (e.cancelable) e.preventDefault();
            if (doc) e.stopPropagation();
          } catch {
            this.forceResetCurl();
            dragMode = 'ignore';
          }
        }
      }
    };

    const onTouchEnd = (rawEvent: Event) => {
      const e = rawEvent as TouchEvent;
      if (dragMode === 'curl') {
        if (e.cancelable) e.preventDefault();
        if (doc) e.stopPropagation();
        dragMode = 'ignore';
        void this.finalizeActiveCurl(rawEvent.type === 'touchcancel' ? false : undefined);
        return;
      }

      if (
        dragMode === 'none' &&
        this.touchSwipeStart &&
        e.changedTouches.length === 1 &&
        !this.manga.isZoomed() &&
        this.settings.flow === 'paginated' &&
        this.settings.pageTurnMode === 'none'
      ) {
        const touch = e.changedTouches[0];
        const dx = touch.screenX - this.touchSwipeStart.x;
        const dy = touch.screenY - this.touchSwipeStart.y;
        const dt = Date.now() - this.touchSwipeStart.t;
        if (dt < 450 && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          const rtl = Boolean(this.book.isMangaMode && this.book.mangaRtl);
          if (dx < 0) void (rtl ? this.engine.prev() : this.engine.next());
          else void (rtl ? this.engine.next() : this.engine.prev());
        }
      }
      this.touchSwipeStart = null;
      dragMode = 'ignore';
    };

    const opts: AddEventListenerOptions = signal ? { passive: false, signal } : { passive: false };
    target.addEventListener('touchstart', onTouchStart, opts);
    target.addEventListener('touchmove', onTouchMove, opts);
    target.addEventListener('touchend', onTouchEnd, opts);
    target.addEventListener('touchcancel', onTouchEnd, opts);
  }

  private async enterMangaScrollMode(initialIndex?: number): Promise<void> {
    const book = this.engine.view?.book as unknown as FoliateBookLike | undefined;
    if (!book || !Array.isArray(book.sections) || book.sections.length === 0) return;

    this.milestoneTracker?.markNonSequentialJump();

    this.forceResetCurl();
    this.viewportEl.style.display = 'none';

    if (!this.mangaScrollHostEl) {
      const host = document.createElement('div');
      host.className = 'yj-manga-scroll-host';
      this.stageEl.insertBefore(host, this.statusStripEl);
      this.mangaScrollHostEl = host;
    }

    this.mangaScroll?.destroy();
    const scrollView = new MangaScrollView();
    this.mangaScroll = scrollView;

    const savedZoom = readSavedMediaZoom('scroll');
    this.manga.resetZoom(false);
    this.manga.attachTouchZoom(this.stageEl, this.mangaScrollHostEl, (scale) => {
      if (Math.abs(scale - 1) > 0.02 || !this.mangaScroll) {
        this.updateZoomFab(scale, true);
        this.markZoomAchievementUsed(scale);
      } else {
        this.updateZoomFab(this.mangaScroll.getZoomScale(), false);
      }
    });

    await scrollView.mount(this.mangaScrollHostEl, book, {
      initialIndex: initialIndex ?? this.currentRelocate.index ?? 0,
      bleed: Boolean(this.book.mangaBleed),
      initialZoom: savedZoom,
      onZoomChange: (scale) => {
        this.updateZoomFab(scale, false);
        this.markZoomAchievementUsed(scale);
      },
      onRelocate: (info) => {
        this.handleRelocate({
          fraction: info.fraction,
          cfi: '',
          index: info.index,
          chapterTitle: info.chapterTitle,
          pageLabel: info.pageLabel,
          sectionTotal: book.sections.length,
        });
      },
      onTapCenter: () => {
        this.toggleHud(!this.hudVisible);
      },
    });
    this.updateZoomFab(scrollView.getZoomScale());
    this.updateFixedPageFab();
  }

  private async exitMangaScrollMode(): Promise<void> {
    if (!this.mangaScroll) return;
    this.milestoneTracker?.markNonSequentialJump();
    const savedIndex = this.mangaScroll.getCurrentIndex();
    this.mangaScroll.destroy();
    this.mangaScroll = null;
    this.mangaScrollHostEl?.remove();
    this.mangaScrollHostEl = null;

    this.viewportEl.style.display = '';
    this.manga.setFixedLayout(this.engine.isFixedLayout());
    this.engine.applySettings(this.settings, this.book.mangaBleed);
    this.manga.attachTouchZoom(this.stageEl, this.viewportEl, (scale) => {
      this.updateZoomFab(scale, true);
      this.markZoomAchievementUsed(scale);
    });
    await this.engine.goTo(savedIndex);
    this.engine.expandView();
    const savedZoom = readSavedMediaZoom('paged');
    if (this.isMediaBook() && Math.abs(savedZoom - 1) >= 0.03) {
      this.setMediaZoom(savedZoom, false, false);
    } else {
      this.updateZoomFab(this.manga.getScale(), false);
    }
    this.updateFixedPageFab();
  }

  private toggleHud(visible: boolean): void {
    this.hudVisible = visible;
    this.topHudEl.classList.toggle('hidden', !visible);
    this.bottomHudEl.classList.toggle('hidden', !visible);
    this.pcTocToggleEl?.classList.toggle('is-hud-open', visible);
    if (visible) {
      this.updateProgressHudDisplay(this.currentRelocate);
      this.syncBottomHudButtons();
    }
    this.pageCommentFabEl?.classList.toggle('yj-fab-hidden', !visible);
    this.spreadFabEl?.classList.toggle('yj-fab-hidden', !visible);
    this.positionZoomBar();
    this.updateZoomFab(this.getCurrentMediaZoom());
  }

  private handleSelection(sel: SelectionInfo | null): void {
    this.currentSelection = sel;
    if (!sel) {
      this.hideSelectionPill();
      return;
    }
    this.showSelectionPill(sel);
  }

  private hideSelectionPill(): void {
    this.selectionPillEl?.remove();
    this.selectionPillEl = null;
  }

  private getPreferredHighlightColor(): Exclude<HighlightColor, 'none'> {
    const c = this.settings.defaultHighlightColor;
    if (c === 'yellow' || c === 'green' || c === 'blue' || c === 'pink' || c === 'purple') {
      return c;
    }
    return 'yellow';
  }

  private getPreferredHighlightStyle(): 'highlight' | 'underline' | 'squiggly' {
    const s = this.settings.defaultHighlightStyle;
    if (s === 'highlight' || s === 'underline' || s === 'squiggly') {
      return s;
    }
    return 'highlight';
  }

  private rememberHighlightPreference(color?: HighlightColor, style?: HighlightStyle): void {
    let changed = false;
    if (
      color &&
      color !== 'none' &&
      this.settings.defaultHighlightColor !== color
    ) {
      this.settings.defaultHighlightColor = color;
      changed = true;
    }
    if (
      (style === 'highlight' || style === 'underline' || style === 'squiggly') &&
      this.settings.defaultHighlightStyle !== style
    ) {
      this.settings.defaultHighlightStyle = style;
      changed = true;
    }
    if (changed) {
      void saveReaderSettings(this.settings);
    }
  }

  private showSelectionPill(sel: SelectionInfo): void {
    this.hideSelectionPill();

    const prefColor = this.getPreferredHighlightColor();
    const prefStyle = this.getPreferredHighlightStyle();

    const pill = document.createElement('div');
    pill.className = 'yj-selection-pill';
    pill.innerHTML = `
      <div class="yj-selection-row">
        ${(['yellow', 'green', 'blue', 'pink', 'purple'] as const)
          .map(
            (c) =>
              `<button class="yj-color-dot${c === prefColor ? ' active' : ''}" data-color="${c}" style="background:${HIGHLIGHT_HEX[c]}" title="划线 ${c}"></button>`
          )
          .join('')}
        <button class="yj-sel-btn${prefStyle === 'highlight' ? ' active' : ''}" data-style="highlight">高亮</button>
        <button class="yj-sel-btn${prefStyle === 'squiggly' ? ' active' : ''}" data-style="squiggly">波浪线</button>
        <button class="yj-sel-btn${prefStyle === 'underline' ? ' active' : ''}" data-style="underline">下划线</button>
      </div>
      <div class="yj-selection-row">
        <button class="yj-sel-btn primary" id="yj-sel-highlight">✏️ 划线</button>
        <button class="yj-sel-btn" id="yj-sel-thought">💬 写想法</button>
        <button class="yj-sel-btn" id="yj-sel-copy">复制</button>
      </div>
    `;

    document.body.appendChild(pill);
    this.selectionPillEl = pill;

    const pillRect = pill.getBoundingClientRect();
    const topSpace = sel.rect.top;
    const top =
      topSpace > pillRect.height + 24
        ? sel.rect.top - pillRect.height - 18
        : Math.min(window.innerHeight - pillRect.height - 16, sel.rect.bottom + 18);
    const left = Math.max(
      10,
      Math.min(window.innerWidth - pillRect.width - 10, sel.rect.left + sel.rect.width / 2 - pillRect.width / 2)
    );
    pill.style.top = `${Math.round(top)}px`;
    pill.style.left = `${Math.round(left)}px`;

    pill.querySelectorAll('.yj-color-dot').forEach((btn) => {
      btn.addEventListener('click', () => {
        const color = (btn as HTMLElement).dataset.color as Exclude<HighlightColor, 'none'>;
        void this.createHighlight(sel, color, this.getPreferredHighlightStyle(), false);
      });
    });

    pill.querySelectorAll('[data-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const style = (btn as HTMLElement).dataset.style as HighlightStyle;
        void this.createHighlight(sel, this.getPreferredHighlightColor(), style, false);
      });
    });

    pill.querySelector('#yj-sel-highlight')?.addEventListener('click', () => {
      void this.createHighlight(
        sel,
        this.getPreferredHighlightColor(),
        this.getPreferredHighlightStyle(),
        false
      );
    });

    pill.querySelector('#yj-sel-thought')?.addEventListener('click', () => {
      void this.createHighlight(
        sel,
        this.getPreferredHighlightColor(),
        this.getPreferredHighlightStyle(),
        true
      );
    });

    pill.querySelector('#yj-sel-copy')?.addEventListener('click', async () => {
      const ok = await copyTextToClipboard(sel.text);
      this.engine.clearSelection();
      this.hideSelectionPill();
      this.showScrolledToast(ok ? '已复制到剪贴板' : '复制失败，请使用 Ctrl+C');
    });
  }

  private async createHighlight(
    sel: SelectionInfo,
    color: HighlightColor,
    style: HighlightStyle,
    openThoughtAfter: boolean
  ): Promise<void> {
    const existing = this.annotations.find((a) => a.cfi === sel.cfi);
    const now = Date.now();
    const ann: AnnotationItem = existing
      ? { ...existing, color, style, updatedAt: now }
      : {
          id: 'ann_' + now + '_' + Math.random().toString(36).slice(2, 6),
          bookId: this.book.id,
          cfi: sel.cfi,
          sectionIndex: sel.sectionIndex,
          chapterTitle: sel.chapterTitle || this.currentRelocate.chapterTitle,
          selectedText: sel.text,
          color,
          style,
          thoughts: [],
          createdAt: now,
          updatedAt: now,
        };

    this.rememberHighlightPreference(color, style);
    await saveAnnotation(ann);
    this.annotations = await getAnnotationsByBook(this.book.id);
    this.qidian.setAnnotations(this.annotations);
    this.engine.clearSelection();
    this.hideSelectionPill();

    if (openThoughtAfter) {
      this.openCommentDrawer(ann);
    }
    void syncAndCheckAchievements();
  }

  private async openOrCreateParagraphComment(
    cfi: string,
    sectionIndex: number,
    text: string
  ): Promise<void> {
    const existing = this.annotations.find((a) => a.cfi === cfi && a.sectionIndex === sectionIndex);
    if (existing) {
      this.openCommentDrawer(existing);
      return;
    }
    const now = Date.now();
    const draft: AnnotationItem = {
      id: 'ann_' + now + '_' + Math.random().toString(36).slice(2, 6),
      bookId: this.book.id,
      cfi,
      sectionIndex,
      chapterTitle: this.currentRelocate.chapterTitle,
      selectedText: text.slice(0, 220),
      color: 'none',
      style: 'thought-only',
      thoughts: [],
      createdAt: now,
      updatedAt: now,
    };
    this.openCommentDrawer(draft, true);
  }

  private updateFixedPageFab(): void {
    const showFab =
      this.engine.isFixedLayout() || Boolean(this.book.isMangaMode) || Boolean(this.mangaScroll);
    if (!showFab) {
      this.pageCommentFabEl?.remove();
      this.pageCommentFabEl = null;
      this.spreadFabEl?.remove();
      this.spreadFabEl = null;
      return;
    }
    const count = this.qidian.getFixedPageComments(this.currentRelocate.index);
    if (!this.pageCommentFabEl) {
      const fab = document.createElement('button');
      fab.className = 'yj-page-comment-fab';
      fab.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openFixedPageCommentDrawer(this.currentRelocate.index);
      });
      this.stageEl.appendChild(fab);
      this.pageCommentFabEl = fab;
    }
    this.pageCommentFabEl.classList.toggle('yj-fab-hidden', !this.hudVisible);
    this.pageCommentFabEl.textContent = count > 0 ? `💬 本页说 (${count})` : `💬 本页说`;

    if (this.engine.getSectionCount() >= 2) {
      if (!this.spreadFabEl) {
        const sfab = document.createElement('button');
        sfab.className = 'yj-spread-fab';
        sfab.textContent = '📖 拼跨页';
        sfab.addEventListener('click', (e) => {
          e.stopPropagation();
          void this.openSpreadModal('next');
        });
        this.stageEl.appendChild(sfab);
        this.spreadFabEl = sfab;
      }
      this.spreadFabEl.classList.toggle('yj-fab-hidden', !this.hudVisible);
    } else {
      this.spreadFabEl?.remove();
      this.spreadFabEl = null;
    }
    this.positionZoomBar();
  }

  private async openSpreadModal(defaultPair: 'prev' | 'next'): Promise<void> {
    const book = this.engine.view?.book as unknown as FoliateBookLike | undefined;
    if (!book || (book.sections?.length ?? 0) < 2) return;

    void recordAchievementAction('spreadUsed');

    if (!this.spreadModal) {
      this.spreadModal = new MangaSpreadModal(document.body);
    }
    await this.spreadModal.show({
      book,
      currentIndex: this.currentRelocate.index,
      defaultPair,
      isRtl: Boolean(this.book.isMangaMode && this.book.mangaRtl),
      onClose: () => {
        this.spreadModal = null;
      },
    });
  }

  private openFixedPageCommentDrawer(sectionIndex: number): void {
    const existing = this.annotations.find(
      (a) => a.isPageComment && a.sectionIndex === sectionIndex
    );
    if (existing) {
      this.openCommentDrawer(existing);
      return;
    }
    const now = Date.now();
    const pageNum = sectionIndex + 1;
    const draft: AnnotationItem = {
      id: 'ann_page_' + now,
      bookId: this.book.id,
      cfi: '',
      sectionIndex,
      pageLabel: `第 ${pageNum} 页`,
      chapterTitle: this.currentRelocate.chapterTitle || `第 ${pageNum} 页`,
      selectedText: `[第 ${pageNum} 页 画面/整页批注]`,
      color: 'none',
      style: 'thought-only',
      isPageComment: true,
      thoughts: [],
      createdAt: now,
      updatedAt: now,
    };
    this.openCommentDrawer(draft, true);
  }

  private updateZoomFab(scale: number, showBriefly = false): void {
    if (showBriefly) {
      if (this.zoomBarHideTimer) clearTimeout(this.zoomBarHideTimer);
      this.zoomBarHideTimer = setTimeout(() => {
        this.zoomBarHideTimer = null;
        if (!this.zoomBarHovered) {
          this.updateZoomFab(this.getCurrentMediaZoom(), false);
        }
      }, 1800);
    }

    const activeZoomBar =
      this.isMediaBook() &&
      (this.hudVisible || showBriefly || this.zoomBarHideTimer !== null || this.zoomBarHovered);

    if (!activeZoomBar) {
      this.zoomBarHovered = false;
      if (this.zoomBarEl && !this.zoomBarEl.classList.contains('yj-zoom-bar-fading')) {
        const barToFade = this.zoomBarEl;
        barToFade.classList.add('yj-zoom-bar-fading');
        if (this.zoomBarRemoveTimer) clearTimeout(this.zoomBarRemoveTimer);
        this.zoomBarRemoveTimer = setTimeout(() => {
          this.zoomBarRemoveTimer = null;
          barToFade.remove();
          if (this.zoomBarEl === barToFade) {
            this.zoomBarEl = null;
          }
        }, 580);
      }
      return;
    }

    if (this.zoomBarRemoveTimer) {
      clearTimeout(this.zoomBarRemoveTimer);
      this.zoomBarRemoveTimer = null;
    }

    if (!this.zoomBarEl) {
      const bar = document.createElement('div');
      bar.className = 'yj-zoom-bar yj-zoom-bar-fading';
      bar.addEventListener('pointerdown', (e) => e.stopPropagation());
      bar.addEventListener('pointerup', (e) => e.stopPropagation());
      bar.addEventListener('click', (e) => e.stopPropagation());
      bar.addEventListener('mouseenter', () => {
        this.zoomBarHovered = true;
        if (this.zoomBarHideTimer) {
          clearTimeout(this.zoomBarHideTimer);
          this.zoomBarHideTimer = null;
        }
        if (this.zoomBarRemoveTimer) {
          clearTimeout(this.zoomBarRemoveTimer);
          this.zoomBarRemoveTimer = null;
        }
        this.zoomBarEl?.classList.remove('yj-zoom-bar-fading');
      });
      bar.addEventListener('mouseleave', () => {
        this.zoomBarHovered = false;
        if (!this.hudVisible) {
          if (this.zoomBarHideTimer) clearTimeout(this.zoomBarHideTimer);
          this.zoomBarHideTimer = setTimeout(() => {
            this.zoomBarHideTimer = null;
            this.updateZoomFab(this.getCurrentMediaZoom(), false);
          }, 1200);
        }
      });
      bar.innerHTML = `
        <button id="yj-zb-out" type="button" class="yj-zoom-bar-btn" title="缩小 (Ctrl + -)">−</button>
        <span id="yj-zb-pct" class="yj-zoom-bar-label">100%</span>
        <button id="yj-zb-in" type="button" class="yj-zoom-bar-btn" title="放大 (Ctrl + +)">+</button>
        <button id="yj-zb-reset" type="button" class="yj-zoom-bar-btn" title="还原 100% (Ctrl + 0)">还原</button>
      `;
      bar.querySelector('#yj-zb-out')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.adjustMediaZoom(-0.1);
      });
      bar.querySelector('#yj-zb-in')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.adjustMediaZoom(0.1);
      });
      bar.querySelector('#yj-zb-reset')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.resetMediaZoom();
      });
      this.stageEl.appendChild(bar);
      this.zoomBarEl = bar;
      requestAnimationFrame(() => {
        if (this.zoomBarEl === bar && !this.zoomBarRemoveTimer) {
          bar.classList.remove('yj-zoom-bar-fading');
        }
      });
    } else {
      this.zoomBarEl.classList.remove('yj-zoom-bar-fading');
    }

    const pct = Math.round(scale * 100);
    const pctEl = this.zoomBarEl.querySelector('#yj-zb-pct');
    if (pctEl) pctEl.textContent = `🔍 ${pct}%`;
    const resetEl = this.zoomBarEl.querySelector('#yj-zb-reset') as HTMLElement | null;
    if (resetEl) {
      resetEl.style.display = Math.abs(scale - 1) > 0.02 ? '' : 'none';
    }
    this.positionZoomBar();
  }

  private positionZoomBar(): void {
    if (!this.zoomBarEl) return;
    if (!this.hudVisible) {
      this.zoomBarEl.style.bottom = 'calc(30px + env(safe-area-inset-bottom))';
      return;
    }
    const hasSpreadFab = Boolean(this.spreadFabEl);
    this.zoomBarEl.style.bottom = hasSpreadFab
      ? 'calc(202px + env(safe-area-inset-bottom))'
      : 'calc(156px + env(safe-area-inset-bottom))';
  }

  private openCommentDrawer(ann: AnnotationItem, isUnsavedDraft = false): void {
    this.closeSheet();
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    this.sheetBackdropEl = backdrop;
    const emptyQuote =
      PRIVATE_THOUGHT_EMPTY_QUOTES[
        Math.floor(Math.random() * PRIVATE_THOUGHT_EMPTY_QUOTES.length)
      ];

    const renderPanel = (currentAnn: AnnotationItem, draftFlag: boolean) => {
      backdrop.innerHTML = '';
      const panel = document.createElement('div');
      panel.className = 'yj-sheet-panel';

      const floorsHtml =
        currentAnn.thoughts.length === 0
          ? `<div style="text-align:center; padding:20px 14px; color:var(--yj-text-secondary); font-size:13px; line-height:1.75;">${escapeHtml(emptyQuote)}</div>`
          : currentAnn.thoughts
              .map(
                (t, idx) => `
          <div class="yj-floor-item">
            <div style="display:flex; justify-content:space-between; font-size:11px; color:var(--yj-text-secondary);">
              <span><b>#${idx + 1} 条</b> · ${new Date(t.createdAt).toLocaleString()}</span>
              <button class="yj-del-thought" data-tid="${t.id}" style="background:none;border:none;color:#dc2626;cursor:pointer;font-size:11px;">删除</button>
            </div>
            <div style="font-size:14px; line-height:1.55;">${escapeHtml(t.content)}</div>
          </div>`
              )
              .join('');

      panel.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="font-weight:700; font-size:16px;">💬 本章说 (${currentAnn.thoughts.length})</div>
          <div style="display:flex; gap:8px;">
            ${!draftFlag ? `<button id="yj-ann-del" class="yj-small-btn danger">删除划线</button>` : ''}
            <button id="yj-sheet-close" class="yj-small-btn">关闭</button>
          </div>
        </div>
        <div class="yj-quote-box">“${escapeHtml(currentAnn.selectedText)}”</div>
        ${
          !currentAnn.isPageComment
            ? `<div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; font-size:12px;">
                <span style="color:var(--yj-text-secondary);">划线色:</span>
                ${(['yellow', 'green', 'blue', 'pink', 'purple'] as const)
                  .map(
                    (c) =>
                      `<button class="yj-color-dot yj-pick-color" data-color="${c}" style="background:${HIGHLIGHT_HEX[c]}; ${currentAnn.color === c ? 'outline:2px solid var(--yj-primary);' : ''}"></button>`
                  )
                  .join('')}
              </div>
              <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; font-size:12px;">
                <span style="color:var(--yj-text-secondary);">样式:</span>
                ${(
                  [
                    ['highlight', '高亮'],
                    ['squiggly', '波浪线'],
                    ['underline', '下划线'],
                  ] as const
                )
                  .map(
                    ([s, label]) =>
                      `<button class="yj-small-btn yj-pick-style${currentAnn.style === s ? ' active' : ''}" data-style="${s}">${label}</button>`
                  )
                  .join('')}
              </div>`
            : ''
        }
        <div class="yj-sheet-body">${floorsHtml}</div>
        <div style="display:flex; gap:8px; padding-top:6px; border-top:1px solid var(--yj-border);">
          <input id="yj-thought-input" type="text" placeholder="写下此刻的碎碎念，留给以后的自己..." style="flex:1; padding:10px 12px; border-radius:10px; border:1px solid var(--yj-border); background:var(--yj-bg); color:var(--yj-text-primary); outline:none; font-size:14px;" />
          <button id="yj-thought-send" class="yj-pill-btn-primary">发送</button>
        </div>
      `;

      backdrop.appendChild(panel);

      panel.querySelector('#yj-sheet-close')?.addEventListener('click', () => this.closeSheet());

      panel.querySelector('#yj-ann-del')?.addEventListener('click', async () => {
        await deleteAnnotation(currentAnn.id);
        this.annotations = await getAnnotationsByBook(this.book.id);
        this.qidian.setAnnotations(this.annotations);
        this.updateFixedPageFab();
        this.closeSheet();
      });

      panel.querySelectorAll('.yj-pick-color').forEach((btn) => {
        btn.addEventListener('click', async () => {
          currentAnn.color = (btn as HTMLElement).dataset.color as Exclude<HighlightColor, 'none'>;
          if (currentAnn.style === 'thought-only') {
            currentAnn.style = this.getPreferredHighlightStyle();
          }
          currentAnn.updatedAt = Date.now();
          this.rememberHighlightPreference(currentAnn.color, currentAnn.style);
          await saveAnnotation(currentAnn);
          this.annotations = await getAnnotationsByBook(this.book.id);
          this.qidian.setAnnotations(this.annotations);
          renderPanel(currentAnn, false);
        });
      });

      panel.querySelectorAll('.yj-pick-style').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const pickedStyle = (btn as HTMLElement).dataset.style as 'highlight' | 'squiggly' | 'underline';
          currentAnn.style = pickedStyle;
          if (currentAnn.color === 'none') {
            currentAnn.color = this.getPreferredHighlightColor();
          }
          currentAnn.updatedAt = Date.now();
          this.rememberHighlightPreference(currentAnn.color, currentAnn.style);
          await saveAnnotation(currentAnn);
          this.annotations = await getAnnotationsByBook(this.book.id);
          this.qidian.setAnnotations(this.annotations);
          renderPanel(currentAnn, false);
        });
      });

      panel.querySelectorAll('.yj-del-thought').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const tid = (btn as HTMLElement).dataset.tid;
          currentAnn.thoughts = currentAnn.thoughts.filter((t) => t.id !== tid);
          currentAnn.updatedAt = Date.now();
          await saveAnnotation(currentAnn);
          this.annotations = await getAnnotationsByBook(this.book.id);
          this.qidian.setAnnotations(this.annotations);
          this.updateFixedPageFab();
          renderPanel(currentAnn, false);
        });
      });

      const sendThought = async () => {
        const input = panel.querySelector('#yj-thought-input') as HTMLInputElement;
        const text = input?.value.trim();
        if (!text) return;
        const reply: ThoughtReply = {
          id: 'th_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
          content: text,
          createdAt: Date.now(),
        };
        currentAnn.thoughts = [...currentAnn.thoughts, reply];
        currentAnn.updatedAt = Date.now();
        await saveAnnotation(currentAnn);
        this.annotations = await getAnnotationsByBook(this.book.id);
        this.qidian.setAnnotations(this.annotations);
        this.updateFixedPageFab();
        renderPanel(currentAnn, false);
        void syncAndCheckAchievements();
      };

      panel.querySelector('#yj-thought-send')?.addEventListener('click', () => void sendThought());
      panel.querySelector('#yj-thought-input')?.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter') void sendThought();
      });
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeSheet();
    });

    renderPanel(ann, isUnsavedDraft);
    document.body.appendChild(backdrop);
  }

  private findActiveTocItem(toc: TocItem[]): TocItem | null {
    if (!toc || toc.length === 0) return null;
    const flat: TocItem[] = [];
    const walk = (items: TocItem[]): void => {
      for (const item of items) {
        flat.push(item);
        if (item.subitems?.length) walk(item.subitems);
      }
    };
    walk(toc);
    if (flat.length === 0) return null;

    if (!this.mangaScroll) {
      if (typeof this.currentRelocate.tocId === 'number') {
        const byId = flat.find((item) => item.id === this.currentRelocate.tocId);
        if (byId) return byId;
      }
      if (this.currentRelocate.tocHref) {
        const byHref = flat.find((item) => item.href === this.currentRelocate.tocHref);
        if (byHref) return byHref;
      }
    }

    const curIdx = this.currentRelocate.index ?? 0;
    const curLabel = (this.currentRelocate.chapterTitle || '').trim();
    let bestSecIdx = -1;
    let tied: TocItem[] = [];

    for (const item of flat) {
      const secIdx = this.engine.resolveTocHrefToSectionIndex(item);
      if (secIdx >= 0 && secIdx <= curIdx) {
        if (secIdx > bestSecIdx) {
          bestSecIdx = secIdx;
          tied = [item];
        } else if (secIdx === bestSecIdx) {
          tied.push(item);
        }
      }
    }

    if (tied.length > 0) {
      if (curLabel) {
        const labelMatch = tied.find((item) => (item.label || '').trim() === curLabel);
        if (labelMatch) return labelMatch;
      }
      return tied[tied.length - 1];
    }

    if (curLabel) {
      const byLabel = flat.find((item) => (item.label || '').trim() === curLabel);
      if (byLabel) return byLabel;
    }

    return null;
  }

  private ensurePcTocSidebar(): HTMLElement {
    if (this.pcTocSidebarEl) return this.pcTocSidebarEl;

    const sidebar = document.createElement('aside');
    sidebar.className = 'yj-toc-sidebar';
    sidebar.setAttribute('aria-label', '书籍目录');
    sidebar.innerHTML = `
      <div class="yj-pc-toc-header">
        <span id="yj-pc-toc-title" class="yj-pc-toc-title">目录</span>
        <div class="yj-pc-toc-actions">
          <button type="button" id="yj-pc-toc-locate" class="yj-pc-toc-btn" title="定位到当前阅读章节">定位</button>
          <button type="button" id="yj-pc-toc-close" class="yj-pc-toc-btn" title="收起目录 (快捷键 T)">收起</button>
        </div>
      </div>
      <div class="yj-pc-toc-body" id="yj-pc-toc-body"></div>
    `;
    sidebar.querySelector('#yj-pc-toc-locate')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.syncPcTocSidebarActive(true, true);
    });
    sidebar.querySelector('#yj-pc-toc-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePcTocSidebar(false);
    });
    this.stageEl.appendChild(sidebar);
    this.pcTocSidebarEl = sidebar;
    return sidebar;
  }

  private renderPcTocSidebarList(): void {
    const sidebar = this.ensurePcTocSidebar();
    const toc = this.engine.getToc();
    const titleEl = sidebar.querySelector('#yj-pc-toc-title');
    if (titleEl) titleEl.textContent = `目录 (${toc.length})`;

    const body = sidebar.querySelector<HTMLElement>('#yj-pc-toc-body');
    if (!body) return;
    body.innerHTML = '';
    this.pcTocRows = [];

    if (toc.length === 0) {
      body.innerHTML = `<div class="yj-pc-toc-empty">本书暂无内嵌目录</div>`;
      return;
    }

    const progressInput = this.buildProgressInput(this.currentRelocate);
    const sectionMetrics = this.engine.getSectionSizeMetrics();

    const appendItems = (items: TocItem[], depth = 0): void => {
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'yj-toc-row';
        row.style.paddingLeft = `${10 + depth * 14}px`;

        const headEl = document.createElement('div');
        headEl.className = 'yj-toc-row-head';

        const labelEl = document.createElement('div');
        labelEl.className = 'yj-toc-row-title';
        labelEl.textContent = item.label || '章节';
        headEl.appendChild(labelEl);

        const sectionIndex = this.engine.resolveTocSectionIndex(item);
        const pageNumber = computeTocPageNumber({
          sectionIndex,
          sectionTotal: progressInput.sectionTotal,
          isPageBased: progressInput.isPageBased,
          locationTotal: progressInput.locationTotal,
          sectionPrefixSize: sectionIndex !== null ? sectionMetrics.prefixSizes[sectionIndex] : undefined,
          totalSize: sectionMetrics.totalSize,
          sectionFraction: sectionIndex !== null ? sectionMetrics.sectionFractions[sectionIndex] : undefined,
        });
        if (pageNumber !== null) {
          const pageEl = document.createElement('span');
          pageEl.className = 'yj-toc-row-page';
          pageEl.textContent = String(pageNumber);
          headEl.appendChild(pageEl);
        }

        row.appendChild(headEl);
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          this.milestoneTracker?.markNonSequentialJump();
          if (this.mangaScroll) {
            const idx = this.engine.resolveTocHrefToSectionIndex(item);
            this.mangaScroll.goTo(Math.max(0, idx));
          } else {
            void this.engine.goToTocItem(item);
          }
        });

        body.appendChild(row);
        this.pcTocRows.push({ item, rowEl: row });
        if (item.subitems?.length) appendItems(item.subitems, depth + 1);
      }
    };

    appendItems(toc);
  }

  private syncPcTocSidebarActive(centerScroll: boolean, smooth = false): void {
    const sidebar = this.pcTocSidebarEl;
    if (!sidebar) return;
    const body = sidebar.querySelector<HTMLElement>('#yj-pc-toc-body');
    const activeItem = this.findActiveTocItem(this.engine.getToc());
    const progressFullText = formatProgressDisplay(this.buildProgressInput(this.currentRelocate)).fullText;

    let activeRowEl: HTMLDivElement | null = null;
    for (const entry of this.pcTocRows) {
      const isActive = activeItem !== null && entry.item === activeItem;
      entry.rowEl.classList.toggle('active', isActive);
      let curEl = entry.rowEl.querySelector<HTMLDivElement>('.yj-toc-row-current');
      if (isActive) {
        activeRowEl = entry.rowEl;
        if (!curEl) {
          curEl = document.createElement('div');
          curEl.className = 'yj-toc-row-current';
          entry.rowEl.appendChild(curEl);
        }
        curEl.textContent = `→ 当前读到 ${progressFullText}`;
      } else if (curEl) {
        curEl.remove();
      }
    }

    if (activeRowEl) {
      if (centerScroll) {
        requestAnimationFrame(() => {
          activeRowEl?.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
        });
      } else if (activeItem !== this.lastPcTocActiveItem && body) {
        const bodyRect = body.getBoundingClientRect();
        const rowRect = activeRowEl.getBoundingClientRect();
        if (rowRect.top < bodyRect.top + 8 || rowRect.bottom > bodyRect.bottom - 8) {
          activeRowEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }

    this.lastPcTocActiveItem = activeItem;
  }

  private togglePcTocSidebar(forceOpen?: boolean): void {
    const next = forceOpen !== undefined ? forceOpen : !this.pcTocOpen;
    if (next) {
      if (!this.isPcTocSidebarMode()) return;
      this.closeSheet();
      this.ensurePcTocSidebar();
      this.renderPcTocSidebarList();
      this.pcTocOpen = true;
      this.shellEl.classList.add('pc-toc-open');
      this.pcTocToggleEl?.classList.add('active');
      if (this.hudVisible) {
        this.toggleHud(false);
      }
      this.syncBottomHudButtons();
      this.syncPcTocSidebarActive(true, false);
    } else {
      this.pcTocOpen = false;
      this.shellEl.classList.remove('pc-toc-open');
      this.pcTocToggleEl?.classList.remove('active');
      this.syncBottomHudButtons();
    }
  }

  private closePcTocSidebar(): void {
    this.pcTocOpen = false;
    this.shellEl?.classList.remove('pc-toc-open');
    this.pcTocSidebarEl?.remove();
    this.pcTocSidebarEl = null;
    this.pcTocToggleEl?.remove();
    this.pcTocToggleEl = null;
    this.pcTocRows = [];
    this.lastPcTocActiveItem = null;
  }

  private openTocSheet(): void {
    this.closeSheet();
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    this.sheetBackdropEl = backdrop;

    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';
    const toc = this.engine.getToc();
    panel.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div style="font-weight:700; font-size:16px;">目录 (${toc.length})</div>
        <button id="yj-sheet-close" class="yj-small-btn">关闭</button>
      </div>
      <div class="yj-sheet-body" id="yj-toc-body"></div>
    `;

    const body = panel.querySelector('#yj-toc-body')!;
    const activeTocItem = this.findActiveTocItem(toc);
    const progressInput = this.buildProgressInput(this.currentRelocate);
    const progressFullText = formatProgressDisplay(progressInput).fullText;
    const sectionMetrics = this.engine.getSectionSizeMetrics();

    const renderTocItems = (items: TocItem[], depth = 0) => {
      for (const item of items) {
        const isActive = activeTocItem !== null && item === activeTocItem;
        const row = document.createElement('div');
        row.className = `yj-toc-row${isActive ? ' active' : ''}`;
        row.style.paddingLeft = `${10 + depth * 16}px`;

        const headEl = document.createElement('div');
        headEl.className = 'yj-toc-row-head';

        const titleEl = document.createElement('div');
        titleEl.className = 'yj-toc-row-title';
        titleEl.textContent = item.label || '章节';
        headEl.appendChild(titleEl);

        const sectionIndex = this.engine.resolveTocSectionIndex(item);
        const pageNumber = computeTocPageNumber({
          sectionIndex,
          sectionTotal: progressInput.sectionTotal,
          isPageBased: progressInput.isPageBased,
          locationTotal: progressInput.locationTotal,
          sectionPrefixSize: sectionIndex !== null ? sectionMetrics.prefixSizes[sectionIndex] : undefined,
          totalSize: sectionMetrics.totalSize,
          sectionFraction: sectionIndex !== null ? sectionMetrics.sectionFractions[sectionIndex] : undefined,
        });
        if (pageNumber !== null) {
          const pageEl = document.createElement('span');
          pageEl.className = 'yj-toc-row-page';
          pageEl.textContent = String(pageNumber);
          headEl.appendChild(pageEl);
        }

        row.appendChild(headEl);

        if (isActive) {
          const curEl = document.createElement('div');
          curEl.className = 'yj-toc-row-current';
          curEl.textContent = `→ 当前读到 ${progressFullText}`;
          row.appendChild(curEl);
        }

        row.onclick = () => {
          this.milestoneTracker?.markNonSequentialJump();
          if (this.mangaScroll) {
            const idx = this.engine.resolveTocHrefToSectionIndex(item);
            this.mangaScroll.goTo(Math.max(0, idx));
          } else {
            void this.engine.goToTocItem(item);
          }
          this.closeSheet();
          this.toggleHud(false);
        };
        body.appendChild(row);
        if (item.subitems?.length) renderTocItems(item.subitems, depth + 1);
      }
    };

    if (toc.length === 0) {
      body.innerHTML = `<div style="text-align:center; padding:24px; color:var(--yj-text-secondary);">本书暂无内嵌目录</div>`;
    } else {
      renderTocItems(toc);
      const targetRow = body.querySelector<HTMLElement>('.yj-toc-row.active');
      if (targetRow) {
        requestAnimationFrame(() => {
          targetRow.scrollIntoView({ block: 'center', behavior: 'auto' });
        });
      }
    }

    panel.querySelector('#yj-sheet-close')?.addEventListener('click', () => this.closeSheet());
    backdrop.appendChild(panel);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeSheet();
    });
    document.body.appendChild(backdrop);
  }

  private openNotesSheet(): void {
    this.closeSheet();
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    this.sheetBackdropEl = backdrop;

    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';

    const render = (restoreScroll: boolean) => {
      panel.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="font-weight:700; font-size:16px;">本书笔记 (${this.annotations.length})</div>
          <button id="yj-sheet-close" class="yj-small-btn">关闭</button>
        </div>
        <div class="yj-sheet-body" id="yj-notes-body"></div>
      `;

      const body = panel.querySelector<HTMLElement>('#yj-notes-body')!;
      const { entries, allCount, thoughtCount, highlightCount } = buildBookNoteEntries(
        this.annotations,
        this.notesSheetFilter
      );
      if (allCount === 0) {
        body.innerHTML = `<div style="text-align:center; padding:24px; color:var(--yj-text-secondary);">本书暂无划线与想法</div>`;
      } else {
        const filterBar = document.createElement('div');
        filterBar.className = 'yj-notes-filter-bar';
        const filters: Array<{ id: BookNotesFilter; label: string }> = [
          { id: 'all', label: `全部 (${allCount})` },
          { id: 'thoughts', label: `想法 (${thoughtCount})` },
          { id: 'highlights', label: `纯划线 (${highlightCount})` },
        ];
        for (const f of filters) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `yj-notes-filter-chip${this.notesSheetFilter === f.id ? ' active' : ''}`;
          chip.textContent = f.label;
          chip.addEventListener('click', () => {
            this.notesSheetFilter = f.id;
            this.notesSheetScrollTop = 0;
            render(false);
          });
          filterBar.appendChild(chip);
        }
        body.appendChild(filterBar);

        if (entries.length === 0) {
          const emptyEl = document.createElement('div');
          emptyEl.style.cssText = 'text-align:center; padding:24px; color:var(--yj-text-secondary);';
          emptyEl.textContent = '暂无符合条件的记录';
          body.appendChild(emptyEl);
        } else {
          const bulbSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.74V16a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-1.26A7 7 0 0 0 12 2z"/></svg>`;
          for (const entry of entries) {
            const ann = entry.annotation;
            const isLast = this.lastClickedNoteId !== null && ann.id === this.lastClickedNoteId;
            const itemEl = document.createElement('div');
            itemEl.className = `yj-note-card ${entry.kind === 'thought' ? 'is-thought' : 'is-highlight'}${isLast ? ' is-last-visited' : ''}`;
            const dateText = new Date(
              entry.kind === 'thought' ? ann.updatedAt || ann.createdAt : ann.createdAt
            ).toLocaleDateString();
            const lastTagHtml = isLast ? `<span class="yj-note-last-tag">上次看到</span>` : '';
            const chapterMeta = `${escapeHtml(ann.chapterTitle || '章节')} · ${dateText}${lastTagHtml}`;

            if (entry.kind === 'thought') {
              const multi = ann.thoughts.length > 1;
              const thoughtsHtml = ann.thoughts
                .map(
                  (t, idx) =>
                    `<div class="yj-note-thought-text">${multi ? `<span class="yj-note-thought-idx">#${idx + 1}</span>` : ''}${escapeHtml(t.content)}</div>`
                )
                .join('');
              itemEl.innerHTML = `
                <div class="yj-note-badge thought">${bulbSvg}</div>
                <div class="yj-note-card-main">
                  <div class="yj-note-thought-list">${thoughtsHtml}</div>
                  <div class="yj-note-quote-ref">“${escapeHtml(ann.selectedText)}”</div>
                  <div class="yj-note-card-meta">
                    <span>${chapterMeta}</span>
                    <button type="button" class="yj-note-action-btn">追评 / 编辑</button>
                  </div>
                </div>
              `;
            } else {
              const dotColor =
                ann.color && ann.color !== 'none'
                  ? HIGHLIGHT_HEX[ann.color]
                  : 'var(--yj-text-secondary)';
              itemEl.innerHTML = `
                <div class="yj-note-badge highlight" style="color:${dotColor}; border-color:${dotColor}33; background:${dotColor}14;">A</div>
                <div class="yj-note-card-main">
                  <div class="yj-note-highlight-text">${escapeHtml(ann.selectedText)}</div>
                  <div class="yj-note-card-meta">
                    <span>${chapterMeta}</span>
                    <button type="button" class="yj-note-action-btn">写想法</button>
                  </div>
                </div>
              `;
            }

            itemEl.querySelector('.yj-note-action-btn')?.addEventListener('click', (e) => {
              e.stopPropagation();
              this.notesSheetScrollTop = body.scrollTop;
              this.lastClickedNoteId = ann.id;
              this.openCommentDrawer(ann);
            });

            itemEl.onclick = async () => {
              this.notesSheetScrollTop = body.scrollTop;
              this.lastClickedNoteId = ann.id;
              this.closeSheet();
              this.milestoneTracker?.markNonSequentialJump();
              if (ann.cfi) {
                const ok = await this.engine.goTo(ann.cfi);
                if (!ok) await this.engine.goTo(ann.sectionIndex);
              } else {
                await this.engine.goTo(ann.sectionIndex);
              }
            };
            body.appendChild(itemEl);
          }
        }
      }

      body.addEventListener(
        'scroll',
        () => {
          this.notesSheetScrollTop = body.scrollTop;
        },
        { passive: true }
      );

      if (restoreScroll && this.notesSheetScrollTop > 0) {
        const targetScroll = this.notesSheetScrollTop;
        requestAnimationFrame(() => {
          body.scrollTop = targetScroll;
          requestAnimationFrame(() => {
            body.scrollTop = targetScroll;
          });
        });
      }

      panel.querySelector('#yj-sheet-close')?.addEventListener('click', () => {
        this.notesSheetScrollTop = body.scrollTop;
        this.closeSheet();
      });
    };

    backdrop.appendChild(panel);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        const body = panel.querySelector<HTMLElement>('#yj-notes-body');
        if (body) this.notesSheetScrollTop = body.scrollTop;
        this.closeSheet();
      }
    });
    render(true);
    document.body.appendChild(backdrop);
  }

  private openMangaSheet(): void {
    this.closeSheet();
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    this.sheetBackdropEl = backdrop;

    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';

    const render = () => {
      const isScroll = Boolean(this.mangaScroll || this.book.mangaScroll);
      panel.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="font-weight:700; font-size:16px;">🖼️ 漫画与固定版式增强</div>
          <button id="yj-sheet-close" class="yj-small-btn">关闭</button>
        </div>
        <div class="yj-sheet-body">
          <div>
            <div style="font-size:12px; color:var(--yj-text-secondary); margin-bottom:6px;">漫画阅读方式</div>
            <div class="yj-seg-group">
              <button id="yj-m-mode-paged" class="yj-seg-btn ${!isScroll ? 'active' : ''}">📖 左右翻页</button>
              <button id="yj-m-mode-scroll" class="yj-seg-btn ${isScroll ? 'active' : ''}">📜 上下连续滚动 (条漫)</button>
            </div>
          </div>
          <label style="display:flex; justify-content:space-between; align-items:center; padding:8px 0;">
            <div>
              <div style="font-weight:600;">开启漫画阅读模式</div>
              <div style="font-size:12px; color:var(--yj-text-secondary);">针对图片版 EPUB / PDF / CBZ 优化</div>
            </div>
            <input id="yj-m-mode" type="checkbox" ${this.book.isMangaMode ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--yj-primary);" />
          </label>
          ${
            !isScroll
              ? `<label style="display:flex; justify-content:space-between; align-items:center; padding:8px 0;">
                  <div>
                    <div style="font-weight:600;">日漫右翻左 (RTL)</div>
                    <div style="font-size:12px; color:var(--yj-text-secondary);">点左侧 / 右滑翻到下一页</div>
                  </div>
                  <input id="yj-m-rtl" type="checkbox" ${this.book.mangaRtl ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--yj-primary);" />
                </label>`
              : ''
          }
          <label style="display:flex; justify-content:space-between; align-items:center; padding:8px 0;">
            <div>
              <div style="font-weight:600;">全屏去白边沉浸黑底</div>
              <div style="font-size:12px; color:var(--yj-text-secondary);">移除页边距，图片满屏贴合</div>
            </div>
            <input id="yj-m-bleed" type="checkbox" ${this.book.mangaBleed ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--yj-primary);" />
          </label>
          <div style="padding:6px 0;">
            <div style="font-size:12px; color:var(--yj-text-secondary); margin-bottom:6px;">
              画面大小 / 缩放（电脑端也支持 <code style="font-size:11px;">Ctrl + 滚轮</code> 或 <code style="font-size:11px;">Ctrl +/-/0</code>）
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <button id="yj-m-zoom-out" class="yj-small-btn" style="flex:1; padding:9px;">🔍 缩小</button>
              <span id="yj-m-zoom-pct" style="min-width:52px; text-align:center; font-weight:700; font-size:13px;">${Math.round(this.getCurrentMediaZoom() * 100)}%</span>
              <button id="yj-m-zoom-in" class="yj-small-btn" style="flex:1; padding:9px;">🔍 放大</button>
              <button id="yj-m-zoom-reset" class="yj-small-btn" style="padding:9px 12px;">还原</button>
            </div>
          </div>
          <div style="padding:6px 0;">
            <div style="font-size:12px; color:var(--yj-text-secondary); margin-bottom:6px;">大跨页双页拼接（当前页 + 相邻页合为一整页）</div>
            <div style="display:flex; gap:8px;">
              <button id="yj-m-spread-prev" class="yj-small-btn" style="flex:1; padding:9px;">← 当前 + 上一页</button>
              <button id="yj-m-spread-next" class="yj-small-btn" style="flex:1; padding:9px;">当前 + 下一页 →</button>
            </div>
          </div>
          <div style="display:flex; gap:10px; padding-top:6px;">
            <button id="yj-m-page-note" class="yj-pill-btn-primary" style="flex:1; padding:10px;">💬 写本页说批注</button>
          </div>
        </div>
      `;

      panel.querySelector('#yj-sheet-close')?.addEventListener('click', () => this.closeSheet());
      panel.querySelector('#yj-m-mode-paged')?.addEventListener('click', async () => {
        if (!this.mangaScroll && !this.book.mangaScroll) return;
        this.book.mangaScroll = false;
        await saveBook(this.book);
        await this.exitMangaScrollMode();
        render();
      });
      panel.querySelector('#yj-m-mode-scroll')?.addEventListener('click', async () => {
        if (this.mangaScroll) return;
        this.book.mangaScroll = true;
        this.book.isMangaMode = true;
        this.book.wordCount = 0;
        if (!this.book.category || this.book.category === '其他') {
          this.book.category = '漫画绘本';
        }
        await saveBook(this.book);
        await this.enterMangaScrollMode(this.currentRelocate.index);
        render();
      });
      panel.querySelector('#yj-m-mode')?.addEventListener('change', async (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        this.book.isMangaMode = checked;
        if (checked) {
          if (!this.book.shelfIds.includes('manga')) {
            this.book.shelfIds = [...this.book.shelfIds, 'manga'];
          }
          this.book.wordCount = 0;
          if (!this.book.category || this.book.category === '其他') {
            this.book.category = '漫画绘本';
          }
        } else if (
          this.book.format !== 'cbz' &&
          this.book.category !== '漫画绘本' &&
          !this.book.wordCount
        ) {
          this.book.wordCount = estimateWordCount({
            format: this.book.format,
            fileSize: this.book.fileSize,
            isMangaMode: false,
            category: this.book.category,
          });
        }
        this.manga.isMangaMode = checked;
        await saveBook(this.book);
        this.syncBottomHudButtons();
        this.updateFixedPageFab();
        render();
      });
      panel.querySelector('#yj-m-rtl')?.addEventListener('change', async (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        this.book.mangaRtl = checked;
        if (checked) {
          this.book.isMangaMode = true;
          this.book.wordCount = 0;
          if (!this.book.category || this.book.category === '其他') {
            this.book.category = '漫画绘本';
          }
        }
        this.manga.setRtl(checked, this.engine.view);
        await saveBook(this.book);
        render();
      });
      panel.querySelector('#yj-m-bleed')?.addEventListener('change', async (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        this.book.mangaBleed = checked;
        if (checked) {
          this.book.isMangaMode = true;
          this.book.wordCount = 0;
          if (!this.book.category || this.book.category === '其他') {
            this.book.category = '漫画绘本';
          }
        }
        this.manga.mangaBleed = checked;
        this.mangaScroll?.setBleed(checked);
        this.applyAppThemeToShell();
        this.engine.applySettings(this.settings, checked);
        this.engine.expandView();
        await saveBook(this.book);
        render();
      });
      panel.querySelector('#yj-m-spread-prev')?.addEventListener('click', () => {
        this.closeSheet();
        void this.openSpreadModal('prev');
      });
      panel.querySelector('#yj-m-spread-next')?.addEventListener('click', () => {
        this.closeSheet();
        void this.openSpreadModal('next');
      });
      panel.querySelector('#yj-m-zoom-out')?.addEventListener('click', () => {
        this.adjustMediaZoom(-0.1);
      });
      panel.querySelector('#yj-m-zoom-in')?.addEventListener('click', () => {
        this.adjustMediaZoom(0.1);
      });
      panel.querySelector('#yj-m-zoom-reset')?.addEventListener('click', () => {
        this.resetMediaZoom();
      });
      panel.querySelector('#yj-m-page-note')?.addEventListener('click', () => {
        this.closeSheet();
        this.openFixedPageCommentDrawer(this.currentRelocate.index);
      });
    };

    backdrop.appendChild(panel);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeSheet();
    });
    render();
    document.body.appendChild(backdrop);
  }

  private openSettingsSheet(): void {
    this.closeSheet();
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    this.sheetBackdropEl = backdrop;

    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';

    const render = () => {
      panel.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="font-weight:700; font-size:16px;">Aa 阅读排版设置</div>
          <button id="yj-sheet-close" class="yj-small-btn">完成</button>
        </div>
        <div class="yj-sheet-body">
          <div style="display:flex; gap:8px;">
            ${(
              [
                ['light', '纯白', '#fff', '#1c1c1e'],
                ['sepia', '羊皮纸', '#f4ecd8', '#3b2e1e'],
                ['mist', '护眼绿', '#e3ece6', '#243028'],
                ['dark', '暗夜黑', '#141416', '#d4d4d8'],
              ] as const
            )
              .map(
                ([key, label, bg, fg]) =>
                  `<button class="yj-theme-chip ${this.settings.theme === key ? 'active' : ''}" data-theme="${key}" style="background:${bg}; color:${fg};">${label}</button>`
              )
              .join('')}
          </div>

          <div style="display:flex; align-items:center; justify-content:space-between;">
            <span>字号大小 (${this.settings.fontSize}px)</span>
            <div style="display:flex; gap:8px;">
              <button id="yj-fs-dec" class="yj-small-btn">A-</button>
              <button id="yj-fs-inc" class="yj-small-btn">A+</button>
            </div>
          </div>

          <div>
            <div style="font-size:12px; color:var(--yj-text-secondary); margin-bottom:6px;">翻页动画与阅读方式</div>
            <div class="yj-seg-group">
              ${(
                [
                  ['curl', '仿真翻页'],
                  ['slide', '左右滑动'],
                  ['none', '无动画'],
                  ['scrolled', '上下滚动'],
                ] as const
              )
                .map(([key, label]) => {
                  const isActive =
                    key === 'scrolled'
                      ? Boolean(this.book.mangaScroll || this.settings.flow === 'scrolled')
                      : !this.book.mangaScroll &&
                        this.settings.flow === 'paginated' &&
                        this.settings.pageTurnMode === key;
                  return `<button class="yj-seg-btn yj-turnmode-btn ${isActive ? 'active' : ''}" data-mode="${key}">${label}</button>`;
                })
                .join('')}
            </div>
          </div>

          <div style="display:flex; align-items:center; justify-content:space-between;">
            <span>阅读字体</span>
            <div style="display:flex; gap:6px;">
              ${(
                [
                  ['system', '原书'],
                  ['songti', '宋体'],
                  ['kaiti', '楷体'],
                  ['hei', '黑体'],
                ] as const
              )
                .map(
                  ([key, label]) =>
                    `<button class="yj-small-btn yj-font-btn" data-font="${key}" style="${this.settings.fontFamily === key ? 'background:var(--yj-primary);color:#fff;' : ''}">${label}</button>`
                )
                .join('')}
            </div>
          </div>

          <label style="display:flex; justify-content:space-between; align-items:center;">
            <span>显示起点式「本章说」段尾气泡</span>
            <input id="yj-s-badges" type="checkbox" ${this.settings.showQidianBadges ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--yj-primary);" />
          </label>
          ${
            !this.shouldShowMangaButton()
              ? `<button id="yj-open-manga-from-settings" type="button" class="yj-small-btn" style="width:100%; padding:10px; text-align:center; color:var(--yj-text-secondary);">切换到漫画 / 固定版式模式 →</button>`
              : ''
          }
        </div>
      `;

      panel.querySelector('#yj-sheet-close')?.addEventListener('click', () => this.closeSheet());
      panel.querySelector('#yj-open-manga-from-settings')?.addEventListener('click', () => this.openMangaSheet());

      panel.querySelectorAll('.yj-theme-chip').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const prevTheme = this.settings.theme;
          this.settings.theme = (btn as HTMLElement).dataset.theme as ReaderSettings['theme'];
          await this.applyAndPersistSettings();
          this.syncBottomHudButtons();
          if (this.settings.theme === 'dark' && prevTheme !== 'dark') {
            void recordAchievementAction('darkModeUsed');
          }
          render();
        });
      });

      panel.querySelector('#yj-fs-dec')?.addEventListener('click', async () => {
        this.settings.fontSize = Math.max(12, this.settings.fontSize - 2);
        await this.applyAndPersistSettings();
        render();
      });

      panel.querySelector('#yj-fs-inc')?.addEventListener('click', async () => {
        this.settings.fontSize = Math.min(34, this.settings.fontSize + 2);
        await this.applyAndPersistSettings();
        render();
      });

      panel.querySelectorAll('.yj-turnmode-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          this.forceResetCurl();
          const mode = (btn as HTMLElement).dataset.mode as 'curl' | 'slide' | 'none' | 'scrolled';
          if (mode === 'scrolled') {
            if (this.engine.isFixedLayout() || this.book.isMangaMode) {
              this.book.mangaScroll = true;
              await saveBook(this.book);
              await this.enterMangaScrollMode(this.currentRelocate.index);
            } else {
              this.settings.flow = 'scrolled';
              await this.applyAndPersistSettings();
            }
          } else {
            if (this.book.mangaScroll) {
              this.book.mangaScroll = false;
              await saveBook(this.book);
              await this.exitMangaScrollMode();
            }
            this.settings.flow = 'paginated';
            this.settings.pageTurnMode = mode;
            await this.applyAndPersistSettings();
          }
          render();
        });
      });

      panel.querySelectorAll('.yj-font-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          this.settings.fontFamily = (btn as HTMLElement).dataset.font as ReaderSettings['fontFamily'];
          await this.applyAndPersistSettings();
          render();
        });
      });

      panel.querySelector('#yj-s-badges')?.addEventListener('change', async (e) => {
        this.settings.showQidianBadges = (e.target as HTMLInputElement).checked;
        this.qidian.setShowBadges(this.settings.showQidianBadges);
        this.topHudEl.querySelector('#yj-rd-para-mode')?.classList.toggle('active', this.settings.showQidianBadges);
        await saveReaderSettings(this.settings);
      });
    };

    backdrop.appendChild(panel);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeSheet();
    });
    render();
    document.body.appendChild(backdrop);
  }

  private openSearchSheet(): void {
    void recordAchievementAction('searchUsed');
    this.closeSheet();
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    this.sheetBackdropEl = backdrop;

    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';
    panel.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div style="font-weight:700; font-size:16px;">🔍 书内全文搜索</div>
        <button id="yj-sheet-close" class="yj-small-btn">关闭</button>
      </div>
      <div style="display:flex; gap:8px;">
        <input id="yj-inbook-q" type="search" placeholder="输入字、词或段落搜索本书..." value="${escapeHtml(this.activeSearchQuery)}" style="flex:1; padding:9px 12px; border-radius:10px; border:1px solid var(--yj-border); background:var(--yj-bg); color:var(--yj-text-primary); outline:none;" />
        <button id="yj-inbook-go" class="yj-pill-btn-primary">搜索</button>
      </div>
      <div class="yj-sheet-body" id="yj-search-results">
        <div style="text-align:center; padding:20px; color:var(--yj-text-secondary); font-size:13px;">输入词语开始搜索</div>
      </div>
    `;

    backdrop.appendChild(panel);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        this.closeSheet();
      }
    });
    panel.querySelector('#yj-sheet-close')?.addEventListener('click', () => {
      this.closeSheet();
    });

    const renderMatches = (q: string, matches: BookSearchHit[]) => {
      const resEl = panel.querySelector('#yj-search-results')!;
      resEl.innerHTML = '';
      if (matches.length === 0) {
        resEl.innerHTML = `<div style="text-align:center; padding:20px; color:var(--yj-text-secondary);">未找到包含“${escapeHtml(q)}”的段落</div>`;
        return;
      }
      matches.forEach((hit, idx) => {
        const item = document.createElement('div');
        item.className = 'yj-floor-item';
        item.style.cursor = 'pointer';
        item.innerHTML = `
          <div style="font-size:11px; color:var(--yj-primary); display:flex; justify-content:space-between;">
            <span>${escapeHtml(hit.chapterTitle)}</span>
            <span>#${idx + 1}</span>
          </div>
          <div style="font-size:13px; line-height:1.5;">
            ${escapeHtml(hit.excerptBefore)}<mark class="yj-mark">${escapeHtml(hit.matchText)}</mark>${escapeHtml(hit.excerptAfter)}
          </div>`;
        item.onclick = () => {
          this.closeSheet();
          this.toggleHud(false);
          this.activateSearchStepper(q, matches, idx);
        };
        resEl.appendChild(item);
      });
    };

    const runSearch = async () => {
      const q = (panel.querySelector('#yj-inbook-q') as HTMLInputElement)?.value.trim();
      const resEl = panel.querySelector('#yj-search-results')!;
      if (!q) return;
      resEl.innerHTML = `<div style="text-align:center; padding:20px; color:var(--yj-text-secondary);">正在检索中...</div>`;
      const matches = await this.engine.searchFast(q);
      renderMatches(q, matches);
    };

    panel.querySelector('#yj-inbook-go')?.addEventListener('click', () => void runSearch());
    panel.querySelector('#yj-inbook-q')?.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') void runSearch();
    });

    if (this.activeSearchMatches.length > 0 && this.activeSearchQuery) {
      renderMatches(this.activeSearchQuery, this.activeSearchMatches);
    }

    document.body.appendChild(backdrop);
  }

  private activateSearchStepper(query: string, matches: BookSearchHit[], index: number): void {
    this.activeSearchQuery = query;
    this.activeSearchMatches = matches;
    this.jumpToSearchMatch(index);
  }

  private jumpToSearchMatch(index: number): void {
    const len = this.activeSearchMatches.length;
    if (len === 0) return;
    this.milestoneTracker?.markNonSequentialJump();
    this.activeSearchIndex = ((index % len) + len) % len;
    const hit = this.activeSearchMatches[this.activeSearchIndex];
    if (this.mangaScroll) {
      this.mangaScroll.goTo(hit.sectionIndex);
    } else {
      void this.engine.goToSearchHit(hit);
    }
    this.renderSearchStepper();
  }

  private renderSearchStepper(): void {
    if (this.activeSearchMatches.length === 0) {
      this.closeSearchStepper();
      return;
    }
    if (!this.searchStepperEl) {
      const el = document.createElement('div');
      el.className = 'yj-search-stepper';
      this.stageEl.appendChild(el);
      this.searchStepperEl = el;
    }

    const total = this.activeSearchMatches.length;
    const cur = this.activeSearchIndex + 1;
    const hit = this.activeSearchMatches[this.activeSearchIndex];

    this.searchStepperEl.innerHTML = `
      <div class="yj-stepper-top">
        <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
          🔍 “${escapeHtml(this.activeSearchQuery)}” · 第 <b>${cur}/${total}</b> 处 (${escapeHtml(hit.chapterTitle)})
        </span>
        <div style="display:flex; gap:6px; flex-shrink:0;">
          <button id="yj-step-list" class="yj-stepper-btn" style="padding:3px 8px;">列表</button>
          <button id="yj-step-close" class="yj-stepper-btn" style="padding:3px 8px;">✕ 退出</button>
        </div>
      </div>
      <div class="yj-stepper-actions">
        <button id="yj-step-prev" class="yj-stepper-btn">◀ 上一处</button>
        <button id="yj-step-next" class="yj-stepper-btn primary">下一处 ▶</button>
        <button id="yj-step-next-para" class="yj-stepper-btn">下一段/翻页 ⤵</button>
      </div>
    `;

    this.searchStepperEl.querySelector('#yj-step-prev')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.jumpToSearchMatch(this.activeSearchIndex - 1);
    });
    this.searchStepperEl.querySelector('#yj-step-next')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.jumpToSearchMatch(this.activeSearchIndex + 1);
    });
    this.searchStepperEl.querySelector('#yj-step-next-para')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.engine.next();
    });
    this.searchStepperEl.querySelector('#yj-step-list')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openSearchSheet();
    });
    this.searchStepperEl.querySelector('#yj-step-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeSearchStepper();
    });
  }

  private closeSearchStepper(): void {
    this.activeSearchQuery = '';
    this.activeSearchMatches = [];
    this.activeSearchIndex = 0;
    this.engine.clearSearch();
    this.searchStepperEl?.remove();
    this.searchStepperEl = null;
  }

  private async applyAndPersistSettings(): Promise<void> {
    this.applyAppThemeToShell();
    this.engine.applySettings(this.settings, this.book.mangaBleed);
    this.qidian.setTheme(this.settings.theme);
    this.qidian.scheduleRenderBadges();
    this.refreshScrolledChapterNav();
    await saveReaderSettings(this.settings);
  }

  public hasOpenOverlay(): boolean {
    if (this.spreadModal?.isOpen()) {
      this.spreadModal.hide();
      return true;
    }
    if (this.sheetBackdropEl || this.selectionPillEl || this.hudVisible) {
      this.closeSheet();
      this.hideSelectionPill();
      this.toggleHud(false);
      return true;
    }
    return false;
  }

  private closeSheet(): void {
    this.sheetBackdropEl?.remove();
    this.sheetBackdropEl = null;
  }

  private setupNativeSelectionMenuSuppression(): void {
    this.focusGuardAbort?.abort();
    const ctrl = new AbortController();
    this.focusGuardAbort = ctrl;

    const updateSuppression = () => {
      const el = document.activeElement as HTMLElement | null;
      const isEditable = Boolean(
        el &&
          (el.tagName === 'INPUT' ||
            el.tagName === 'TEXTAREA' ||
            el.isContentEditable)
      );
      void setNativeSelectionMenuSuppressed(!isEditable);
    };

    document.addEventListener('focusin', updateSuppression, { signal: ctrl.signal });
    document.addEventListener(
      'focusout',
      () => {
        setTimeout(updateSuppression, 0);
      },
      { signal: ctrl.signal }
    );
    void setNativeSelectionMenuSuppressed(true);
  }

  private ensureLoadingOverlayStyles(): void {
    const id = 'yj-reader-loading-styles';
    if (document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = `
      .yj-reader-loading {
        position: absolute;
        inset: 0;
        z-index: 60;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 14px;
        padding: 28px 24px;
        box-sizing: border-box;
        background: var(--yj-bg, #ffffff);
        color: var(--yj-text-primary, #1c1c1e);
        text-align: center;
      }
      .yj-reader-loading.is-dark {
        background: #0d0d0f;
        color: #f4f4f5;
      }
      .yj-rl-cover {
        width: 96px;
        height: 134px;
        border-radius: 10px;
        object-fit: cover;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.22);
      }
      .yj-rl-title {
        font-size: 16px;
        font-weight: 700;
        max-width: 320px;
        line-height: 1.4;
      }
      .yj-rl-row {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        opacity: 0.9;
      }
      .yj-rl-spinner {
        width: 15px;
        height: 15px;
        border: 2px solid rgba(59, 130, 246, 0.28);
        border-top-color: #3b82f6;
        border-radius: 50%;
        animation: yj-rl-spin 0.8s linear infinite;
        flex-shrink: 0;
      }
      @keyframes yj-rl-spin {
        to { transform: rotate(360deg); }
      }
      .yj-rl-bar {
        width: min(280px, 76vw);
        height: 6px;
        border-radius: 999px;
        background: rgba(128, 128, 140, 0.24);
        overflow: hidden;
        position: relative;
      }
      .yj-rl-fill {
        height: 100%;
        width: 0%;
        border-radius: 999px;
        background: linear-gradient(90deg, #3b82f6, #60a5fa);
        transition: width 120ms ease;
      }
      .yj-rl-bar.is-indeterminate .yj-rl-fill {
        width: 38%;
        position: absolute;
        left: 0;
        top: 0;
        animation: yj-rl-indet 1.3s ease-in-out infinite;
      }
      @keyframes yj-rl-indet {
        0% { transform: translateX(-110%); }
        100% { transform: translateX(280%); }
      }
      .yj-rl-sub {
        font-size: 12px;
        opacity: 0.72;
        max-width: 320px;
        line-height: 1.5;
        min-height: 18px;
      }
    `;
    document.head.appendChild(style);
  }

  private showLoadingOverlay(statusText: string, subText = ''): void {
    this.ensureLoadingOverlayStyles();
    this.hideLoadingOverlay();
    const el = document.createElement('div');
    const isDark = this.settings.theme === 'dark' || Boolean(this.book.mangaBleed);
    el.className = `yj-reader-loading${isDark ? ' is-dark' : ''}`;
    const coverHtml = this.book.coverDataUrl
      ? `<img class="yj-rl-cover" src="${escapeHtml(this.book.coverDataUrl)}" alt="" />`
      : '';
    el.innerHTML = `
      ${coverHtml}
      <div class="yj-rl-title">${escapeHtml(this.book.title)}</div>
      <div class="yj-rl-row">
        <span class="yj-rl-spinner"></span>
        <span id="yj-rl-status">${escapeHtml(statusText)}</span>
      </div>
      <div class="yj-rl-bar is-indeterminate" id="yj-rl-bar">
        <div class="yj-rl-fill" id="yj-rl-fill"></div>
      </div>
      <div class="yj-rl-sub" id="yj-rl-sub">${escapeHtml(subText)}</div>
      <div id="yj-rl-slow-hint" style="display:none;margin-top:4px;padding:7px 12px;border-radius:10px;background:rgba(245,158,11,0.12);color:#d97706;font-size:12px;line-height:1.5;max-width:320px;text-align:center;"></div>
      <button type="button" id="yj-rl-cancel" class="yj-small-btn" style="margin-top:6px;">← 返回书架</button>
    `;
    el.querySelector('#yj-rl-cancel')?.addEventListener('click', () => this.close());
    this.stageEl.appendChild(el);
    this.loadingOverlayEl = el;
    if (!isNativeAndroid() && isLanClientActive()) {
      this.loadingSlowTimer = setTimeout(() => {
        if (this.isClosed || this.loadingOverlayEl !== el) return;
        const hintEl = el.querySelector<HTMLElement>('#yj-rl-slow-hint');
        if (hintEl) {
          hintEl.textContent = '手机响应较慢，可能已息屏休眠，唤醒手机后会自动继续…';
          hintEl.style.display = 'block';
        }
      }, 5000);
    }
  }

  private setLoadingState(statusText: string, subText: string, percent: number | null): void {
    const el = this.loadingOverlayEl;
    if (!el) return;
    const statusEl = el.querySelector<HTMLElement>('#yj-rl-status');
    const subEl = el.querySelector<HTMLElement>('#yj-rl-sub');
    const barEl = el.querySelector<HTMLElement>('#yj-rl-bar');
    const fillEl = el.querySelector<HTMLElement>('#yj-rl-fill');
    if (statusEl) statusEl.textContent = statusText;
    if (subEl) subEl.textContent = subText;
    if (barEl && fillEl) {
      if (percent === null || !Number.isFinite(percent)) {
        barEl.classList.add('is-indeterminate');
        fillEl.style.width = '';
      } else {
        barEl.classList.remove('is-indeterminate');
        fillEl.style.width = `${Math.max(2, Math.min(100, Math.round(percent)))}%`;
      }
    }
  }

  private updateLoadingProgress(loaded: number, total: number, startedAt: number, prefix: string): void {
    const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
    const speedMbps = loaded / 1024 / 1024 / elapsedSec;
    const loadedMb = (loaded / 1024 / 1024).toFixed(1);
    if (total > 0) {
      const pct = Math.min(100, Math.round((loaded / total) * 100));
      const totalMb = (total / 1024 / 1024).toFixed(1);
      this.setLoadingState(`${prefix} ${pct}%`, `${loadedMb} MB / ${totalMb} MB · ${speedMbps.toFixed(1)} MB/s`, pct);
    } else {
      this.setLoadingState(prefix, `已接收 ${loadedMb} MB · ${speedMbps.toFixed(1)} MB/s`, null);
    }
  }

  private hideLoadingOverlay(): void {
    if (this.loadingSlowTimer) {
      clearTimeout(this.loadingSlowTimer);
      this.loadingSlowTimer = null;
    }
    if (this.loadingOverlayEl) {
      this.loadingOverlayEl.remove();
      this.loadingOverlayEl = null;
    }
  }

  private maybeShowFirstReadGuide(): void {
    const GUIDE_KEY = 'yj_reader_guide_seen_v1';
    try {
      if (localStorage.getItem(GUIDE_KEY) === '1') return;
      localStorage.setItem(GUIDE_KEY, '1');
    } catch {
      return;
    }
    const tip = document.createElement('div');
    tip.style.cssText =
      'position:absolute;left:50%;bottom:calc(36px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:45;background:rgba(15,23,42,0.88);color:#fff;padding:9px 16px;border-radius:999px;font-size:12px;white-space:nowrap;max-width:calc(100% - 28px);overflow:hidden;text-overflow:ellipsis;box-shadow:0 6px 20px rgba(0,0,0,0.28);cursor:pointer;';
    tip.textContent = isNativeAndroid()
      ? '轻点屏幕中间唤出工具栏与目录 · 左右滑动翻页'
      : '点击画面中间唤出工具栏 · 支持键盘 ← / → / 空格 翻页';
    const dismiss = () => tip.remove();
    tip.addEventListener('click', dismiss);
    this.stageEl.appendChild(tip);
    window.setTimeout(dismiss, 5500);
  }

  public close(): void {
    this.isClosed = true;
    this.mountAbortCtrl?.abort();
    this.mountAbortCtrl = null;
    this.activeRangeFile?.abort();
    this.activeRangeFile = null;
    this.prewarmedIndices.clear();
    this.hideLoadingOverlay();
    this.focusGuardAbort?.abort();
    this.focusGuardAbort = null;
    this.desktopInputAbort?.abort();
    this.desktopInputAbort = null;
    void setNativeSelectionMenuSuppressed(false);
    if (this.saveProgressTimer) clearTimeout(this.saveProgressTimer);
    if (this.scrolledArmResetTimer) clearTimeout(this.scrolledArmResetTimer);
    if (this.scrolledToastTimer) clearTimeout(this.scrolledToastTimer);
    if (this.zoomBarHideTimer) clearTimeout(this.zoomBarHideTimer);
    if (this.zoomBarRemoveTimer) clearTimeout(this.zoomBarRemoveTimer);
    this.zoomBarEl?.remove();
    this.zoomBarEl = null;
    this.scrolledToastEl?.remove();
    this.scrolledToastEl = null;
    const trackerStop = this.readingTracker.stop();
    if (isLanClientActive()) {
      void pushStateToPhone();
      void trackerStop.finally(() => {
        void pushStateToPhone();
      });
    } else {
      void trackerStop;
    }
    this.finishBannerEl?.remove();
    this.finishBannerEl = null;
    this.clearMilestoneEtaBanner();
    for (const ctrl of this.docCurlAborts.values()) ctrl.abort();
    this.docCurlAborts.clear();
    this.curlSafetyAbort?.abort();
    this.curlSafetyAbort = null;
    this.forceResetCurl();
    this.spreadModal?.hide();
    this.spreadModal = null;
    this.pageCurl.destroy();
    this.mangaScroll?.destroy();
    this.mangaScroll = null;
    this.mangaScrollHostEl?.remove();
    this.mangaScrollHostEl = null;
    this.closeSearchStepper();
    this.closeSheet();
    this.closePcTocSidebar();
    this.hideSelectionPill();
    this.qidian.destroy();
    this.manga.destroy();
    this.engine.destroy();
    this.host.innerHTML = '';
    this.callbacks.onExit();
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
