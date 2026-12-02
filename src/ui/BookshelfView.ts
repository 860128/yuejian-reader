import { BookRecord, ShelfGroup } from '../types/models';
import { getAllBooks, getAllShelves, saveBook, saveShelf } from '../services/db';

const CHUNK_SIZE = 60;

export interface BookshelfCallbacks {
  onOpenBook?: (book: BookRecord) => void;
  onImportLocal?: () => void;
  onOpenWifi?: () => void;
  onOpenGlobalSearch?: (initialQuery?: string) => void;
  onDeleteBook?: (book: BookRecord) => Promise<void> | void;
}

export class BookshelfView {
  private container: HTMLElement;
  private books: BookRecord[] = [];
  private shelves: ShelfGroup[] = [];
  private activeShelfId = 'all';
  private searchQuery = '';
  private viewMode: 'grid' | 'list' = 'grid';
  private isBatchMode = false;
  private selectedBookIds = new Set<string>();
  private renderedCount = CHUNK_SIZE;
  private observer: IntersectionObserver | null = null;
  private callbacks: BookshelfCallbacks;

  constructor(container: HTMLElement, callbacks: BookshelfCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public async mount(): Promise<void> {
    await this.refreshData();
    this.render();
  }

  public async refreshData(): Promise<void> {
    const [books, shelves] = await Promise.all([getAllBooks(), getAllShelves()]);
    this.books = books.sort((a, b) => (b.lastReadAt || b.addedAt) - (a.lastReadAt || a.addedAt));
    this.shelves = shelves;
  }

  private getFilteredBooks(): BookRecord[] {
    return this.books.filter((b) => {
      if (this.activeShelfId !== 'all' && !b.shelfIds.includes(this.activeShelfId)) return false;
      if (this.searchQuery) {
        const q = this.searchQuery.toLowerCase();
        return (
          b.title.toLowerCase().includes(q) ||
          b.author.toLowerCase().includes(q) ||
          b.format.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }

  public render(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.renderedCount = CHUNK_SIZE;
    this.container.innerHTML = '';

    const root = document.createElement('div');
    root.className = 'yj-bookshelf-container';

    // Top Bar
    const topBar = document.createElement('div');
    topBar.className = 'yj-top-bar';
    topBar.style.padding = '12px 14px';
    topBar.style.gap = '8px';
    topBar.innerHTML = `
      <div style="display:flex; align-items:center; gap:6px; min-width:0;">
        <span style="font-size: 17px; font-weight: 700; white-space:nowrap;">阅见书架</span>
        <span class="yj-count-pill" style="white-space:nowrap;">${this.books.length} 本</span>
      </div>
      <div style="display: flex; gap: 6px; align-items: center; flex-shrink:0;">
        <button id="yj-btn-viewmode" class="yj-icon-btn" style="padding:5px 8px;" title="切换视图">${this.viewMode === 'grid' ? '☰' : '⊞'}</button>
        <button id="yj-btn-batch" class="yj-icon-btn ${this.isBatchMode ? 'active' : ''}" style="padding:5px 8px;" title="批量管理">${this.isBatchMode ? '完成' : '管理'}</button>
        <button id="yj-btn-wifi" class="yj-pill-btn-outline" style="padding:5px 10px; font-size:12px; white-space:nowrap;">WiFi传书</button>
        <button id="yj-btn-import" class="yj-pill-btn-primary" style="padding:5px 10px; font-size:12px; white-space:nowrap;">+ 导入</button>
      </div>
    `;
    root.appendChild(topBar);

    // Search Bar
    const searchBar = document.createElement('div');
    searchBar.className = 'yj-search-bar';
    searchBar.style.display = 'flex';
    searchBar.style.flexDirection = 'column';
    searchBar.style.gap = '8px';

    const searchRow = document.createElement('div');
    searchRow.style.cssText = 'display:flex; gap:8px; align-items:center;';
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.id = 'yj-search-input';
    searchInput.placeholder = '筛选书名/作者，或点右侧全文搜正文…';
    searchInput.value = this.searchQuery;

    const fullSearchBtn = document.createElement('button');
    fullSearchBtn.id = 'yj-btn-global-search';
    fullSearchBtn.className = 'yj-pill-btn-outline';
    fullSearchBtn.style.cssText = 'white-space:nowrap; padding:8px 11px; font-size:12px;';
    fullSearchBtn.textContent = '🔎 全文搜';
    fullSearchBtn.onclick = () => this.callbacks.onOpenGlobalSearch?.(this.searchQuery);

    searchRow.appendChild(searchInput);
    searchRow.appendChild(fullSearchBtn);
    searchBar.appendChild(searchRow);

    const deepSearchHint = document.createElement('button');
    deepSearchHint.id = 'yj-deep-search-hint';
    deepSearchHint.style.cssText =
      'display:none; text-align:left; background:var(--yj-badge-bg); color:var(--yj-badge-text); border:none; border-radius:8px; padding:7px 11px; font-size:12px; font-weight:600; cursor:pointer;';
    const updateDeepHint = () => {
      const q = this.searchQuery.trim();
      if (q) {
        deepSearchHint.style.display = 'block';
        deepSearchHint.textContent = `🔎 在全部藏书正文与段评中深度搜索「${q}」 →`;
      } else {
        deepSearchHint.style.display = 'none';
      }
    };
    deepSearchHint.onclick = () => this.callbacks.onOpenGlobalSearch?.(this.searchQuery);
    updateDeepHint();
    searchBar.appendChild(deepSearchHint);
    root.appendChild(searchBar);

    // Shelf Category Tabs
    const tabsContainer = document.createElement('div');
    tabsContainer.className = 'yj-shelf-tabs';

    const makeTab = (id: string, label: string, count?: number) => {
      const tab = document.createElement('button');
      tab.className = `yj-shelf-tab ${this.activeShelfId === id ? 'active' : ''}`;
      tab.textContent = count !== undefined ? `${label} (${count})` : label;
      tab.onclick = () => {
        this.activeShelfId = id;
        this.render();
      };
      return tab;
    };

    tabsContainer.appendChild(makeTab('all', '全部', this.books.length));
    for (const shelf of this.shelves) {
      const count = this.books.filter((b) => b.shelfIds.includes(shelf.id)).length;
      tabsContainer.appendChild(makeTab(shelf.id, shelf.name, count));
    }

    const newShelfBtn = document.createElement('button');
    newShelfBtn.className = 'yj-shelf-tab';
    newShelfBtn.textContent = '+ 新建分组';
    newShelfBtn.onclick = async () => {
      const name = window.prompt('请输入新书架分组名称（如：历史、日漫、技术PDF）：');
      if (name && name.trim()) {
        const newShelf: ShelfGroup = {
          id: 'shelf_' + Date.now(),
          name: name.trim(),
          createdAt: Date.now(),
          sortOrder: this.shelves.length + 1,
        };
        await saveShelf(newShelf);
        await this.refreshData();
        this.activeShelfId = newShelf.id;
        this.render();
      }
    };
    tabsContainer.appendChild(newShelfBtn);
    root.appendChild(tabsContainer);

    // Batch Action Bar
    if (this.isBatchMode) {
      const batchBar = document.createElement('div');
      batchBar.className = 'yj-batch-bar';
      batchBar.innerHTML = `
        <span>已选 <b>${this.selectedBookIds.size}</b> 本</span>
        <div style="display:flex; gap:8px;">
          <button id="yj-batch-select-all" class="yj-small-btn">全选当前</button>
          <button id="yj-batch-move" class="yj-small-btn">移至分组</button>
          <button id="yj-batch-delete" class="yj-small-btn danger">删除</button>
        </div>
      `;
      root.appendChild(batchBar);

      batchBar.querySelector('#yj-batch-select-all')?.addEventListener('click', () => {
        const filtered = this.getFilteredBooks();
        if (this.selectedBookIds.size === filtered.length) {
          this.selectedBookIds.clear();
        } else {
          filtered.forEach((b) => this.selectedBookIds.add(b.id));
        }
        this.render();
      });

      batchBar.querySelector('#yj-batch-move')?.addEventListener('click', async () => {
        if (this.selectedBookIds.size === 0) return;
        const names = this.shelves.map((s, idx) => `${idx + 1}. ${s.name}`).join('\n');
        const choice = window.prompt(`输入目标分组序号：\n${names}`);
        if (!choice) return;
        const idx = parseInt(choice, 10) - 1;
        const target = this.shelves[idx];
        if (!target) return;
        for (const book of this.books) {
          if (this.selectedBookIds.has(book.id)) {
            if (!book.shelfIds.includes(target.id)) {
              book.shelfIds = [...book.shelfIds, target.id];
              await saveBook(book);
            }
          }
        }
        this.selectedBookIds.clear();
        this.isBatchMode = false;
        await this.refreshData();
        this.render();
      });

      batchBar.querySelector('#yj-batch-delete')?.addEventListener('click', async () => {
        if (this.selectedBookIds.size === 0) return;
        if (!window.confirm(`确定删除选中的 ${this.selectedBookIds.size} 本书及其笔记吗？`)) return;
        for (const book of this.books) {
          if (this.selectedBookIds.has(book.id)) {
            await this.callbacks.onDeleteBook?.(book);
          }
        }
        this.selectedBookIds.clear();
        this.isBatchMode = false;
        await this.refreshData();
        this.render();
      });
    }

    // List/Grid Container (kept separate from search input so typing never loses focus)
    const booksStage = document.createElement('div');
    booksStage.id = 'yj-books-stage';
    root.appendChild(booksStage);
    this.container.appendChild(root);

    this.renderBookItems(booksStage);

    // Event bindings
    searchInput.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.renderedCount = CHUNK_SIZE;
      updateDeepHint();
      this.renderBookItems(booksStage);
    });

    topBar.querySelector('#yj-btn-viewmode')?.addEventListener('click', () => {
      this.viewMode = this.viewMode === 'grid' ? 'list' : 'grid';
      this.render();
    });

    topBar.querySelector('#yj-btn-batch')?.addEventListener('click', () => {
      this.isBatchMode = !this.isBatchMode;
      this.selectedBookIds.clear();
      this.render();
    });

    const btnWifi = topBar.querySelector('#yj-btn-wifi') as HTMLButtonElement | null;
    if (btnWifi) btnWifi.onclick = () => this.callbacks.onOpenWifi?.();

    const btnImport = topBar.querySelector('#yj-btn-import') as HTMLButtonElement | null;
    if (btnImport) btnImport.onclick = () => this.callbacks.onImportLocal?.();
  }

  private renderBookItems(stage: HTMLElement): void {
    this.observer?.disconnect();
    stage.innerHTML = '';

    const filteredBooks = this.getFilteredBooks();

    if (filteredBooks.length === 0) {
      stage.innerHTML = `
        <div class="yj-empty-state">
          <div style="font-size:40px; margin-bottom:12px;">📚</div>
          <div style="font-weight:600; color:var(--yj-text-primary); margin-bottom:6px;">书架空空如也</div>
          <div>点击右上角「+ 导入」或「WiFi 传书」，电脑拖拽即可秒传海量电子书</div>
        </div>`;
      return;
    }

    const containerEl = document.createElement('div');
    containerEl.className = this.viewMode === 'grid' ? 'yj-book-grid' : 'yj-book-list';
    stage.appendChild(containerEl);

    const appendChunk = (start: number, end: number) => {
      const slice = filteredBooks.slice(start, end);
      for (const book of slice) {
        containerEl.appendChild(this.createBookElement(book));
      }
    };

    appendChunk(0, Math.min(this.renderedCount, filteredBooks.length));

    if (this.renderedCount < filteredBooks.length) {
      const sentinel = document.createElement('div');
      sentinel.style.height = '24px';
      stage.appendChild(sentinel);
      this.observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          const prev = this.renderedCount;
          this.renderedCount = Math.min(filteredBooks.length, prev + CHUNK_SIZE);
          appendChunk(prev, this.renderedCount);
          if (this.renderedCount >= filteredBooks.length) {
            this.observer?.disconnect();
            sentinel.remove();
          }
        }
      });
      this.observer.observe(sentinel);
    }
  }

