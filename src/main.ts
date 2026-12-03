import './ui/styles/theme.css';
import { App as CapApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { BookRecord, BookUploadedEvent } from './types/models';
import {
  backfillBooksV2Metadata,
  deleteBook,
  getBook,
  getReaderSettings,
  restoreBookToShelf,
} from './services/db';
import { ingestBookFile, detectFormat } from './services/bookIngest';
import { seedSampleBooksIfNeeded } from './services/sampleBooks';
import {
  acknowledgeUpload,
  deleteNativeBookFile,
  isNativeAndroid,
  listPendingUploads,
  loadBookFile,
  pickLocalBookFiles,
} from './services/nativeBridge';
import { BookshelfView } from './ui/BookshelfView';
import { NotesHubView } from './ui/NotesHubView';
import { WifiTransferModal } from './ui/WifiTransferModal';
import { GlobalSearchModal } from './ui/GlobalSearchModal';
import { ProfileView } from './ui/ProfileView';
import { ReadingStatsView } from './ui/ReadingStatsView';
import { ReaderView } from './ui/ReaderView';

type ActiveTab = 'shelf' | 'notes' | 'stats';

class YueJianApp {
  private mainEl: HTMLElement;
  private navEl: HTMLElement;
  private modalHostEl: HTMLElement;
  private readerHostEl: HTMLElement;

  private activeTab: ActiveTab = 'shelf';
  private bookshelfView: BookshelfView | null = null;
  private notesHubView: NotesHubView | null = null;
  private profileView: ProfileView | null = null;
  private activeStatsView: ReadingStatsView | null = null;
  private activeReader: ReaderView | null = null;
  private activeWifiModal: WifiTransferModal | null = null;
  private activeSearchModal: GlobalSearchModal | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.mainEl = document.getElementById('app-main')!;
    this.navEl = document.getElementById('app-nav')!;
    this.modalHostEl = document.getElementById('app-modal-host')!;
    this.readerHostEl = document.getElementById('app-reader-host')!;
  }

  public async init(): Promise<void> {
    if (isNativeAndroid()) {
      void StatusBar.setStyle({ style: Style.Light }).catch(() => {});
    }

    await seedSampleBooksIfNeeded();
    await backfillBooksV2Metadata();
    await this.syncAppTheme();
    await this.recoverPendingWifiUploads();
    this.bindBottomNav();
    this.bindAndroidBackButton();
    await this.switchTab('shelf');
  }

  private async syncAppTheme(): Promise<void> {
    const settings = await getReaderSettings();
    document.body.classList.remove('app-dark', 'app-sepia', 'app-mist');
    if (settings.theme === 'dark') document.body.classList.add('app-dark');
  }

  private async recoverPendingWifiUploads(): Promise<void> {
    const pending = await listPendingUploads();
    if (pending.length === 0) return;
    for (const ev of pending) {
      await this.ingestNativeUploadEvent(ev);
    }
    this.showToast(`已从局域网传输恢复 ${pending.length} 本新书`);
  }

  private async ingestNativeUploadEvent(ev: BookUploadedEvent): Promise<BookRecord | undefined> {
    if (!detectFormat(ev.fileName)) {
      await acknowledgeUpload(ev.nativePath);
      return undefined;
    }
    try {
      const dummyBook = {
        id: 'tmp',
        title: ev.fileName,
        author: '',
        format: detectFormat(ev.fileName)!,
        fileSize: ev.fileSize,
        nativePath: ev.nativePath,
        fileName: ev.fileName,
        shelfIds: [],
        addedAt: 0,
        lastReadAt: 0,
        progress: 0,
        notesCount: 0,
      } satisfies BookRecord;
      const file = await loadBookFile(dummyBook);
      const record = await ingestBookFile({
        file,
        nativePath: ev.nativePath,
        fileSize: ev.fileSize,
        onRestoredHistory: (restored, count) => {
          this.showToast(
            count > 0
              ? `已自动恢复《${restored.title}》的 ${count} 条历史笔记与阅读进度`
              : `已自动恢复《${restored.title}》的历史阅读进度`
          );
        },
      });
      await acknowledgeUpload(ev.nativePath);
      if (this.activeTab === 'shelf') {
        await this.bookshelfView?.refreshData();
        this.bookshelfView?.render();
      }
      return record;
    } catch (e) {
      console.error('Failed to ingest uploaded book:', e);
      return undefined;
    }
  }

  private bindBottomNav(): void {
    this.navEl.querySelectorAll('.yj-nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = (btn as HTMLElement).dataset.nav;
        if (action === 'wifi') {
          this.openWifiModal();
          return;
        }
        if (action === 'shelf' || action === 'notes' || action === 'stats') {
          void this.switchTab(action);
        }
      });
    });
  }

  private async switchTab(tab: ActiveTab): Promise<void> {
    this.activeTab = tab;
    this.navEl.querySelectorAll('.yj-nav-item').forEach((btn) => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.nav === tab);
    });

    if (tab === 'shelf') {
      if (!this.bookshelfView) {
        this.bookshelfView = new BookshelfView(this.mainEl, {
          onOpenBook: (book) => this.openBook(book),
          onImportLocal: () => void this.handleImportLocal(),
          onOpenWifi: () => this.openWifiModal(),
          onOpenGlobalSearch: (q) => this.openGlobalSearch(q),
          onDeleteBook: async (book, opts) => {
            const keepFile = Boolean(opts?.keepFile);
            await deleteBook(book.id, { keepNotes: true, keepFile });
            if (!keepFile) {
              await deleteNativeBookFile(book.nativePath);
              this.showToast(`已删除《${book.title}》应用内本地副本，笔记与统计已保留`);
            } else {
              this.showToast(`已将《${book.title}》移出书架，本地文件与笔记均已保留`);
            }
          },
          onRestoreBook: async (book) => {
            await restoreBookToShelf(book.id);
            this.showToast(`已将《${book.title}》重新放回书架`);
          },
        });
      }
      await this.bookshelfView.mount();
    } else if (tab === 'notes') {
      this.notesHubView = new NotesHubView(this.mainEl, {
        onJumpToAnnotation: async (bookId, cfi, sectionIndex) => {
          const book = await getBook(bookId);
          if (!book || (book.isRemoved && !book.fileKept)) {
            this.showToast('该书本地文件已删除，重新导入同一本书即可自动恢复笔记并跳转');
            return;
          }
          this.openBook(book, { cfi: cfi || undefined, sectionIndex });
        },
      });
      await this.notesHubView.mount();
    } else {
      this.profileView = new ProfileView(this.mainEl, {
        onOpenReadingStats: () => this.openReadingStats(),
        onOpenReadingBooks: () => {
          void this.jumpToBookshelfFilter('progress', 'reading-active', '在读书籍');
        },
        onOpenFinishedBooks: () => {
          void this.jumpToBookshelfFilter('progress', 'finished', '已读完');
        },
        onOpenNotes: () => {
          void this.switchTab('notes');
        },
        onOpenShelves: () => {
          void this.switchTab('shelf');
        },
        onOpenWifi: () => this.openWifiModal(),
        onThemeChanged: () => {
          void this.syncAppTheme();
        },
        onDataImported: () => {
          void this.profileView?.refreshAndRender();
        },
      });
      await this.profileView.mount();
    }
  }

  private async jumpToBookshelfFilter(
    type: 'progress' | 'category' | 'shelf',
    id: string,
    title: string
  ): Promise<void> {
    await this.switchTab('shelf');
    await this.bookshelfView?.openSubFilter(type, id, title);
  }

  private openReadingStats(): void {
    if (this.activeStatsView?.isOpen()) return;
    this.activeStatsView = new ReadingStatsView(this.modalHostEl, {
      onClose: () => {
        this.activeStatsView = null;
      },
      onOpenBook: (book) => {
        this.activeStatsView?.close();
        this.activeStatsView = null;
        this.openBook(book);
      },
      onOpenNotes: () => {
        this.activeStatsView?.close();
        this.activeStatsView = null;
        void this.switchTab('notes');
      },
      onOpenFinished: () => {
        this.activeStatsView?.close();
        this.activeStatsView = null;
        void this.jumpToBookshelfFilter('progress', 'finished', '已读完');
      },
    });
    void this.activeStatsView.mount();
  }

  private async handleImportLocal(): Promise<void> {
    const picked = await pickLocalBookFiles();
    const nativeFiles = picked.nativeFiles ?? [];
    const webFiles = picked.webFiles ?? [];
    const total = nativeFiles.length + webFiles.length;
    if (total === 0) return;

    this.showToast(`正在导入 ${total} 本书到书架...`);
    let ok = 0;
    let restoredMsg = '';

    for (const nf of nativeFiles) {
      if (!detectFormat(nf.fileName)) continue;
      try {
        const tempRecord: BookRecord = {
          id: 'tmp',
          title: nf.fileName,
          author: '',
          format: detectFormat(nf.fileName)!,
          fileSize: nf.fileSize,
          nativePath: nf.nativePath,
          fileName: nf.fileName,
          shelfIds: [],
          addedAt: 0,
          lastReadAt: 0,
          progress: 0,
          notesCount: 0,
        };
        const file = await loadBookFile(tempRecord);
        await ingestBookFile({
          file,
          nativePath: nf.nativePath,
          fileSize: nf.fileSize,
          onRestoredHistory: (restored, count) => {
            restoredMsg =
              count > 0
                ? `已自动恢复《${restored.title}》的 ${count} 条历史笔记与阅读进度`
                : `已自动恢复《${restored.title}》的历史阅读进度`;
          },
        });
        ok++;
      } catch (e) {
        console.warn('Import failed:', nf.fileName, e);
      }
    }

    for (const wf of webFiles) {
      if (!detectFormat(wf.name)) continue;
      try {
        await ingestBookFile({
          file: wf,
          fileSize: wf.size,
          onRestoredHistory: (restored, count) => {
            restoredMsg =
              count > 0
                ? `已自动恢复《${restored.title}》的 ${count} 条历史笔记与阅读进度`
                : `已自动恢复《${restored.title}》的历史阅读进度`;
          },
        });
        ok++;
      } catch (e) {
        console.warn('Web import failed:', wf.name, e);
      }
    }

    await this.bookshelfView?.refreshData();
    this.bookshelfView?.render();
    this.showToast(restoredMsg || `成功导入 ${ok} 本书`);
  }

  private openWifiModal(): void {
    if (this.activeWifiModal) return;
    this.activeWifiModal = new WifiTransferModal(this.modalHostEl, {
      onFileReceived: (ev) => this.ingestNativeUploadEvent(ev),
      onOpenBook: (book) => this.openBook(book),
      onClose: () => {
        this.activeWifiModal = null;
        if (this.activeTab === 'shelf') {
          void this.bookshelfView?.refreshData().then(() => this.bookshelfView?.render());
        } else if (this.activeTab === 'stats') {
          void this.profileView?.refreshAndRender();
        }
      },
    });
    void this.activeWifiModal.show();
  }

  private openGlobalSearch(initialQuery?: string): void {
    if (this.activeSearchModal) return;
    this.activeSearchModal = new GlobalSearchModal(this.modalHostEl, {
      initialQuery,
      onJumpToHit: (book, hit, query) => {
        this.activeSearchModal = null;
        this.openBook(book, {
          cfi: hit.cfi || undefined,
          sectionIndex: hit.sectionIndex,
          searchQuery: query,
        });
      },
      onClose: () => {
        this.activeSearchModal = null;
      },
    });
    this.activeSearchModal.show();
  }

  private openBook(
    book: BookRecord,
    initialJump?: { cfi?: string; sectionIndex?: number; searchQuery?: string }
  ): void {
    this.navEl.style.display = 'none';
    this.activeReader = new ReaderView(
      this.readerHostEl,
      book,
      {
        onExit: async () => {
          this.activeReader = null;
          this.navEl.style.display = 'flex';
          await this.syncAppTheme();
          if (this.activeTab === 'shelf') {
            await this.bookshelfView?.refreshData();
            this.bookshelfView?.render();
          } else if (this.activeTab === 'notes') {
            await this.notesHubView?.refreshData();
            this.notesHubView?.render();
          } else {
            await this.profileView?.refreshAndRender();
          }
        },
      },
      initialJump
    );
    void this.activeReader.mount();
  }

  private bindAndroidBackButton(): void {
    if (!isNativeAndroid()) return;
    void CapApp.addListener('backButton', () => {
      if (this.activeStatsView?.isOpen()) {
        this.activeStatsView.close();
        this.activeStatsView = null;
        return;
      }
      if (this.activeSearchModal) {
        this.activeSearchModal.hide();
        return;
      }
      if (this.activeWifiModal) {
        void this.activeWifiModal.hide();
        return;
      }
      if (this.activeReader) {
        if (!this.activeReader.hasOpenOverlay()) {
          this.activeReader.close();
        }
        return;
      }
      if (this.activeTab === 'shelf' && this.bookshelfView?.handleBack()) {
        return;
      }
      if (this.activeTab !== 'shelf') {
        void this.switchTab('shelf');
        return;
      }
      void CapApp.exitApp();
    });
  }

  private showToast(msg: string): void {
    let toast = document.getElementById('yj-global-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'yj-global-toast';
      toast.style.cssText =
        'position:fixed; bottom:78px; left:50%; transform:translateX(-50%); background:rgba(24,24,27,0.88); color:#fff; padding:9px 16px; border-radius:999px; font-size:13px; z-index:2000; pointer-events:none; box-shadow:0 4px 12px rgba(0,0,0,0.2);';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.display = 'block';
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      if (toast) toast.style.display = 'none';
    }, 2800);
  }
}

const app = new YueJianApp();
void app.init();
