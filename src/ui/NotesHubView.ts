import { AnnotationItem, BookRecord } from '../types/models';
import {
  getAllBooks,
  getAllAnnotations,
  deleteAnnotation,
  exportNotesAsMarkdown,
  exportBackupJson,
} from '../services/db';
import { groupAndSortAnnotations, NotesSortMode } from './notesSort';

const NOTES_SORT_MODE_KEY = 'yj_notes_sort_mode';

function readInitialSortMode(): NotesSortMode {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(NOTES_SORT_MODE_KEY);
      if (saved === 'latest' || saved === 'chapter') return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'chapter';
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class NotesHubView {
  private container: HTMLElement;
  private books: BookRecord[] = [];
  private annotations: AnnotationItem[] = [];
  private selectedBookId: string = 'all';
  private searchQuery: string = '';
  private sortMode: NotesSortMode = readInitialSortMode();

  private listContainerEl: HTMLElement | null = null;
  private totalHighlightsEl: HTMLElement | null = null;
  private totalThoughtsEl: HTMLElement | null = null;
  private involvedBooksEl: HTMLElement | null = null;
  private sortToggleContainerEl: HTMLElement | null = null;

  private callbacks: {
    onJumpToAnnotation?: (bookId: string, cfi: string, sectionIndex: number) => void;
  } = {};

  constructor(container: HTMLElement, callbacks: typeof NotesHubView.prototype.callbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public async mount(): Promise<void> {
    await this.refreshData();
    this.render();
  }

  public async refreshData(): Promise<void> {
    this.books = await getAllBooks({ includeRemoved: true });
    this.annotations = await getAllAnnotations();
  }

  public render(): void {
    this.container.innerHTML = '';
    const root = document.createElement('div');
    root.style.cssText = 'padding: 20px; display:flex; flex-direction:column; gap:16px; padding-bottom:80px;';

    // Summary Card
    const summaryCard = document.createElement('div');
    summaryCard.style.cssText = 'background: var(--yj-card-bg); border: 1px solid var(--yj-border); border-radius: 16px; padding: 20px; display: flex; justify-content: space-around; text-align: center; box-shadow: var(--yj-shadow);';
    summaryCard.innerHTML = `
      <div>
        <div id="yj-notes-total-hl" style="font-size: 22px; font-weight: 700; color: var(--yj-primary);">0</div>
        <div style="font-size: 12px; color: var(--yj-text-secondary); margin-top: 4px;">总划线数</div>
      </div>
      <div style="width: 1px; background: var(--yj-border);"></div>
      <div>
        <div id="yj-notes-total-th" style="font-size: 22px; font-weight: 700; color: var(--yj-accent);">0</div>
        <div style="font-size: 12px; color: var(--yj-text-secondary); margin-top: 4px;">总本章说想法</div>
      </div>
      <div style="width: 1px; background: var(--yj-border);"></div>
      <div>
        <div id="yj-notes-total-bk" style="font-size: 22px; font-weight: 700; color: var(--yj-text-primary);">0</div>
        <div style="font-size: 12px; color: var(--yj-text-secondary); margin-top: 4px;">涉及书籍</div>
      </div>
    `;
    this.totalHighlightsEl = summaryCard.querySelector('#yj-notes-total-hl');
    this.totalThoughtsEl = summaryCard.querySelector('#yj-notes-total-th');
    this.involvedBooksEl = summaryCard.querySelector('#yj-notes-total-bk');
    root.appendChild(summaryCard);

    // Export & Action Bar
    const actionBar = document.createElement('div');
    actionBar.style.cssText = 'display: flex; gap: 12px;';
    actionBar.innerHTML = `
      <button id="yj-export-md" style="flex:1; background: var(--yj-primary); color:#fff; border:none; padding:10px; border-radius:10px; font-weight:600; cursor:pointer;">导出 Markdown (.md)</button>
      <button id="yj-export-json" style="flex:1; background: var(--yj-hover); color: var(--yj-text-primary); border: 1px solid var(--yj-border); padding:10px; border-radius:10px; font-weight:600; cursor:pointer;">导出全量备份 (.json)</button>
    `;
    root.appendChild(actionBar);

    // Filter, Search & Sort Toggle Bar
    const filterBar = document.createElement('div');
    filterBar.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;';

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.id = 'yj-notes-search';
    searchInput.placeholder = '搜索书名、划线或想法内容...';
    searchInput.value = this.searchQuery;
    searchInput.style.cssText = 'flex:1; min-width: 180px; padding:8px 12px; border-radius:8px; border:1px solid var(--yj-border); background:var(--yj-card-bg); color:var(--yj-text-primary); outline:none; font-size:13px;';
    searchInput.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.renderNotesList();
    });
    filterBar.appendChild(searchInput);

    const sortToggle = document.createElement('div');
    sortToggle.id = 'yj-notes-sort-toggle';
    sortToggle.style.cssText = 'display: inline-flex; background: var(--yj-card-bg); border: 1px solid var(--yj-border); border-radius: 999px; padding: 3px; gap: 2px; flex-shrink: 0;';
    sortToggle.innerHTML = `
      <button type="button" class="yj-notes-sort-btn" data-sort="chapter" style="border:none; border-radius:999px; padding:5px 11px; font-size:12px; font-weight:600; cursor:pointer; transition:all 150ms ease;">按章节</button>
      <button type="button" class="yj-notes-sort-btn" data-sort="latest" style="border:none; border-radius:999px; padding:5px 11px; font-size:12px; font-weight:600; cursor:pointer; transition:all 150ms ease;">按最新</button>
    `;
    this.sortToggleContainerEl = sortToggle;
    sortToggle.querySelectorAll<HTMLButtonElement>('.yj-notes-sort-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.sort as NotesSortMode;
        if (nextMode !== 'chapter' && nextMode !== 'latest') return;
        if (this.sortMode === nextMode) return;
        this.sortMode = nextMode;
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(NOTES_SORT_MODE_KEY, nextMode);
          }
        } catch {
          // ignore storage errors
        }
        this.updateSortToggleUi();
        this.renderNotesList();
      });
    });
    filterBar.appendChild(sortToggle);
    root.appendChild(filterBar);

    const listContainer = document.createElement('div');
    listContainer.style.cssText = 'display: flex; flex-direction: column; gap: 16px;';
    this.listContainerEl = listContainer;
    root.appendChild(listContainer);

    this.container.appendChild(root);

    actionBar.querySelector('#yj-export-md')?.addEventListener('click', async () => {
      const md = await exportNotesAsMarkdown();
      downloadFile(md, 'yuejian_notes.md', 'text/markdown');
    });

    actionBar.querySelector('#yj-export-json')?.addEventListener('click', async () => {
      const json = await exportBackupJson();
      downloadFile(json, 'yuejian_backup.json', 'application/json');
    });

    this.updateSummaryUi();
    this.updateSortToggleUi();
    this.renderNotesList();
  }

  private updateSummaryUi(): void {
    const totalHighlights = this.annotations.length;
    const totalThoughts = this.annotations.reduce((acc, curr) => acc + (curr.thoughts?.length || 0), 0);
    const involvedBooksCount = new Set(this.annotations.map((a) => a.bookId)).size;

    if (this.totalHighlightsEl) this.totalHighlightsEl.textContent = String(totalHighlights);
    if (this.totalThoughtsEl) this.totalThoughtsEl.textContent = String(totalThoughts);
    if (this.involvedBooksEl) this.involvedBooksEl.textContent = String(involvedBooksCount);
  }

  private updateSortToggleUi(): void {
    if (!this.sortToggleContainerEl) return;
    this.sortToggleContainerEl.querySelectorAll<HTMLButtonElement>('.yj-notes-sort-btn').forEach((btn) => {
      const active = btn.dataset.sort === this.sortMode;
      btn.style.background = active ? 'var(--yj-primary)' : 'transparent';
      btn.style.color = active ? '#ffffff' : 'var(--yj-text-secondary)';
    });
  }

  private renderNotesList(): void {
    const listContainer = this.listContainerEl;
    if (!listContainer) return;
    listContainer.innerHTML = '';

    const bookById = new Map(this.books.map((b) => [b.id, b]));
    const q = this.searchQuery.trim().toLowerCase();

    const filteredAnns = this.annotations.filter((a) => {
      if (this.selectedBookId !== 'all' && a.bookId !== this.selectedBookId) return false;
      if (q) {
        const bookTitle = (bookById.get(a.bookId)?.title || '').toLowerCase();
        const matchesBook = bookTitle.includes(q);
        const matchesText = a.selectedText.toLowerCase().includes(q);
        const matchesThought = a.thoughts?.some((t) => t.content.toLowerCase().includes(q));
        return matchesBook || matchesText || matchesThought;
      }
      return true;
    });

    if (filteredAnns.length === 0) {
      listContainer.innerHTML = `<div style="text-align:center; padding: 40px; color: var(--yj-text-secondary);">暂无匹配的笔记与想法记录</div>`;
      return;
    }

    const groups = groupAndSortAnnotations(filteredAnns, this.sortMode);

    for (const { bookId, annotations: anns } of groups) {
      const book = bookById.get(bookId);
      const isRemovedBook = !book || Boolean(book.isRemoved);
      const bookCard = document.createElement('div');
      bookCard.style.cssText = 'background: var(--yj-card-bg); border: 1px solid var(--yj-border); border-radius: 12px; padding: 16px; display:flex; flex-direction:column; gap:12px;';

      let html = `<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-weight: 700; font-size: 15px; border-bottom: 1px solid var(--yj-border); padding-bottom: 8px;"><span>《${escapeHtml(book?.title || '未知书籍')}》</span>${isRemovedBook ? `<span style="font-size:11px; font-weight:500; color:var(--yj-text-secondary); background:var(--yj-hover); padding:2px 8px; border-radius:999px; flex-shrink:0;">已删本地文件</span>` : ''}</div>`;

      for (const ann of anns) {
        const hasThoughts = Boolean(ann.thoughts && ann.thoughts.length > 0);
        const dateStr = new Date(
          hasThoughts ? ann.updatedAt || ann.createdAt : ann.createdAt
        ).toLocaleDateString();

        html += `<div style="background: var(--yj-hover); padding: 12px 13px; border-radius: 10px; display: flex; flex-direction: column; gap: 8px;">`;

        if (hasThoughts) {
          const multi = ann.thoughts.length > 1;
          html += `<div style="display: flex; flex-direction: column; gap: 4px;">`;
          ann.thoughts.forEach((th, idx) => {
            html += `<div style="font-size: 15px; font-weight: 500; line-height: 1.55; color: var(--yj-text-primary); word-break: break-word;">${multi ? `<span style="font-size:12px; font-weight:700; color:var(--yj-primary); margin-right:6px;">#${idx + 1}</span>` : ''}${escapeHtml(th.content)}</div>`;
          });
          html += `</div>`;
          html += `<div style="border-left: 2px solid var(--yj-border); padding-left: 10px; font-size: 13px; line-height: 1.5; color: var(--yj-text-secondary); word-break: break-word;">“${escapeHtml(ann.selectedText)}”</div>`;
        } else {
          html += `
            <div style="display:flex; align-items:flex-start; gap:8px;">
              <span style="width:20px; height:20px; border-radius:50%; border:1px solid var(--yj-border); display:inline-flex; align-items:center; justify-content:center; font-size:11px; font-weight:700; color:var(--yj-text-secondary); flex-shrink:0; margin-top:2px; font-family:Georgia,serif;">A</span>
              <div style="font-size: 14px; line-height: 1.55; color: var(--yj-text-primary); word-break: break-word;">${escapeHtml(ann.selectedText)}</div>
            </div>
          `;
        }

        html += `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; margin-top:4px;">
              <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                <span style="font-size: 11px; color: var(--yj-text-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(ann.chapterTitle || '章节')} · ${dateStr}</span>
                <button class="yj-del-ann" data-id="${escapeHtml(ann.id)}" style="background:transparent; color:var(--yj-text-secondary); border:none; padding:4px 6px; border-radius:6px; font-size:11px; cursor:pointer; flex-shrink:0; opacity:0.8;">删除</button>
              </div>
              <button class="yj-jump-btn" data-bookid="${escapeHtml(ann.bookId)}" data-cfi="${escapeHtml(ann.cfi || '')}" data-section="${ann.sectionIndex}" style="${isRemovedBook ? 'background:var(--yj-border); color:var(--yj-text-secondary);' : 'background:var(--yj-primary); color:#fff;'} border:none; padding:5px 12px; border-radius:6px; font-size:11px; cursor:pointer; flex-shrink:0;">${isRemovedBook ? '重新导入后可跳转' : '跳转原文'}</button>
            </div>
          </div>
        `;
      }

      bookCard.innerHTML = html;
      listContainer.appendChild(bookCard);
    }

    listContainer.querySelectorAll('.yj-jump-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const target = e.currentTarget as HTMLElement;
        const bookId = target.dataset.bookid!;
        const cfi = target.dataset.cfi || '';
        const sectionIndex = parseInt(target.dataset.section || '0', 10);
        this.callbacks.onJumpToAnnotation?.(bookId, cfi, sectionIndex);
      });
    });

    listContainer.querySelectorAll('.yj-del-ann').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const target = e.currentTarget as HTMLElement;
        const id = target.dataset.id!;
        if (confirm('确定要删除这条划线与想法吗？')) {
          await deleteAnnotation(id);
          await this.refreshData();
          this.updateSummaryUi();
          this.renderNotesList();
        }
      });
    });
  }
}

function downloadFile(content: string, filename: string, mimeType: string): void {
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
