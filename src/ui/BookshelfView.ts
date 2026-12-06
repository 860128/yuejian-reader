import { BookRecord, BookshelfSortTab, ProgressBucket, ShelfGroup } from '../types/models';
import {
  BOOK_CATEGORIES,
  estimateWordCount,
  formatWordCount,
  getProgressBucket,
  isMangaBook,
} from '../services/bookClassifier';
import { getAllBooks, getAllShelves, saveBook, saveShelf } from '../services/db';
import { isLanClientActive } from '../services/lanSync';
import { recordAchievementAction } from '../services/achievements';

const CHUNK_SIZE = 60;
const STYLE_ELEMENT_ID = 'yj-wr-bookshelf-styles';

export interface BookshelfCallbacks {
  onOpenBook?: (book: BookRecord) => void;
  onImportLocal?: () => void;
  onOpenWifi?: () => void;
  onOpenGlobalSearch?: (initialQuery?: string) => void;
  onDeleteBook?: (book: BookRecord, opts?: { keepFile?: boolean }) => Promise<void> | void;
  onRestoreBook?: (book: BookRecord) => Promise<void> | void;
}

interface SubViewState {
  type: 'progress' | 'category' | 'shelf' | 'removed';
  id: string;
  title: string;
}

const SORT_TABS: ReadonlyArray<{ id: BookshelfSortTab; label: string }> = [
  { id: 'default', label: '默认' },
  { id: 'progress', label: '进度' },
  { id: 'title', label: '书名' },
  { id: 'category', label: '分类' },
  { id: 'wordCount', label: '字数' },
  { id: 'shelves', label: '书单' },
];

const PROGRESS_BUCKETS: ReadonlyArray<{ id: ProgressBucket; title: string }> = [
  { id: 'unread', title: '尚未阅读' },
  { id: 'started', title: '刚开始读' },
  { id: 'reading', title: '正在阅读' },
  { id: 'finished', title: '已读完' },
];

export class BookshelfView {
  private container: HTMLElement;
  private books: BookRecord[] = [];
  private removedKeptBooks: BookRecord[] = [];
  private shelves: ShelfGroup[] = [];
  private activeTab: BookshelfSortTab = 'default';
  private subView: SubViewState | null = null;
  private searchQuery = '';
  private viewMode: 'grid' | 'list' = 'grid';
  private isBatchMode = false;
  private selectedBookIds = new Set<string>();
  private renderedCount = CHUNK_SIZE;
  private observer: IntersectionObserver | null = null;
  private callbacks: BookshelfCallbacks;

  private activeSheetEl: HTMLElement | null = null;
  private stageEl: HTMLElement | null = null;
  private batchBarHostEl: HTMLElement | null = null;
  private batchBtnEl: HTMLButtonElement | null = null;
  private searchAchievementRecorded = false;
  private searchAchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: HTMLElement, callbacks: BookshelfCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public async mount(): Promise<void> {
    this.ensureStyles();
    await this.refreshData();
    this.render();
  }

  public async refreshData(): Promise<void> {
    const [allBooks, shelves] = await Promise.all([
      getAllBooks({ includeRemoved: true }),
      getAllShelves(),
    ]);
    this.books = allBooks
      .filter((b) => !b.isRemoved)
      .sort((a, b) => (b.lastReadAt || b.addedAt) - (a.lastReadAt || a.addedAt));
    this.removedKeptBooks = allBooks
      .filter((b) => Boolean(b.isRemoved && b.fileKept))
      .sort((a, b) => (b.removedAt || 0) - (a.removedAt || 0));
    this.shelves = shelves.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  }

  public async openSubFilter(
    type: 'progress' | 'category' | 'shelf',
    id: string,
    title: string,
  ): Promise<void> {
    this.ensureStyles();
    await this.refreshData();
    this.closeActiveSheet();
    this.isBatchMode = false;
    this.selectedBookIds.clear();
    this.activeTab = type === 'progress' ? 'progress' : type === 'category' ? 'category' : 'shelves';
    this.subView = { type, id, title };
    this.render();
  }

  public handleBack(): boolean {
    if (this.activeSheetEl) {
      this.closeActiveSheet();
      return true;
    }
    if (this.isBatchMode) {
      this.isBatchMode = false;
      this.selectedBookIds.clear();
      this.render();
      return true;
    }
    if (this.subView) {
      this.subView = null;
      this.render();
      return true;
    }
    return false;
  }

  public render(): void {
    this.ensureStyles();
    this.observer?.disconnect();
    this.observer = null;
    this.renderedCount = CHUNK_SIZE;
    this.container.innerHTML = '';

    const root = document.createElement('div');
    root.className = 'yj-bookshelf-container yj-wr-bookshelf';

    if (this.subView) {
      root.appendChild(this.buildSubViewHeader());
    } else {
      root.appendChild(this.buildTopHeader());
    }

    const batchBarHost = document.createElement('div');
    this.batchBarHostEl = batchBarHost;
    root.appendChild(batchBarHost);
    this.renderBatchBar();

    const booksStage = document.createElement('div');
    booksStage.id = 'yj-books-stage';
    this.stageEl = booksStage;
    root.appendChild(booksStage);

    this.container.appendChild(root);
    this.renderStageContent();
  }

