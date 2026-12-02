import { AnnotationItem, BookRecord } from '../types/models';
import { getAllBooks, getAllAnnotations, deleteAnnotation, exportNotesAsMarkdown, exportBackupJson } from '../services/db';

export class NotesHubView {
  private container: HTMLElement;
  private books: BookRecord[] = [];
  private annotations: AnnotationItem[] = [];
  private selectedBookId: string = 'all';
  private searchQuery: string = '';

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
    root.style.cssText = 'padding: 20px; display:flex; flex-direction:column; gap:20px; padding-bottom:80px;';

    // Summary Card
    const totalHighlights = this.annotations.length;
    const totalThoughts = this.annotations.reduce((acc, curr) => acc + (curr.thoughts?.length || 0), 0);
    const involvedBooksCount = new Set(this.annotations.map(a => a.bookId)).size;

    const summaryCard = document.createElement('div');
    summaryCard.style.cssText = 'background: var(--yj-card-bg); border: 1px solid var(--yj-border); border-radius: 16px; padding: 20px; display: flex; justify-content: space-around; text-align: center; box-shadow: var(--yj-shadow);';
    summaryCard.innerHTML = `
      <div>
        <div style="font-size: 22px; font-weight: 700; color: var(--yj-primary);">${totalHighlights}</div>
        <div style="font-size: 12px; color: var(--yj-text-secondary); margin-top: 4px;">总划线数</div>
      </div>
      <div style="width: 1px; background: var(--yj-border);"></div>
      <div>
        <div style="font-size: 22px; font-weight: 700; color: var(--yj-accent);">${totalThoughts}</div>
        <div style="font-size: 12px; color: var(--yj-text-secondary); margin-top: 4px;">总本章说想法</div>
      </div>
      <div style="width: 1px; background: var(--yj-border);"></div>
      <div>
        <div style="font-size: 22px; font-weight: 700; color: var(--yj-text-primary);">${involvedBooksCount}</div>
        <div style="font-size: 12px; color: var(--yj-text-secondary); margin-top: 4px;">涉及书籍</div>
      </div>
    `;
    root.appendChild(summaryCard);

    // Export & Action Bar
    const actionBar = document.createElement('div');
    actionBar.style.cssText = 'display: flex; gap: 12px;';
    actionBar.innerHTML = `
      <button id="yj-export-md" style="flex:1; background: var(--yj-primary); color:#fff; border:none; padding:10px; border-radius:10px; font-weight:600; cursor:pointer;">导出 Markdown (.md)</button>
      <button id="yj-export-json" style="flex:1; background: var(--yj-hover); color: var(--yj-text-primary); border: 1px solid var(--yj-border); padding:10px; border-radius:10px; font-weight:600; cursor:pointer;">导出全量备份 (.json)</button>
    `;
    root.appendChild(actionBar);

    // Filter & Search
    const filterBar = document.createElement('div');
    filterBar.style.cssText = 'display: flex; gap: 10px;';
    filterBar.innerHTML = `
      <input type="text" id="yj-notes-search" placeholder="搜索划线或想法内容..." value="${this.searchQuery}" style="flex:1; padding:8px 12px; border-radius:8px; border:1px solid var(--yj-border); background:var(--yj-card-bg); color:var(--yj-text-primary); outline:none;" />
    `;
    root.appendChild(filterBar);

    // Annotations List grouped by Book
    const listContainer = document.createElement('div');
    listContainer.style.cssText = 'display: flex; flex-direction: column; gap: 16px;';

    const filteredAnns = this.annotations.filter(a => {
      if (this.selectedBookId !== 'all' && a.bookId !== this.selectedBookId) return false;
      if (this.searchQuery) {
        const q = this.searchQuery.toLowerCase();
        const matchesText = a.selectedText.toLowerCase().includes(q);
        const matchesThought = a.thoughts?.some(t => t.content.toLowerCase().includes(q));
        return matchesText || matchesThought;
      }
      return true;
    });