  private createBookElement(book: BookRecord): HTMLElement {
    const isSelected = this.selectedBookIds.has(book.id);
    const pct = Math.round((book.progress || 0) * 100);
    const badgeLabel = book.isMangaMode ? '漫画' : book.format.toUpperCase();

    if (this.viewMode === 'list') {
      const row = document.createElement('div');
      row.className = `yj-book-list-item ${isSelected ? 'selected' : ''}`;
      row.innerHTML = `
        ${this.isBatchMode ? `<input type="checkbox" ${isSelected ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--yj-primary);" />` : ''}
        <div class="yj-book-list-cover">
          ${book.coverDataUrl ? `<img src="${book.coverDataUrl}" alt="${book.title}" loading="lazy" />` : ''}
        </div>
        <div style="flex:1; min-width:0;">
          <div style="font-weight:600; font-size:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(book.title)}</div>
          <div style="font-size:12px; color:var(--yj-text-secondary); margin-top:3px;">${escapeHtml(book.author)} · ${badgeLabel} · ${(book.fileSize / 1024 / 1024).toFixed(1)} MB</div>
          <div style="font-size:11px; color:var(--yj-primary); margin-top:4px;">已读 ${pct}%${book.notesCount > 0 ? ` · ${book.notesCount} 条段评` : ''}</div>
        </div>
        ${!this.isBatchMode ? `<button class="yj-more-btn" title="删除书籍">✕</button>` : ''}
      `;
      row.onclick = (e) => {
        if ((e.target as HTMLElement).closest('.yj-more-btn')) {
          e.stopPropagation();
          void this.handleSingleDelete(book);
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
    card.innerHTML = `
      <div class="yj-book-cover-wrapper">
        ${book.coverDataUrl ? `<img src="${book.coverDataUrl}" alt="${escapeHtml(book.title)}" loading="lazy"/>` : `<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:12px;color:#888;padding:8px;text-align:center;">${escapeHtml(book.title)}</div>`}
        <div class="yj-format-badge">${badgeLabel}</div>
        ${pct > 0 ? `<div class="yj-progress-badge">${pct}%</div>` : ''}
        ${this.isBatchMode ? `<div class="yj-select-check ${isSelected ? 'checked' : ''}">${isSelected ? '✓' : ''}</div>` : ''}
      </div>
      <div class="yj-book-title">${escapeHtml(book.title)}</div>
      <div class="yj-book-author">${escapeHtml(book.author)}</div>
    `;
    card.onclick = () => {
      if (this.isBatchMode) {
        this.toggleSelect(book.id);
      } else {
        this.callbacks.onOpenBook?.(book);
      }
    };
    return card;
  }

  private toggleSelect(bookId: string): void {
    if (this.selectedBookIds.has(bookId)) {
      this.selectedBookIds.delete(bookId);
    } else {
      this.selectedBookIds.add(bookId);
    }
    this.render();
  }

  private async handleSingleDelete(book: BookRecord): Promise<void> {
    if (!window.confirm(`确定从书架删除《${book.title}》？`)) return;
    await this.callbacks.onDeleteBook?.(book);
    await this.refreshData();
    this.render();
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