  private buildTopHeader(): HTMLElement {
    const stickyTop = document.createElement('div');
    stickyTop.className = 'yj-wr-sticky-top';

    // Row 1: Search + WiFi Capsule
    const searchWrap = document.createElement('div');
    searchWrap.className = 'yj-wr-search-wrap';

    const capsule = document.createElement('div');
    capsule.className = 'yj-wr-search-capsule';

    const searchIcon = document.createElement('span');
    searchIcon.className = 'yj-wr-search-icon';
    searchIcon.textContent = '🔍';

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.id = 'yj-search-input';
    searchInput.className = 'yj-wr-search-input';
    searchInput.placeholder = '搜索书架或全书正文…';
    searchInput.value = this.searchQuery;

    capsule.appendChild(searchIcon);
    capsule.appendChild(searchInput);
    if (!isLanClientActive()) {
      const divider = document.createElement('span');
      divider.className = 'yj-wr-capsule-divider';

      const wifiBtn = document.createElement('button');
      wifiBtn.type = 'button';
      wifiBtn.id = 'yj-btn-wifi';
      wifiBtn.className = 'yj-wr-wifi-btn';
      wifiBtn.textContent = 'WiFi传书';
      wifiBtn.onclick = () => this.callbacks.onOpenWifi?.();

      capsule.appendChild(divider);
      capsule.appendChild(wifiBtn);
    }
    searchWrap.appendChild(capsule);

    const deepHint = document.createElement('button');
    deepHint.type = 'button';
    deepHint.id = 'yj-deep-search-hint';
    deepHint.className = 'yj-wr-deep-hint';
    const updateDeepHint = () => {
      const q = this.searchQuery.trim();
      if (q) {
        deepHint.style.display = 'block';
        deepHint.textContent = `🔎 在全部藏书正文中深度搜索「${q}」 →`;
      } else {
        deepHint.style.display = 'none';
      }
    };
    deepHint.onclick = () => this.callbacks.onOpenGlobalSearch?.(this.searchQuery.trim());
    updateDeepHint();
    searchWrap.appendChild(deepHint);
    stickyTop.appendChild(searchWrap);

    // Row 2: Clean Header
    const headerRow = document.createElement('div');
    headerRow.className = 'yj-wr-header';
    headerRow.innerHTML = `
      <div class="yj-wr-title-group">
        <span class="yj-wr-title">书架</span>
        <span class="yj-wr-count">(${this.books.length} 本)</span>
      </div>
      <div class="yj-wr-header-actions">
        <button type="button" id="yj-btn-viewmode" class="yj-wr-icon-btn" title="切换视图">${this.viewMode === 'grid' ? '☰' : '⊞'}</button>
        <button type="button" id="yj-btn-import" class="yj-wr-text-btn">⊕ 导入</button>
        <button type="button" id="yj-btn-batch" class="yj-wr-text-btn ${this.isBatchMode ? 'active' : ''}">${this.isBatchMode ? '完成' : '✓ 选择'}</button>
      </div>
    `;
    stickyTop.appendChild(headerRow);

    this.batchBtnEl = headerRow.querySelector('#yj-btn-batch');
    headerRow.querySelector('#yj-btn-viewmode')?.addEventListener('click', () => {
      this.viewMode = this.viewMode === 'grid' ? 'list' : 'grid';
      this.render();
    });
    headerRow.querySelector('#yj-btn-import')?.addEventListener('click', () => {
      this.callbacks.onImportLocal?.();
    });
    this.batchBtnEl?.addEventListener('click', () => this.toggleBatchMode());

    // Row 3: Clean Horizontal Text Tabs
    const tabsRow = document.createElement('div');
    tabsRow.className = 'yj-wr-tabs';
    for (const tab of SORT_TABS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `yj-wr-tab ${this.activeTab === tab.id ? 'active' : ''}`;
      btn.textContent = tab.label;
      btn.onclick = () => {
        if (this.activeTab === tab.id && !this.subView) return;
        this.activeTab = tab.id;
        this.subView = null;
        this.isBatchMode = false;
        this.selectedBookIds.clear();
        this.render();
      };
      tabsRow.appendChild(btn);
    }
    stickyTop.appendChild(tabsRow);

    // Search input listener kept outside stage so typing never loses focus
    searchInput.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.renderedCount = CHUNK_SIZE;
      updateDeepHint();
      this.renderStageContent();

      if (!this.searchAchievementRecorded) {
        if (this.searchAchTimer) clearTimeout(this.searchAchTimer);
        if (this.searchQuery.trim().length > 0) {
          this.searchAchTimer = setTimeout(() => {
            if (!this.searchAchievementRecorded && this.searchQuery.trim().length > 0) {
              this.searchAchievementRecorded = true;
              void recordAchievementAction('searchUsed');
            }
          }, 500);
        }
      }
    });

    return stickyTop;
  }

  private buildSubViewHeader(): HTMLElement {
    const header = document.createElement('div');
    header.className = 'yj-subview-header';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.id = 'yj-sub-back';
    backBtn.className = 'yj-subview-back';
    backBtn.setAttribute('aria-label', '返回书架');
    backBtn.textContent = '‹';
    backBtn.onclick = () => {
      this.subView = null;
      this.isBatchMode = false;
      this.selectedBookIds.clear();
      this.render();
    };

    const titleEl = document.createElement('div');
    titleEl.className = 'yj-subview-title';
    titleEl.textContent = this.subView?.title ?? '';

    const batchBtn = document.createElement('button');
    batchBtn.type = 'button';
    batchBtn.id = 'yj-btn-batch';
    batchBtn.className = `yj-wr-text-btn yj-subview-right ${this.isBatchMode ? 'active' : ''}`;
    batchBtn.textContent = this.isBatchMode ? '完成' : '✓ 选择';
    batchBtn.onclick = () => this.toggleBatchMode();
    this.batchBtnEl = batchBtn;

    header.appendChild(backBtn);
    header.appendChild(titleEl);
    header.appendChild(batchBtn);
    return header;
  }

  private toggleBatchMode(): void {
    this.isBatchMode = !this.isBatchMode;
    this.selectedBookIds.clear();
    if (this.isBatchMode && !this.subView && !this.isFlatTab(this.activeTab)) {
      this.activeTab = 'default';
      this.render();
      return;
    }
    if (this.batchBtnEl) {
      this.batchBtnEl.textContent = this.isBatchMode ? '完成' : '✓ 选择';
      this.batchBtnEl.classList.toggle('active', this.isBatchMode);
    }
    this.renderBatchBar();
    this.renderStageContent();
  }

  private renderBatchBar(): void {
    const host = this.batchBarHostEl;
    if (!host) return;
    host.innerHTML = '';
    if (!this.isBatchMode) return;

    const batchBar = document.createElement('div');
    batchBar.className = 'yj-batch-bar yj-wr-batch-bar';
    const currentList = this.getVisibleBookList();
    const allSelected = currentList.length > 0 && currentList.every((b) => this.selectedBookIds.has(b.id));

    batchBar.innerHTML = `
      <span>已选 <b>${this.selectedBookIds.size}</b> 本</span>
      <div class="yj-wr-batch-actions">
        <button type="button" id="yj-batch-select-all" class="yj-small-btn">${allSelected ? '取消全选' : '全选'}</button>
        <button type="button" id="yj-batch-finish" class="yj-small-btn">标记读完</button>
        <button type="button" id="yj-batch-move" class="yj-small-btn">移至书单</button>
        ${this.subView?.type !== 'removed' ? `<button type="button" id="yj-batch-remove" class="yj-small-btn">移出书架</button>` : ''}
        <button type="button" id="yj-batch-delete" class="yj-small-btn danger">删除</button>
      </div>
    `;
    host.appendChild(batchBar);

    batchBar.querySelector('#yj-batch-select-all')?.addEventListener('click', () => {
      const visible = this.getVisibleBookList();
      if (visible.length > 0 && visible.every((b) => this.selectedBookIds.has(b.id))) {
        this.selectedBookIds.clear();
      } else {
        visible.forEach((b) => this.selectedBookIds.add(b.id));
      }
      this.renderBatchBar();
      this.renderStageContent();
    });

    batchBar.querySelector('#yj-batch-finish')?.addEventListener('click', () => {
      void this.handleBatchMarkFinished();
    });

    batchBar.querySelector('#yj-batch-move')?.addEventListener('click', () => {
      this.openBatchMoveShelfSheet();
    });

    batchBar.querySelector('#yj-batch-remove')?.addEventListener('click', () => {
      this.handleBatchDelete('removeFromShelf');
    });

    batchBar.querySelector('#yj-batch-delete')?.addEventListener('click', () => {
      this.handleBatchDelete('deleteFile');
    });
  }

  private renderStageContent(): void {
    const stage = this.stageEl;
    if (!stage) return;
    this.observer?.disconnect();
    this.observer = null;
    stage.innerHTML = '';

    // Search query active on top-level view immediately filters flat book list
    if (!this.subView && this.searchQuery.trim().length > 0) {
      const books = this.getVisibleBookList();
      if (books.length > 0) {
        const hint = document.createElement('div');
        hint.className = 'yj-wr-search-count';
        hint.textContent = `书架匹配 ${books.length} 本`;
        stage.appendChild(hint);
      }
      this.renderBookCollection(stage, books, '未在书架找到匹配的书籍，可点击上方深度搜索全书正文');
      return;
    }

    if (this.subView) {
      const books = this.getVisibleBookList();
      if (this.subView.type === 'removed') {
        const banner = document.createElement('div');
        banner.style.cssText =
          'margin: 0 0 12px; padding: 10px 12px; border-radius: 10px; background: var(--yj-surface); border: 1px solid var(--yj-border); font-size: 12px; line-height: 1.5; color: var(--yj-text-secondary);';
        banner.textContent =
          '以下书籍已从主书架隐藏（假删除），本地书籍文件、笔记与统计仍保留。可直接点开阅读，或长按 / 点击「···」放回书架。';
        stage.appendChild(banner);
        this.renderBookCollection(stage, books, '暂无已移出书架的书籍');
      } else {
        this.renderBookCollection(stage, books, '该分组暂无书籍');
      }
      return;
    }

    if (this.activeTab === 'progress') {
      this.renderProgressStacks(stage);
      return;
    }

    if (this.activeTab === 'category') {
      this.renderCategoryStacks(stage);
      return;
    }

    if (this.activeTab === 'shelves') {
      this.renderShelfStacks(stage);
      return;
    }

    const books = this.getVisibleBookList();
    this.renderBookCollection(stage, books);
  }

  private isFlatTab(tab: BookshelfSortTab): boolean {
    return tab === 'default' || tab === 'title' || tab === 'wordCount';
  }

  private getVisibleBookList(): BookRecord[] {
    let list: BookRecord[];
    if (this.subView) {
      const { type, id } = this.subView;
      if (type === 'removed') {
        return [...this.removedKeptBooks];
      }
      if (type === 'progress') {
        list = this.books.filter((b) => {
          const bucket = getProgressBucket(b);
          if (id === 'reading-active') {
            return bucket === 'started' || bucket === 'reading';
          }
          return bucket === id;
        });
      } else if (type === 'category') {
        list = this.books.filter((b) => (b.category || '其他') === id);
      } else {
        list = this.books.filter((b) => b.shelfIds.includes(id));
      }
      return list.sort((a, b) => (b.lastReadAt || b.addedAt) - (a.lastReadAt || a.addedAt));
    }

    const q = this.searchQuery.trim().toLowerCase();
    list = q
      ? this.books.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            b.author.toLowerCase().includes(q) ||
            b.format.toLowerCase().includes(q) ||
            (b.category && b.category.toLowerCase().includes(q)) ||
            (b.publisher && b.publisher.toLowerCase().includes(q)),
        )
      : [...this.books];

    if (this.activeTab === 'title') {
      list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    } else if (this.activeTab === 'wordCount') {
      list.sort((a, b) => {
        const aWord = isMangaBook(a) ? -1 : a.wordCount || 0;
        const bWord = isMangaBook(b) ? -1 : b.wordCount || 0;
        return bWord - aWord || b.fileSize - a.fileSize;
      });
    } else {
      list.sort((a, b) => (b.lastReadAt || b.addedAt) - (a.lastReadAt || a.addedAt));
    }
    return list;
  }

  private renderBookCollection(
    stage: HTMLElement,
    books: BookRecord[],
    emptyMessage?: string,
  ): void {
    if (books.length === 0) {
      stage.innerHTML = `
        <div class="yj-empty-state">
          <div style="font-size:40px; margin-bottom:12px;">📚</div>
          <div style="font-weight:600; color:var(--yj-text-primary); margin-bottom:6px;">${escapeHtml(emptyMessage || '书架空空如也')}</div>
          <div>${emptyMessage ? '导入书籍或调整分类后即可在此查看' : isLanClientActive() ? '点击右上角「⊕ 导入」或顶部「📤 传书」，电脑拖拽即可秒传电子书' : '点击右上角「⊕ 导入」或「WiFi传书」，电脑拖拽即可秒传海量电子书'}</div>
        </div>`;
      return;
    }

    const containerEl = document.createElement('div');
    containerEl.className = this.viewMode === 'grid' ? 'yj-book-grid' : 'yj-book-list';
    stage.appendChild(containerEl);

    const appendChunk = (start: number, end: number) => {
      const slice = books.slice(start, end);
      for (const book of slice) {
        containerEl.appendChild(this.createBookElement(book));
      }
    };

    appendChunk(0, Math.min(this.renderedCount, books.length));

    if (this.renderedCount < books.length) {
      const sentinel = document.createElement('div');
      sentinel.style.height = '24px';
      stage.appendChild(sentinel);
      this.observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          const prev = this.renderedCount;
          this.renderedCount = Math.min(books.length, prev + CHUNK_SIZE);
          appendChunk(prev, this.renderedCount);
          if (this.renderedCount >= books.length) {
            this.observer?.disconnect();
            this.observer = null;
            sentinel.remove();
          }
        }
      });
      this.observer.observe(sentinel);
    }
  }

  private createBookElement(book: BookRecord): HTMLElement {
    const isSelected = this.selectedBookIds.has(book.id);
    const finished = isBookFinished(book);
    const pct = Math.round((book.progress || 0) * 100);
    const badgeLabel = book.isMangaMode ? '漫画' : book.format.toUpperCase();

    if (this.viewMode === 'list') {
      const row = document.createElement('div');
      row.className = `yj-book-list-item ${isSelected ? 'selected' : ''}`;
      const progressText = finished ? '已读完' : pct > 0 ? `已读 ${pct}%` : '尚未开始';
      const sizeMb = `${(book.fileSize / 1024 / 1024).toFixed(1)} MB`;
      const wordText = isMangaBook(book) ? sizeMb : formatWordCount(book.wordCount) || sizeMb;
      row.innerHTML = `
        ${this.isBatchMode ? `<input type="checkbox" ${isSelected ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--yj-primary);" />` : ''}
        <div class="yj-book-list-cover">
          ${book.coverDataUrl ? `<img src="${book.coverDataUrl}" alt="${escapeHtml(book.title)}" loading="lazy" />` : `<div class="yj-wr-mini-fallback">${escapeHtml(book.title.slice(0, 4))}</div>`}
        </div>
        <div style="flex:1; min-width:0;">
          <div style="display:flex; align-items:center; gap:6px;">
            <span style="font-weight:600; font-size:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(book.title)}</span>
            ${finished ? `<span class="yj-finish-pill-inline">读完</span>` : ''}
          </div>
          <div style="font-size:12px; color:var(--yj-text-secondary); margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(book.author || '未知作者')} · ${escapeHtml(book.category || '其他')} · ${wordText}</div>
          <div style="font-size:11px; color:var(--yj-primary); margin-top:4px;">${progressText}${book.notesCount > 0 ? ` · ${book.notesCount} 条段评` : ''}</div>
        </div>
        ${!this.isBatchMode ? `<button type="button" class="yj-more-btn" title="书籍详情">···</button>` : ''}
      `;
      const listLongPress = this.attachLongPress(row, '.yj-more-btn', () => {
        this.openBookQuickMenu(book, row);
      });
      row.onclick = (e) => {
        if ((e.target as HTMLElement).closest('.yj-more-btn')) {
          e.stopPropagation();
          this.openBookActionSheet(book);
          return;
        }
        if (listLongPress.wasTriggered()) {
          listLongPress.resetTriggered();
          e.preventDefault();
          return;
        }
        if (this.isBatchMode) {
          this.toggleSelect(book.id);
        } else {
          this.callbacks.onOpenBook?.(book);
        }
      };
      return row;
    }

    const card = document.createElement('div');
    card.className = `yj-book-card ${isSelected ? 'selected' : ''}`;

    const subtitleText = this.getCardSubtitle(book, finished, pct);
    const shouldShowFormat = !book.coverDataUrl || book.isMangaMode || book.format === 'pdf' || book.format === 'txt';

    card.innerHTML = `
      <div class="yj-book-cover-wrapper">
        ${
          book.coverDataUrl
            ? `<img src="${book.coverDataUrl}" alt="${escapeHtml(book.title)}" loading="lazy" />`
            : `<div class="yj-wr-cover-fallback"><div class="yj-wr-cover-fallback-title">${escapeHtml(book.title)}</div><div class="yj-wr-cover-fallback-author">${escapeHtml(book.author || '')}</div></div>`
        }
        ${finished ? `<div class="yj-finish-tag">读完</div>` : ''}
        ${shouldShowFormat ? `<div class="yj-format-badge-bl">${badgeLabel}</div>` : ''}
        ${
          this.isBatchMode
            ? `<div class="yj-select-check ${isSelected ? 'checked' : ''}">${isSelected ? '✓' : ''}</div>`
            : `<button type="button" class="yj-cover-more-btn" aria-label="书籍操作">···</button>`
        }
      </div>
      <div class="yj-book-title">${escapeHtml(book.title)}</div>
      <div class="yj-book-author">${escapeHtml(subtitleText)}</div>
    `;

    const cardLongPress = this.attachLongPress(card, '.yj-cover-more-btn', () => {
      this.openBookQuickMenu(book, card);
    });

    card.onclick = (e) => {
      if ((e.target as HTMLElement).closest('.yj-cover-more-btn')) {
        e.stopPropagation();
        this.openBookActionSheet(book);
        return;
      }
      if (cardLongPress.wasTriggered()) {
        cardLongPress.resetTriggered();
        e.preventDefault();
        return;
      }
      if (this.isBatchMode) {
        this.toggleSelect(book.id);
      } else {
        this.callbacks.onOpenBook?.(book);
      }
    };

    return card;
  }

  private attachLongPress(
    el: HTMLElement,
    ignoreSelector: string,
    onTrigger: () => void
  ): { wasTriggered: () => boolean; resetTriggered: () => void } {
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let longPressTriggered = false;
    let startX = 0;
    let startY = 0;

    const clearLongPress = () => {
      el.classList.remove('pressing');
      if (longPressTimer !== null) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    el.addEventListener('pointerdown', (e) => {
      if (this.isBatchMode) return;
      if ((e.target as HTMLElement).closest(ignoreSelector)) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      longPressTriggered = false;
      startX = e.clientX;
      startY = e.clientY;
      clearLongPress();
      el.classList.add('pressing');
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        el.classList.remove('pressing');
        longPressTriggered = true;
        navigator.vibrate?.(18);
        onTrigger();
      }, 420);
    });

    el.addEventListener('pointermove', (e) => {
      if (longPressTimer === null) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
        clearLongPress();
      }
    });

    el.addEventListener('pointerup', clearLongPress);
    el.addEventListener('pointercancel', clearLongPress);

    el.addEventListener('contextmenu', (e) => {
      if (!this.isBatchMode) {
        e.preventDefault();
      }
    });

    return {
      wasTriggered: () => longPressTriggered,
      resetTriggered: () => {
        longPressTriggered = false;
      },
    };
  }

  private openBookQuickMenu(book: BookRecord, anchorEl: HTMLElement): void {
    this.closeActiveSheet();

    const backdrop = document.createElement('div');
    backdrop.className = 'yj-quick-menu-backdrop';

    const menu = document.createElement('div');
    menu.className = 'yj-quick-menu';
    const finished = isBookFinished(book);
    const sizeText = book.fileSize >= 1024 * 1024
      ? `${(book.fileSize / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(book.fileSize / 1024))} KB`;

    const isSoftRemoved = Boolean(book.isRemoved && book.fileKept);
    menu.innerHTML = isSoftRemoved
      ? `
      <div class="yj-quick-menu-head">
        <div class="yj-quick-menu-title">${escapeHtml(book.title)}</div>
        <div class="yj-quick-menu-meta">${escapeHtml((book.isMangaMode ? '漫画' : book.format).toUpperCase())} · ${escapeHtml(sizeText)} · 已移出书架</div>
      </div>
      <button type="button" class="yj-quick-menu-item" id="yj-qm-restore">↩️ 放回书架</button>
      <button type="button" class="yj-quick-menu-item" id="yj-qm-open">📖 直接打开阅读</button>
      <button type="button" class="yj-quick-menu-item" id="yj-qm-details">🏷️ 查看详情</button>
      <div class="yj-quick-menu-divider"></div>
      <button type="button" class="yj-quick-menu-item danger" id="yj-qm-delete">🗑️ 彻底删除本地书籍</button>
    `
      : `
      <div class="yj-quick-menu-head">
        <div class="yj-quick-menu-title">${escapeHtml(book.title)}</div>
        <div class="yj-quick-menu-meta">${escapeHtml((book.isMangaMode ? '漫画' : book.format).toUpperCase())} · ${escapeHtml(sizeText)}</div>
      </div>
      <button type="button" class="yj-quick-menu-item" id="yj-qm-open">📖 打开阅读</button>
      <button type="button" class="yj-quick-menu-item" id="yj-qm-finish">${finished ? '↩ 取消读完' : '✓ 标记为已读完'}</button>
      <button type="button" class="yj-quick-menu-item" id="yj-qm-details">🏷️ 详情、分类与书单</button>
      <div class="yj-quick-menu-divider"></div>
      <button type="button" class="yj-quick-menu-item danger" id="yj-qm-delete">🗑️ 删除本地书籍</button>
      <button type="button" class="yj-quick-menu-item" id="yj-qm-remove-shelf">📤 移出书架（保留文件）</button>
    `;

    backdrop.appendChild(menu);
    document.body.appendChild(backdrop);
    this.activeSheetEl = backdrop;

    const anchorRect = anchorEl.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const pad = 12;
    let left = anchorRect.left + anchorRect.width / 2 - menuRect.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - menuRect.width - pad, left));

    let top = anchorRect.bottom + 8;
    if (top + menuRect.height > window.innerHeight - pad) {
      top = anchorRect.top - menuRect.height - 8;
    }
    if (top < pad) {
      top = Math.max(pad, Math.min(window.innerHeight - menuRect.height - pad, anchorRect.top + 24));
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;

    backdrop.onclick = (e) => {
      if (e.target === backdrop) this.closeActiveSheet();
    };

    menu.querySelector('#yj-qm-restore')?.addEventListener('click', async () => {
      this.closeActiveSheet();
      await this.callbacks.onRestoreBook?.(book);
      await this.refreshData();
      if (this.subView?.type === 'removed' && this.removedKeptBooks.length === 0) {
        this.subView = null;
      }
      this.render();
    });

    menu.querySelector('#yj-qm-open')?.addEventListener('click', () => {
      this.closeActiveSheet();
      this.callbacks.onOpenBook?.(book);
    });

    menu.querySelector('#yj-qm-finish')?.addEventListener('click', async () => {
      const next = !isBookFinished(book);
      book.isFinished = next;
      book.finishedAt = next ? Date.now() : undefined;
      if (next && (book.progress ?? 0) < 1) book.progress = 1;
      await saveBook(book);
      this.closeActiveSheet();
      await this.refreshData();
      this.render();
    });

    menu.querySelector('#yj-qm-details')?.addEventListener('click', () => {
      this.closeActiveSheet();
      this.openBookActionSheet(book);
    });

    menu.querySelector('#yj-qm-delete')?.addEventListener('click', () => {
      this.closeActiveSheet();
      this.confirmDeleteBooks([book], 'deleteFile');
    });

    menu.querySelector('#yj-qm-remove-shelf')?.addEventListener('click', () => {
      this.closeActiveSheet();
      this.confirmDeleteBooks([book], 'removeFromShelf');
    });
  }

  private confirmDeleteBooks(
    books: BookRecord[],
    mode: 'deleteFile' | 'removeFromShelf' = 'deleteFile'
  ): void {
    if (books.length === 0) return;
    this.closeActiveSheet();

    const totalBytes = books.reduce((sum, b) => sum + (b.fileSize || 0), 0);
    const totalSizeText = totalBytes >= 1024 * 1024
      ? `${(totalBytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(totalBytes / 1024))} KB`;

    const isSoftRemove = mode === 'removeFromShelf';
    const titleText = isSoftRemove
      ? books.length === 1
        ? `将《${escapeHtml(books[0].title)}》移出书架？`
        : `将选中的 ${books.length} 本书移出书架？`
      : books.length === 1
        ? `删除《${escapeHtml(books[0].title)}》本地副本？`
        : `删除选中的 ${books.length} 本本地书籍？`;

    const descHtml = isSoftRemove
      ? '仅从主书架隐藏（假删除），<b>不会删除本地书籍文件</b>，笔记与阅读统计也会保留；随时可在「书单 → 已移出书架」一键放回书架，或重新导入时自动恢复。'
      : `将删除本应用内保存的书籍文件以释放约 <b>${escapeHtml(totalSizeText)}</b> 空间（不会影响手机原文件夹里的外部原文件）；你的划线、本章说笔记与历史阅读时长统计会自动保留，日后重新导入同一本书时会自动恢复笔记。`;

    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    backdrop.style.alignItems = 'center';
    backdrop.style.justifyContent = 'center';

    const dialog = document.createElement('div');
    dialog.className = 'yj-confirm-dialog';
    dialog.innerHTML = `
      <div class="yj-confirm-title">${titleText}</div>
      <div class="yj-confirm-desc">${descHtml}</div>
      <div class="yj-confirm-actions">
        <button type="button" class="yj-pill-btn-outline" id="yj-del-cancel" style="flex:1; padding:10px 12px;">取消</button>
        <button type="button" class="${isSoftRemove ? 'yj-pill-btn-primary' : 'yj-confirm-danger-btn'}" id="yj-del-confirm" style="flex:1; padding:10px 12px;">${isSoftRemove ? '确认移出' : '确认删除'}</button>
      </div>
    `;

    backdrop.appendChild(dialog);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) this.closeActiveSheet();
    };
    document.body.appendChild(backdrop);
    this.activeSheetEl = backdrop;

    dialog.querySelector('#yj-del-cancel')?.addEventListener('click', () => {
      this.closeActiveSheet();
    });

    dialog.querySelector('#yj-del-confirm')?.addEventListener('click', async () => {
      this.closeActiveSheet();
      for (const b of books) {
        await this.callbacks.onDeleteBook?.(b, { keepFile: isSoftRemove });
      }
      this.selectedBookIds.clear();
      this.isBatchMode = false;
      await this.refreshData();
      if (this.subView?.type === 'removed' && this.removedKeptBooks.length === 0) {
        this.subView = null;
      }
      this.render();
    });
  }

  private getCardSubtitle(book: BookRecord, finished: boolean, pct: number): string {
    if (this.subView) {
      if (finished) return '已读完';
      return pct > 0 ? `${pct}%` : '尚未开始';
    }
    if (this.activeTab === 'wordCount') {
      const sizeMb = `${(book.fileSize / 1024 / 1024).toFixed(1)} MB`;
      if (isMangaBook(book)) return `漫画 · ${sizeMb}`;
      return formatWordCount(book.wordCount) || sizeMb;
    }
    if (this.activeTab === 'title') {
      return book.author || '未知作者';
    }
    if (finished) return '已读完';
    if (pct > 0) return `已读 ${pct}%`;
    return book.author || '未知作者';
  }

  private renderProgressStacks(stage: HTMLElement): void {
    const grouped = new Map<ProgressBucket, BookRecord[]>();
    for (const meta of PROGRESS_BUCKETS) {
      grouped.set(meta.id, []);
    }
    for (const book of this.books) {
      const bucket = getProgressBucket(book);
      grouped.get(bucket)?.push(book);
    }

    const grid = document.createElement('div');
    grid.className = 'yj-stack-grid';
    for (const meta of PROGRESS_BUCKETS) {
      const list = grouped.get(meta.id) ?? [];
      grid.appendChild(
        this.createStackCard({
          title: meta.title,
          books: list,
          onClick: () => {
            this.subView = { type: 'progress', id: meta.id, title: meta.title };
            this.render();
          },
        }),
      );
    }
    stage.appendChild(grid);
    stage.appendChild(this.createStackFooter(`共 ${this.books.length} 本本地藏书 · 无限书架容量`));
  }

  private renderCategoryStacks(stage: HTMLElement): void {
    const grouped = new Map<string, BookRecord[]>();
    for (const book of this.books) {
      const cat = book.category || '其他';
      const arr = grouped.get(cat);
      if (arr) {
        arr.push(book);
      } else {
        grouped.set(cat, [book]);
      }
    }

    const entries = Array.from(grouped.entries()).sort((a, b) => b[1].length - a[1].length);

    if (entries.length === 0) {
      this.renderBookCollection(stage, []);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'yj-stack-grid';
    for (const [category, list] of entries) {
      grid.appendChild(
        this.createStackCard({
          title: category,
          books: list,
          onClick: () => {
            this.subView = { type: 'category', id: category, title: category };
            this.render();
          },
        }),
      );
    }
    stage.appendChild(grid);
    stage.appendChild(this.createStackFooter(`共 ${this.books.length} 本本地藏书 · ${entries.length} 个分类`));
  }

  private renderShelfStacks(stage: HTMLElement): void {
    const grid = document.createElement('div');
    grid.className = 'yj-stack-grid';

    for (const shelf of this.shelves) {
      const list = this.books.filter((b) => b.shelfIds.includes(shelf.id));
      grid.appendChild(
        this.createStackCard({
          title: shelf.name,
          books: list,
          onClick: () => {
            this.subView = { type: 'shelf', id: shelf.id, title: shelf.name };
            this.render();
          },
        }),
      );
    }

    if (this.removedKeptBooks.length > 0) {
      grid.appendChild(
        this.createStackCard({
          title: '已移出书架',
          books: this.removedKeptBooks,
          onClick: () => {
            this.subView = { type: 'removed', id: 'removed', title: '已移出书架' };
            this.render();
          },
        }),
      );
    }

    // "+ 新建书单" card
    const addCard = document.createElement('div');
    addCard.className = 'yj-stack-card yj-stack-add-card';
    addCard.innerHTML = `
      <div class="yj-stack-cover yj-stack-cover-add">
        <div class="yj-stack-add-box">
          <span class="yj-stack-add-plus">+</span>
        </div>
      </div>
      <div class="yj-stack-title">新建书单</div>
      <div class="yj-stack-count">自定义分组</div>
    `;
    addCard.onclick = () => this.openCreateShelfModal();
    grid.appendChild(addCard);

    stage.appendChild(grid);
    stage.appendChild(this.createStackFooter(`共 ${this.shelves.length} 个自定义书单 · ${this.books.length} 本藏书`));
  }

  private createStackCard(opts: {
    title: string;
    books: BookRecord[];
    onClick: () => void;
  }): HTMLElement {
    const card = document.createElement('div');
    card.className = 'yj-stack-card';

    const coverEl = document.createElement('div');
    coverEl.className = 'yj-stack-cover';

    const { books } = opts;
    if (books.length === 0) {
      coverEl.innerHTML = `
        <div class="yj-stack-empty-book">
          <span>暂无书籍</span>
        </div>
      `;
    } else if (books.length === 1) {
      coverEl.appendChild(this.createStackLayer(books[0], 'center'));
    } else if (books.length === 2) {
      coverEl.appendChild(this.createStackLayer(books[1], 'right'));
      coverEl.appendChild(this.createStackLayer(books[0], 'center'));
    } else {
      coverEl.appendChild(this.createStackLayer(books[1], 'left'));
      coverEl.appendChild(this.createStackLayer(books[2], 'right'));
      coverEl.appendChild(this.createStackLayer(books[0], 'center'));
    }

    const titleEl = document.createElement('div');
    titleEl.className = 'yj-stack-title';
    titleEl.textContent = opts.title;

    const countEl = document.createElement('div');
    countEl.className = 'yj-stack-count';
    countEl.textContent = `${books.length} 本`;

    card.appendChild(coverEl);
    card.appendChild(titleEl);
    card.appendChild(countEl);
    card.onclick = opts.onClick;
    return card;
  }

  private createStackLayer(book: BookRecord, pos: 'left' | 'right' | 'center'): HTMLElement {
    const layer = document.createElement('div');
    layer.className = `yj-stack-layer ${pos}`;
    if (book.coverDataUrl) {
      layer.innerHTML = `<img src="${book.coverDataUrl}" alt="${escapeHtml(book.title)}" loading="lazy" />`;
    } else {
      layer.innerHTML = `<div class="yj-stack-fallback-cover"><span>${escapeHtml(book.title)}</span></div>`;
    }
    return layer;
  }

  private createStackFooter(text: string): HTMLElement {
    const footer = document.createElement('div');
    footer.className = 'yj-stack-footer';
    footer.textContent = text;
    return footer;
  }

  private toggleSelect(bookId: string): void {
    if (this.selectedBookIds.has(bookId)) {
      this.selectedBookIds.delete(bookId);
    } else {
      this.selectedBookIds.add(bookId);
    }
    this.renderBatchBar();
    this.renderStageContent();
  }

  private async handleBatchMarkFinished(): Promise<void> {
    if (this.selectedBookIds.size === 0) return;
    const now = Date.now();
    for (const book of this.books) {
      if (this.selectedBookIds.has(book.id)) {
        book.isFinished = true;
        book.finishedAt = now;
        book.progress = 1;
        await saveBook(book);
      }
    }
    this.selectedBookIds.clear();
    this.isBatchMode = false;
    await this.refreshData();
    this.render();
  }

  private handleBatchDelete(mode: 'deleteFile' | 'removeFromShelf' = 'deleteFile'): void {
    const pool = this.subView?.type === 'removed' ? this.removedKeptBooks : this.books;
    const selected = pool.filter((b) => this.selectedBookIds.has(b.id));
    if (selected.length === 0) return;
    this.confirmDeleteBooks(selected, mode);
  }

  private openBatchMoveShelfSheet(): void {
    if (this.selectedBookIds.size === 0) return;
    this.closeActiveSheet();

    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';

    const renderContent = () => {
      panel.innerHTML = `
        <div class="yj-wr-sheet-head">
          <div style="font-weight:700; font-size:16px;">移至书单 (${this.selectedBookIds.size} 本)</div>
          <button type="button" class="yj-wr-sheet-close" aria-label="关闭">✕</button>
        </div>
        <div class="yj-sheet-body">
          ${
            this.shelves.length === 0
              ? '<div style="font-size:13px; color:var(--yj-text-secondary); padding:8px 0;">暂无自定义书单，请先创建一个书单。</div>'
              : `<div class="yj-wr-chip-grid">
                  ${this.shelves
                    .map(
                      (s) =>
                        `<button type="button" class="yj-action-chip" data-shelf-id="${escapeHtml(s.id)}">📁 ${escapeHtml(s.name)}</button>`,
                    )
                    .join('')}
                </div>`
          }
          <button type="button" id="yj-sheet-new-shelf" class="yj-pill-btn-outline" style="margin-top:4px;">+ 新建书单并移入</button>
        </div>
      `;

      panel.querySelector('.yj-wr-sheet-close')?.addEventListener('click', () => this.closeActiveSheet());

      panel.querySelectorAll<HTMLButtonElement>('[data-shelf-id]').forEach((btn) => {
        btn.onclick = async () => {
          const shelfId = btn.dataset.shelfId;
          if (!shelfId) return;
          for (const book of this.books) {
            if (this.selectedBookIds.has(book.id) && !book.shelfIds.includes(shelfId)) {
              book.shelfIds = [...book.shelfIds, shelfId];
              await saveBook(book);
            }
          }
          this.selectedBookIds.clear();
          this.isBatchMode = false;
          this.closeActiveSheet();
          await this.refreshData();
          this.render();
        };
      });

      panel.querySelector('#yj-sheet-new-shelf')?.addEventListener('click', () => {
        this.openCreateShelfModal(async (created) => {
          for (const book of this.books) {
            if (this.selectedBookIds.has(book.id) && !book.shelfIds.includes(created.id)) {
              book.shelfIds = [...book.shelfIds, created.id];
              await saveBook(book);
            }
          }
          this.selectedBookIds.clear();
          this.isBatchMode = false;
          await this.refreshData();
          this.render();
        });
      });
    };

    renderContent();
    backdrop.appendChild(panel);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) this.closeActiveSheet();
    };
    document.body.appendChild(backdrop);
    this.activeSheetEl = backdrop;
  }

  private openCreateShelfModal(onCreated?: (shelf: ShelfGroup) => Promise<void> | void): void {
    this.closeActiveSheet();

    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';

    panel.innerHTML = `
      <div class="yj-wr-sheet-head">
        <div style="font-weight:700; font-size:16px;">新建书单</div>
        <button type="button" class="yj-wr-sheet-close" aria-label="关闭">✕</button>
      </div>
      <div class="yj-sheet-body">
        <input type="text" id="yj-new-shelf-input" class="yj-wr-modal-input" placeholder="输入书单名称（如：待读精选、科幻神作）" maxlength="30" />
        <div style="display:flex; gap:10px; justify-content:flex-end; margin-top:4px;">
          <button type="button" id="yj-new-shelf-cancel" class="yj-pill-btn-outline">取消</button>
          <button type="button" id="yj-new-shelf-confirm" class="yj-pill-btn-primary">创建</button>
        </div>
      </div>
    `;

    backdrop.appendChild(panel);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) this.closeActiveSheet();
    };
    document.body.appendChild(backdrop);
    this.activeSheetEl = backdrop;

    const input = panel.querySelector('#yj-new-shelf-input') as HTMLInputElement;
    const closeBtn = panel.querySelector('.yj-wr-sheet-close') as HTMLButtonElement;
    const cancelBtn = panel.querySelector('#yj-new-shelf-cancel') as HTMLButtonElement;
    const confirmBtn = panel.querySelector('#yj-new-shelf-confirm') as HTMLButtonElement;

    const submit = async () => {
      const name = input.value.trim();
      if (!name) {
        input.focus();
        return;
      }
      const newShelf: ShelfGroup = {
        id: 'shelf_' + Date.now(),
        name,
        createdAt: Date.now(),
        sortOrder: this.shelves.length + 1,
      };
      await saveShelf(newShelf);
      this.closeActiveSheet();
      await this.refreshData();
      if (onCreated) {
        await onCreated(newShelf);
      } else {
        this.activeTab = 'shelves';
        this.render();
      }
    };

    closeBtn.onclick = () => this.closeActiveSheet();
    cancelBtn.onclick = () => this.closeActiveSheet();
    confirmBtn.onclick = () => void submit();
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void submit();
    });
    setTimeout(() => input.focus(), 40);
  }

  private openBookActionSheet(book: BookRecord): void {
    this.closeActiveSheet();

    const backdrop = document.createElement('div');
    backdrop.className = 'yj-sheet-backdrop';
    const panel = document.createElement('div');
    panel.className = 'yj-sheet-panel';

    const renderSheetBody = () => {
      const finished = isBookFinished(book);
      const pct = Math.round((book.progress || 0) * 100);
      const sizeMb = `${(book.fileSize / 1024 / 1024).toFixed(1)} MB`;
      const wordLabel = isMangaBook(book) ? sizeMb : formatWordCount(book.wordCount) || sizeMb;
      const durationLabel = formatReadingDuration(book.readingSeconds);
      const currentCategory = book.category || '其他';

      panel.innerHTML = `
        <div class="yj-wr-sheet-head">
          <div style="font-weight:700; font-size:15px; color:var(--yj-text-secondary);">书籍详情与操作</div>
          <button type="button" class="yj-wr-sheet-close" aria-label="关闭">✕</button>
        </div>
        <div class="yj-sheet-body">
          <div class="yj-wr-sheet-book-card">
            <div class="yj-wr-sheet-cover">
              ${
                book.coverDataUrl
                  ? `<img src="${book.coverDataUrl}" alt="${escapeHtml(book.title)}" />`
                  : `<div class="yj-wr-mini-fallback">${escapeHtml(book.title.slice(0, 6))}</div>`
              }
            </div>
            <div class="yj-wr-sheet-meta">
              <div class="yj-wr-sheet-book-title">${escapeHtml(book.title)}</div>
              <div class="yj-wr-sheet-book-sub">${escapeHtml(book.author || '未知作者')}${book.publisher ? ` · ${escapeHtml(book.publisher)}` : ''}</div>
              <div class="yj-wr-sheet-book-stats">
                <span>${escapeHtml(currentCategory)}</span>
                <span>·</span>
                <span>${escapeHtml(wordLabel)}</span>
                <span>·</span>
                <span>${finished ? '已读完 (100%)' : pct > 0 ? `已读 ${pct}%` : '尚未开始'}</span>
              </div>
              <div class="yj-wr-sheet-book-duration">${escapeHtml(durationLabel)}</div>
            </div>
          </div>

          <div class="yj-wr-sheet-primary-actions">
            <button type="button" id="yj-sheet-read" class="yj-pill-btn-primary" style="flex:1; padding:10px 12px;">📖 继续阅读</button>
            <button type="button" id="yj-sheet-toggle-finish" class="yj-pill-btn-outline" style="flex:1; padding:10px 12px;">${finished ? '↩ 取消读完标记' : '✓ 标记为已读完'}</button>
          </div>

          <div class="yj-wr-sheet-section">
            <div class="yj-wr-sheet-section-title">🏷️ 修改分类</div>
            <div class="yj-wr-chip-grid">
              ${BOOK_CATEGORIES.map(
                (cat) =>
                  `<button type="button" class="yj-action-chip ${currentCategory === cat ? 'active' : ''}" data-category="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`,
              ).join('')}
            </div>
          </div>

          <div class="yj-wr-sheet-section">
            <div class="yj-wr-sheet-section-title">📁 加入书单</div>
            <div class="yj-wr-chip-grid">
              ${this.shelves
                .map((shelf) => {
                  const inShelf = book.shelfIds.includes(shelf.id);
                  return `<button type="button" class="yj-action-chip ${inShelf ? 'active' : ''}" data-shelf-toggle="${escapeHtml(shelf.id)}">${inShelf ? '✓ ' : ''}${escapeHtml(shelf.name)}</button>`;
                })
                .join('')}
              <button type="button" id="yj-sheet-add-shelf" class="yj-action-chip yj-action-chip-dashed">+ 新建书单</button>
            </div>
          </div>

          ${
            book.isRemoved && book.fileKept
              ? `<button type="button" id="yj-sheet-restore" class="yj-wr-sheet-soft-btn">↩️ 放回书架</button>
                 <button type="button" id="yj-sheet-delete" class="yj-wr-sheet-delete-btn">🗑️ 彻底删除本地书籍</button>`
              : `<button type="button" id="yj-sheet-delete" class="yj-wr-sheet-delete-btn">🗑️ 删除本地书籍（释放应用空间）</button>
                 <button type="button" id="yj-sheet-remove-shelf" class="yj-wr-sheet-soft-btn">📤 移出书架（仅隐藏，保留本地文件）</button>`
          }
        </div>
      `;

      panel.querySelector('.yj-wr-sheet-close')?.addEventListener('click', () => this.closeActiveSheet());

      panel.querySelector('#yj-sheet-read')?.addEventListener('click', () => {
        this.closeActiveSheet();
        this.callbacks.onOpenBook?.(book);
      });

      panel.querySelector('#yj-sheet-toggle-finish')?.addEventListener('click', async () => {
        const nextFinished = !isBookFinished(book);
        book.isFinished = nextFinished;
        book.finishedAt = nextFinished ? Date.now() : undefined;
        book.progress = nextFinished ? 1 : book.progress >= 0.98 ? 0.95 : book.progress;
        await saveBook(book);
        await this.refreshData();
        const refreshed = this.books.find((b) => b.id === book.id);
        if (refreshed) book = refreshed;
        this.render();
        renderSheetBody();
      });

      panel.querySelectorAll<HTMLButtonElement>('[data-category]').forEach((btn) => {
        btn.onclick = async () => {
          const nextCat = btn.dataset.category;
          if (!nextCat || book.category === nextCat) return;
          book.category = nextCat;
          if (nextCat === '漫画绘本') {
            book.wordCount = 0;
          } else if (!book.isMangaMode && book.format !== 'cbz' && !book.wordCount) {
            book.wordCount = estimateWordCount({
              format: book.format,
              fileSize: book.fileSize,
              isMangaMode: false,
              category: nextCat,
            });
          }
          await saveBook(book);
          await this.refreshData();
          const refreshed = this.books.find((b) => b.id === book.id);
          if (refreshed) book = refreshed;
          this.render();
          renderSheetBody();
        };
      });

      panel.querySelectorAll<HTMLButtonElement>('[data-shelf-toggle]').forEach((btn) => {
        btn.onclick = async () => {
          const shelfId = btn.dataset.shelfToggle;
          if (!shelfId) return;
          if (book.shelfIds.includes(shelfId)) {
            book.shelfIds = book.shelfIds.filter((id) => id !== shelfId);
          } else {
            book.shelfIds = [...book.shelfIds, shelfId];
          }
          await saveBook(book);
          await this.refreshData();
          const refreshed = this.books.find((b) => b.id === book.id);
          if (refreshed) book = refreshed;
          this.render();
          renderSheetBody();
        };
      });

      panel.querySelector('#yj-sheet-add-shelf')?.addEventListener('click', () => {
        this.openCreateShelfModal(async (created) => {
          if (!book.shelfIds.includes(created.id)) {
            book.shelfIds = [...book.shelfIds, created.id];
            await saveBook(book);
            await this.refreshData();
          }
          this.render();
          this.openBookActionSheet(this.books.find((b) => b.id === book.id) || book);
        });
      });

      panel.querySelector('#yj-sheet-restore')?.addEventListener('click', async () => {
        this.closeActiveSheet();
        await this.callbacks.onRestoreBook?.(book);
        await this.refreshData();
        if (this.subView?.type === 'removed' && this.removedKeptBooks.length === 0) {
          this.subView = null;
        }
        this.render();
      });

      panel.querySelector('#yj-sheet-remove-shelf')?.addEventListener('click', () => {
        this.confirmDeleteBooks([book], 'removeFromShelf');
      });

      panel.querySelector('#yj-sheet-delete')?.addEventListener('click', () => {
        this.confirmDeleteBooks([book], 'deleteFile');
      });
    };

    renderSheetBody();
    backdrop.appendChild(panel);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) this.closeActiveSheet();
    };
    document.body.appendChild(backdrop);
    this.activeSheetEl = backdrop;
  }

  private closeActiveSheet(): void {
    if (this.activeSheetEl) {
      this.activeSheetEl.remove();
      this.activeSheetEl = null;
    }
  }

  private ensureStyles(): void {
    if (document.getElementById(STYLE_ELEMENT_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ELEMENT_ID;
    style.textContent = `
      .yj-wr-sticky-top {
        position: sticky;
        top: 0;
        z-index: 50;
        background: var(--yj-card-bg);
        border-bottom: 1px solid var(--yj-border);
      }
      .yj-wr-search-wrap {
        padding: 10px 16px 4px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .yj-wr-search-capsule {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 38px;
        padding: 0 12px;
        border-radius: 999px;
        background: var(--yj-hover);
        border: 1px solid var(--yj-border);
      }
      .yj-wr-search-icon {
        font-size: 13px;
        opacity: 0.65;
        flex-shrink: 0;
      }
      .yj-wr-search-input {
        flex: 1;
        min-width: 0;
        border: none;
        background: transparent;
        color: var(--yj-text-primary);
        font-size: 13px;
        outline: none;
      }
      .yj-wr-capsule-divider {
        width: 1px;
        height: 16px;
        background: var(--yj-border);
        flex-shrink: 0;
      }
      .yj-wr-wifi-btn {
        border: none;
        background: transparent;
        color: var(--yj-primary);
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
        flex-shrink: 0;
        cursor: pointer;
        padding: 4px 2px;
      }
      .yj-wr-deep-hint {
        display: none;
        text-align: left;
        background: var(--yj-badge-bg);
        color: var(--yj-badge-text);
        border: none;
        border-radius: 10px;
        padding: 7px 12px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .yj-wr-search-count {
        padding: 10px 20px 0;
        font-size: 12px;
        color: var(--yj-text-secondary);
      }
      .yj-wr-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 16px 4px;
      }
      .yj-wr-title-group {
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
      }
      .yj-wr-title {
        font-size: 21px;
        font-weight: 700;
        color: var(--yj-text-primary);
        white-space: nowrap;
      }
      .yj-wr-count {
        font-size: 12px;
        color: var(--yj-text-secondary);
        white-space: nowrap;
      }
      .yj-wr-header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .yj-wr-icon-btn {
        border: none;
        background: transparent;
        color: var(--yj-text-secondary);
        font-size: 15px;
        padding: 4px 6px;
        cursor: pointer;
        border-radius: 6px;
      }
      .yj-wr-text-btn {
        border: none;
        background: transparent;
        color: var(--yj-text-primary);
        font-size: 13px;
        font-weight: 600;
        padding: 4px 6px;
        cursor: pointer;
        white-space: nowrap;
        border-radius: 6px;
      }
      .yj-wr-text-btn.active {
        color: var(--yj-primary);
      }
      .yj-wr-tabs {
        display: flex;
        align-items: center;
        gap: 20px;
        padding: 6px 16px 10px;
        overflow-x: auto;
        scrollbar-width: none;
      }
      .yj-wr-tabs::-webkit-scrollbar {
        display: none;
      }
      .yj-wr-tab {
        border: none;
        background: transparent;
        color: var(--yj-text-secondary);
        font-size: 14px;
        font-weight: 500;
        padding: 2px 0;
        white-space: nowrap;
        cursor: pointer;
        flex-shrink: 0;
      }
      .yj-wr-tab.active {
        color: var(--yj-primary);
        font-weight: 700;
      }

      /* Sub-View Header */
      .yj-subview-header {
        position: sticky;
        top: 0;
        z-index: 50;
        height: 48px;
        padding: 0 12px;
        background: var(--yj-card-bg);
        border-bottom: 1px solid var(--yj-border);
        display: grid;
        grid-template-columns: 64px 1fr 64px;
        align-items: center;
      }
      .yj-subview-back {
        border: none;
        background: transparent;
        color: var(--yj-text-primary);
        font-size: 26px;
        line-height: 1;
        text-align: left;
        padding: 4px 8px;
        cursor: pointer;
      }
      .yj-subview-title {
        text-align: center;
        font-size: 16px;
        font-weight: 700;
        color: var(--yj-text-primary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .yj-subview-right {
        justify-self: end;
      }

      /* Book Card Extras */
      .yj-finish-tag {
        position: absolute;
        top: 6px;
        right: 6px;
        background: #FF8A00;
        color: #FFFFFF;
        font-size: 10px;
        font-weight: 700;
        padding: 2px 5px;
        border-radius: 4px;
        line-height: 1.2;
        box-shadow: 0 2px 6px rgba(255, 138, 0, 0.35);
      }
      .yj-finish-pill-inline {
        background: #FF8A00;
        color: #FFFFFF;
        font-size: 10px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 4px;
        flex-shrink: 0;
      }
      .yj-format-badge-bl {
        position: absolute;
        bottom: 6px;
        left: 6px;
        background: rgba(0, 0, 0, 0.48);
        color: #FFFFFF;
        font-size: 9px;
        font-weight: 600;
        padding: 1px 5px;
        border-radius: 4px;
        letter-spacing: 0.3px;
      }
      .yj-cover-more-btn {
        position: absolute;
        bottom: 5px;
        right: 5px;
        width: 24px;
        height: 18px;
        border: none;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.46);
        color: #FFFFFF;
        font-size: 11px;
        font-weight: 700;
        line-height: 18px;
        text-align: center;
        cursor: pointer;
        padding: 0;
      }
      .yj-wr-cover-fallback {
        width: 100%;
        height: 100%;
        padding: 12px 10px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        background: linear-gradient(145deg, var(--yj-hover), var(--yj-card-bg));
      }
      .yj-wr-cover-fallback-title {
        font-size: 12px;
        font-weight: 700;
        color: var(--yj-text-primary);
        display: -webkit-box;
        -webkit-line-clamp: 4;
        -webkit-box-orient: vertical;
        overflow: hidden;
        line-height: 1.35;
      }
      .yj-wr-cover-fallback-author {
        font-size: 10px;
        color: var(--yj-text-secondary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .yj-wr-mini-fallback {
        width: 100%;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 4px;
        text-align: center;
        font-size: 10px;
        font-weight: 600;
        color: var(--yj-text-secondary);
        background: var(--yj-hover);
      }

      /* 3-Layer Fanned Cover Stack Cards */
      .yj-stack-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(96px, 1fr));
        gap: 20px 16px;
        padding: 20px;
      }
      .yj-stack-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        cursor: pointer;
        transition: transform 0.18s ease;
      }
      .yj-stack-card:active {
        transform: scale(0.97);
      }
      .yj-stack-cover {
        width: 100%;
        aspect-ratio: 3 / 3.8;
        position: relative;
        display: flex;
        align-items: flex-end;
        justify-content: center;
      }
      .yj-stack-layer {
        position: absolute;
        bottom: 0;
        width: 72%;
        height: 92%;
        border-radius: 5px;
        overflow: hidden;
        background: var(--yj-card-bg);
        border: 1px solid var(--yj-border);
        box-shadow: 0 3px 10px rgba(0, 0, 0, 0.12);
      }
      .yj-stack-layer img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .yj-stack-layer.left {
        z-index: 1;
        left: 2%;
        transform: scale(0.84) rotate(-5deg);
        transform-origin: bottom center;
        filter: brightness(0.92);
      }
      .yj-stack-layer.right {
        z-index: 1;
        right: 2%;
        transform: scale(0.84) rotate(5deg);
        transform-origin: bottom center;
        filter: brightness(0.92);
      }
      .yj-stack-layer.center {
        z-index: 3;
        left: 50%;
        transform: translateX(-50%);
        box-shadow: 0 5px 14px rgba(0, 0, 0, 0.18);
      }
      .yj-stack-fallback-cover {
        width: 100%;
        height: 100%;
        padding: 8px 6px;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        font-size: 11px;
        font-weight: 600;
        color: var(--yj-text-primary);
        background: linear-gradient(150deg, var(--yj-hover), var(--yj-card-bg));
      }
      .yj-stack-fallback-cover span {
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .yj-stack-empty-book {
        width: 74%;
        height: 92%;
        border-radius: 6px;
        background: var(--yj-hover);
        border: 1px dashed var(--yj-border);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        color: var(--yj-text-secondary);
      }
      .yj-stack-add-box {
        width: 74%;
        height: 92%;
        border-radius: 6px;
        background: var(--yj-hover);
        border: 1.5px dashed var(--yj-border);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .yj-stack-add-plus {
        font-size: 28px;
        font-weight: 300;
        color: var(--yj-text-secondary);
      }
      .yj-stack-title {
        margin-top: 9px;
        font-size: 14px;
        font-weight: 600;
        color: var(--yj-text-primary);
        text-align: center;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }
      .yj-stack-count {
        margin-top: 2px;
        font-size: 12px;
        color: var(--yj-text-secondary);
      }
      .yj-stack-footer {
        text-align: center;
        padding: 12px 16px 28px;
        font-size: 12px;
        color: var(--yj-text-secondary);
      }

      /* Batch Bar & Action Sheet */
      .yj-wr-batch-bar {
        flex-wrap: wrap;
        gap: 8px;
      }
      .yj-wr-batch-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .yj-wr-sheet-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .yj-wr-sheet-close {
        border: none;
        background: var(--yj-hover);
        color: var(--yj-text-secondary);
        width: 28px;
        height: 28px;
        border-radius: 50%;
        font-size: 14px;
        cursor: pointer;
      }
      .yj-wr-sheet-book-card {
        display: flex;
        gap: 12px;
        align-items: flex-start;
      }
      .yj-wr-sheet-cover {
        width: 58px;
        height: 82px;
        border-radius: 6px;
        overflow: hidden;
        border: 1px solid var(--yj-border);
        flex-shrink: 0;
        background: var(--yj-hover);
      }
      .yj-wr-sheet-cover img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .yj-wr-sheet-meta {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .yj-wr-sheet-book-title {
        font-size: 16px;
        font-weight: 700;
        color: var(--yj-text-primary);
        line-height: 1.3;
      }
      .yj-wr-sheet-book-sub {
        font-size: 12px;
        color: var(--yj-text-secondary);
      }
      .yj-wr-sheet-book-stats {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        font-size: 12px;
        color: var(--yj-primary);
        font-weight: 500;
      }
      .yj-wr-sheet-book-duration {
        font-size: 12px;
        color: var(--yj-text-secondary);
      }
      .yj-wr-sheet-primary-actions {
        display: flex;
        gap: 10px;
      }
      .yj-wr-sheet-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .yj-wr-sheet-section-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--yj-text-primary);
      }
      .yj-wr-chip-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .yj-action-chip {
        border: 1px solid var(--yj-border);
        background: var(--yj-hover);
        color: var(--yj-text-primary);
        border-radius: 999px;
        padding: 5px 12px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
      }
      .yj-action-chip.active {
        background: var(--yj-badge-bg);
        color: var(--yj-primary);
        border-color: var(--yj-primary);
        font-weight: 600;
      }
      .yj-action-chip-dashed {
        border-style: dashed;
        color: var(--yj-primary);
      }
      .yj-wr-sheet-delete-btn {
        margin-top: 4px;
        width: 100%;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid #fecaca;
        background: rgba(220, 38, 38, 0.06);
        color: #dc2626;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .yj-wr-sheet-soft-btn {
        margin-top: 8px;
        width: 100%;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--yj-border);
        background: var(--yj-surface);
        color: var(--yj-text-primary);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .yj-wr-modal-input {
        width: 100%;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--yj-border);
        background: var(--yj-bg);
        color: var(--yj-text-primary);
        font-size: 14px;
        outline: none;
      }
      .yj-quick-menu-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.28);
        z-index: 460;
      }
      .yj-quick-menu {
        position: fixed;
        width: 224px;
        background: var(--yj-card-bg);
        border: 1px solid var(--yj-border);
        border-radius: 14px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .yj-quick-menu-head {
        padding: 6px 10px 8px;
        border-bottom: 1px solid var(--yj-border);
        margin-bottom: 4px;
      }
      .yj-quick-menu-title {
        font-size: 13px;
        font-weight: 700;
        color: var(--yj-text-primary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .yj-quick-menu-meta {
        font-size: 11px;
        color: var(--yj-text-secondary);
        margin-top: 2px;
      }
      .yj-quick-menu-item {
        width: 100%;
        text-align: left;
        background: transparent;
        border: none;
        border-radius: 9px;
        padding: 9px 10px;
        font-size: 13px;
        font-weight: 500;
        color: var(--yj-text-primary);
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .yj-quick-menu-item:active {
        background: var(--yj-hover);
      }
      .yj-quick-menu-divider {
        height: 1px;
        background: var(--yj-border);
        margin: 4px 6px;
      }
      .yj-quick-menu-item.danger {
        color: #dc2626;
        font-weight: 700;
        background: rgba(220, 38, 38, 0.06);
      }
      .yj-quick-menu-item.danger:active {
        background: rgba(220, 38, 38, 0.14);
      }
      .yj-confirm-dialog {
        width: calc(100% - 48px);
        max-width: 340px;
        background: var(--yj-card-bg);
        border: 1px solid var(--yj-border);
        border-radius: 16px;
        padding: 20px;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.25);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .yj-confirm-title {
        font-size: 16px;
        font-weight: 700;
        color: var(--yj-text-primary);
        line-height: 1.4;
      }
      .yj-confirm-desc {
        font-size: 13px;
        color: var(--yj-text-secondary);
        line-height: 1.6;
      }
      .yj-confirm-actions {
        display: flex;
        gap: 10px;
        margin-top: 4px;
      }
      .yj-confirm-danger-btn {
        background: #dc2626;
        color: #ffffff;
        border: none;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
      }
    `;
    document.head.appendChild(style);
  }
}

function isBookFinished(book: BookRecord): boolean {
  return Boolean(book.isFinished) || (book.progress ?? 0) >= 0.98;
}

function formatReadingDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return '尚未开始阅读';
  const totalMinutes = Math.floor(seconds / 60);
  if (totalMinutes < 1) return '已读不足 1 分钟';
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0) {
    return mins > 0 ? `已读 ${hours} 小时 ${mins} 分钟` : `已读 ${hours} 小时`;
  }
  return `已读 ${mins} 分钟`;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