    if (filteredAnns.length === 0) {
      listContainer.innerHTML = `<div style="text-align:center; padding: 40px; color: var(--yj-text-secondary);">暂无笔记与想法记录</div>`;
    } else {
      // Group by bookId
      const grouped = new Map<string, AnnotationItem[]>();
      for (const ann of filteredAnns) {
        if (!grouped.has(ann.bookId)) grouped.set(ann.bookId, []);
        grouped.get(ann.bookId)!.push(ann);
      }

      for (const [bookId, anns] of grouped.entries()) {
        const book = this.books.find(b => b.id === bookId);
        const isRemovedBook = !book || Boolean(book.isRemoved);
        const bookCard = document.createElement('div');
        bookCard.style.cssText = 'background: var(--yj-card-bg); border: 1px solid var(--yj-border); border-radius: 12px; padding: 16px; display:flex; flex-direction:column; gap:12px;';
        
        let html = `<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-weight: 700; font-size: 15px; border-bottom: 1px solid var(--yj-border); padding-bottom: 8px;"><span>《${book?.title || '未知书籍'}》</span>${isRemovedBook ? `<span style="font-size:11px; font-weight:500; color:var(--yj-text-secondary); background:var(--yj-hover); padding:2px 8px; border-radius:999px; flex-shrink:0;">已删本地文件</span>` : ''}</div>`;

        for (const ann of anns) {
          html += `
            <div style="background: var(--yj-hover); padding: 12px; border-radius: 8px; display: flex; flex-direction: column; gap: 8px; border-left: 4px solid var(--yj-primary);">
              <div style="font-size: 13px; color: var(--yj-text-primary); font-style: italic;">“${ann.selectedText}”</div>
              <div style="font-size: 11px; color: var(--yj-text-secondary);">${ann.chapterTitle || '章节'} · ${new Date(ann.createdAt).toLocaleDateString()}</div>
          `;

          if (ann.thoughts && ann.thoughts.length > 0) {
            html += `<div style="display: flex; flex-direction: column; gap: 4px; margin-top: 4px; border-top: 1px dashed var(--yj-border); padding-top: 6px;">`;
            ann.thoughts.forEach((th, idx) => {
              html += `<div style="font-size: 12px; color: var(--yj-text-primary);"><b>#${idx + 1}</b> ${th.content}</div>`;
            });
            html += `</div>`;
          }

          html += `
              <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:4px;">
                <button class="yj-jump-btn" data-bookid="${ann.bookId}" data-cfi="${ann.cfi}" data-section="${ann.sectionIndex}" style="${isRemovedBook ? 'background:var(--yj-border); color:var(--yj-text-secondary);' : 'background:var(--yj-primary); color:#fff;'} border:none; padding:4px 10px; border-radius:6px; font-size:11px; cursor:pointer;">${isRemovedBook ? '重新导入后可跳转' : '跳转原文'}</button>
                <button class="yj-del-ann" data-id="${ann.id}" style="background:transparent; color:#E74C3C; border:none; padding:4px 8px; border-radius:6px; font-size:11px; cursor:pointer;">删除</button>
              </div>
            </div>
          `;
        }

        bookCard.innerHTML = html;
        listContainer.appendChild(bookCard);
      }
    }

    root.appendChild(listContainer);
    this.container.appendChild(root);

    // Bind Event Listeners
    const searchInput = root.querySelector('#yj-notes-search') as HTMLInputElement;
    if (searchInput) {
      searchInput.oninput = (e) => {
        this.searchQuery = (e.target as HTMLInputElement).value;
        this.render();
      };
    }

    root.querySelector('#yj-export-md')?.addEventListener('click', async () => {
      const md = await exportNotesAsMarkdown();
      downloadFile(md, 'yuejian_notes.md', 'text/markdown');
    });

    root.querySelector('#yj-export-json')?.addEventListener('click', async () => {
      const json = await exportBackupJson();
      downloadFile(json, 'yuejian_backup.json', 'application/json');
    });

    root.querySelectorAll('.yj-jump-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const target = e.currentTarget as HTMLElement;
        const bookId = target.dataset.bookid!;
        const cfi = target.dataset.cfi!;
        const sectionIndex = parseInt(target.dataset.section || '0', 10);
        if (this.callbacks.onJumpToAnnotation) {
          this.callbacks.onJumpToAnnotation(bookId, cfi, sectionIndex);
        }
      });
    });

    root.querySelectorAll('.yj-del-ann').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const target = e.currentTarget as HTMLElement;
        const id = target.dataset.id!;
        if (confirm('确定要删除这条划线与想法吗？')) {
          await deleteAnnotation(id);
          await this.refreshData();
          this.render();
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
