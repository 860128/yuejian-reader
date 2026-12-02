import { BookRecord } from '../types/models';
import { getAllBooks } from '../services/db';
import {
  BookSearchHit,
  GlobalBookSearchResult,
  searchLibraryFullText,
} from '../services/globalSearch';

export class GlobalSearchModal {
  private container: HTMLElement;
  private backdrop: HTMLElement | null = null;
  private abortController: AbortController | null = null;
  private results: GlobalBookSearchResult[] = [];
  private currentQuery = '';
  private onJumpToHit: (book: BookRecord, hit: BookSearchHit, query: string) => void;
  private onClose?: () => void;

  constructor(
    container: HTMLElement,
    opts: {
      initialQuery?: string;
      onJumpToHit: (book: BookRecord, hit: BookSearchHit, query: string) => void;
      onClose?: () => void;
    }
  ) {
    this.container = container;
    this.currentQuery = opts.initialQuery ?? '';
    this.onJumpToHit = opts.onJumpToHit;
    this.onClose = opts.onClose;
  }

  public show(): void {
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'yj-modal-backdrop';
    this.backdrop.style.alignItems = 'stretch';
    this.backdrop.style.padding = '0';

    const card = document.createElement('div');
    card.className = 'yj-global-search-panel';
    card.innerHTML = `
      <div class="yj-gs-header">
        <input id="yj-gs-input" type="search" placeholder="输入字、词或段落，跨全书库正文检索..." value="${escapeHtml(this.currentQuery)}" />
        <button id="yj-gs-run" class="yj-pill-btn-primary" style="white-space:nowrap;">搜索</button>
        <button id="yj-gs-close" class="yj-small-btn" style="padding:8px 10px;">关闭</button>
      </div>
      <div id="yj-gs-status" class="yj-gs-status">支持 EPUB / TXT / PDF / MOBI / AZW3 / FB2 全文及本章说笔记检索，点击结果直达段落</div>
      <div id="yj-gs-results" class="yj-gs-results">
        <div style="text-align:center; padding:48px 20px; color:var(--yj-text-secondary); font-size:13px;">输入关键词并点击「搜索」，即可检索本地全部藏书</div>
      </div>
    `;

    this.backdrop.appendChild(card);
    this.container.appendChild(this.backdrop);

    const input = card.querySelector('#yj-gs-input') as HTMLInputElement;
    const runBtn = card.querySelector('#yj-gs-run') as HTMLButtonElement;
    const closeBtn = card.querySelector('#yj-gs-close') as HTMLButtonElement;
    const statusEl = card.querySelector('#yj-gs-status') as HTMLElement;
    const resultsEl = card.querySelector('#yj-gs-results') as HTMLElement;

    closeBtn.addEventListener('click', () => this.hide());

    const startSearch = async () => {
      const q = input.value.trim();
      if (!q) return;
      this.currentQuery = q;

      if (this.abortController) {
        this.abortController.abort();
      }
      const controller = new AbortController();
      this.abortController = controller;
      this.results = [];
      resultsEl.innerHTML = '';
      runBtn.textContent = '搜索中…';

      const books = await getAllBooks();
      let totalHits = 0;

      await searchLibraryFullText({
        query: q,
        books,
        signal: controller.signal,
        onProgress: (done, total, currentTitle) => {
          if (controller.signal.aborted) return;
          if (done < total) {
            statusEl.textContent = `正在检索 ${done + 1} / ${total} 本：《${currentTitle}》 · 已匹配 ${totalHits} 处`;
          } else {
            statusEl.textContent =
              totalHits > 0
                ? `检索完成：共 ${this.results.length} 本书、${totalHits} 处匹配（点击直达对应段落）`
                : `检索完成：未在 ${total} 本书中发现“${q}”`;
          }
        },
        onResult: (res) => {
          if (controller.signal.aborted) return;
          this.results.push(res);
          totalHits += res.hits.length;
          this.appendBookResultCard(resultsEl, res, q);
        },
      });

      runBtn.textContent = '搜索';
      if (this.results.length === 0 && !controller.signal.aborted) {
        resultsEl.innerHTML = `<div style="text-align:center; padding:48px 20px; color:var(--yj-text-secondary);">未找到包含“${escapeHtml(q)}”的段落</div>`;
      }
    };

    runBtn.addEventListener('click', () => void startSearch());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void startSearch();
    });

    setTimeout(() => input.focus(), 50);
    if (this.currentQuery.trim()) {
      void startSearch();
    }
  }

  private appendBookResultCard(
    container: HTMLElement,
    res: GlobalBookSearchResult,
    query: string
  ): void {
    const card = document.createElement('div');
    card.className = 'yj-gs-book-card';

    card.innerHTML = `
      <div class="yj-gs-book-head">
        <div style="font-weight:700; font-size:15px;">《${escapeHtml(res.book.title)}》</div>
        <span class="yj-count-pill">${res.hits.length} 处匹配</span>
      </div>
    `;

    const list = document.createElement('div');
    list.style.cssText = 'display:flex; flex-direction:column; gap:8px;';

    for (const hit of res.hits) {
      const item = document.createElement('div');
      item.className = 'yj-gs-hit-item';
      item.innerHTML = `
        <div style="font-size:11px; color:var(--yj-primary); margin-bottom:3px; display:flex; justify-content:space-between;">
          <span>${escapeHtml(hit.chapterTitle)}${hit.isAnnotation ? ' · 笔记' : ''}</span>
          <span>直达 →</span>
        </div>
        <div style="font-size:13px; line-height:1.55; color:var(--yj-text-primary);">
          ${escapeHtml(hit.excerptBefore)}<mark class="yj-mark">${escapeHtml(hit.matchText)}</mark>${escapeHtml(hit.excerptAfter)}
        </div>
      `;
      item.addEventListener('click', () => {
        this.hide();
        this.onJumpToHit(res.book, hit, query);
      });
      list.appendChild(item);
    }

    card.appendChild(list);
    container.appendChild(card);
  }

  public hide(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.backdrop?.remove();
    this.backdrop = null;
    this.onClose?.();
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
