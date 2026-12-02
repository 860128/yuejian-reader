import './ui/styles/theme.css';
import { App as CapApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { BookRecord, BookUploadedEvent } from './types/models';
import {
  deleteBook,
  getAllAnnotations,
  getAllBooks,
  getBook,
  getReaderSettings,
  saveReaderSettings,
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
      this.bookshelfView = new BookshelfView(this.mainEl, {
        onOpenBook: (book) => this.openBook(book),
        onImportLocal: () => void this.handleImportLocal(),
        onOpenWifi: () => this.openWifiModal(),
        onOpenGlobalSearch: (q) => this.openGlobalSearch(q),
        onDeleteBook: async (book) => {
          await deleteBook(book.id);
          await deleteNativeBookFile(book.nativePath);
        },
      });
      await this.bookshelfView.mount();
    } else if (tab === 'notes') {
      this.notesHubView = new NotesHubView(this.mainEl, {
        onJumpToAnnotation: async (bookId, cfi, sectionIndex) => {
          const book = await getBook(bookId);
          if (book) {
            this.openBook(book, { cfi: cfi || undefined, sectionIndex });
          }
        },
      });
      await this.notesHubView.mount();
    } else {
      await this.renderStatsTab();
    }
  }

  private async handleImportLocal(): Promise<void> {
    const picked = await pickLocalBookFiles();
    const nativeFiles = picked.nativeFiles ?? [];
    const webFiles = picked.webFiles ?? [];
    const total = nativeFiles.length + webFiles.length;
    if (total === 0) return;

    this.showToast(`正在导入 ${total} 本书到书架...`);
    let ok = 0;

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
        await ingestBookFile({ file, nativePath: nf.nativePath, fileSize: nf.fileSize });
        ok++;
      } catch (e) {
        console.warn('Import failed:', nf.fileName, e);
      }
    }

    for (const wf of webFiles) {
      if (!detectFormat(wf.name)) continue;
      try {
        await ingestBookFile({ file: wf, fileSize: wf.size });
        ok++;
      } catch (e) {
        console.warn('Web import failed:', wf.name, e);
      }
    }

    await this.bookshelfView?.refreshData();
    this.bookshelfView?.render();
    this.showToast(`成功导入 ${ok} 本书`);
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
          }
        },
      },
      initialJump
    );
    void this.activeReader.mount();
  }

  private async renderStatsTab(): Promise<void> {
    const [books, anns, settings] = await Promise.all([
      getAllBooks(),
      getAllAnnotations(),
      getReaderSettings(),
    ]);
    const totalThoughts = anns.reduce((s, a) => s + (a.thoughts?.length || 0), 0);
    const totalMb = (books.reduce((s, b) => s + (b.fileSize || 0), 0) / 1024 / 1024).toFixed(1);

    this.mainEl.innerHTML = `
      <div style="padding:20px; padding-bottom:84px; display:flex; flex-direction:column; gap:16px;">
        <div style="font-size:20px; font-weight:700;">我的书房</div>
        <div style="background:var(--yj-card-bg); border:1px solid var(--yj-border); border-radius:16px; padding:20px; display:grid; grid-template-columns:repeat(3,1fr); text-align:center; gap:10px;">
          <div><div style="font-size:22px;font-weight:700;color:var(--yj-primary);">${books.length}</div><div style="font-size:12px;color:var(--yj-text-secondary);">本地藏书</div></div>
          <div><div style="font-size:22px;font-weight:700;color:var(--yj-accent);">${totalThoughts}</div><div style="font-size:12px;color:var(--yj-text-secondary);">本章说想法</div></div>
          <div><div style="font-size:22px;font-weight:700;">${totalMb} MB</div><div style="font-size:12px;color:var(--yj-text-secondary);">书库占用</div></div>
        </div>
        <div style="background:var(--yj-card-bg); border:1px solid var(--yj-border); border-radius:14px; padding:16px; display:flex; justify-content:space-between; align-items:center;">
          <div>
            <div style="font-weight:600;">应用深色外观</div>
            <div style="font-size:12px; color:var(--yj-text-secondary);">同步切换书架与阅读器夜间主题</div>
          </div>
          <input id="yj-app-dark-toggle" type="checkbox" ${settings.theme === 'dark' ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--yj-primary);" />
        </div>
        <div style="background:var(--yj-card-bg); border:1px solid var(--yj-border); border-radius:14px; padding:16px; font-size:13px; color:var(--yj-text-secondary); line-height:1.7;">
          <div style="font-weight:700; color:var(--yj-text-primary); margin-bottom:6px;">关于 阅见 (YueJian) v1.0.0</div>
          • 100% 离线本地化书库，彻底告别 500 本书架容量上限<br/>
          • 支持格式：EPUB、PDF、MOBI、AZW3、FB2、CBZ 漫画、TXT（自动识别 UTF-8 / GB18030 编码）<br/>
          • 同 WiFi 局域网拖曳传书 + 微信读书划线 + 起点式「本章说」段评 + 日漫模式
        </div>
      </div>
    `;

    this.mainEl.querySelector('#yj-app-dark-toggle')?.addEventListener('change', async (e) => {
      const dark = (e.target as HTMLInputElement).checked;
      settings.theme = dark ? 'dark' : 'light';
      await saveReaderSettings(settings);
      await this.syncAppTheme();
    });
  }

  private bindAndroidBackButton(): void {
    if (!isNativeAndroid()) return;
    void CapApp.addListener('backButton', () => {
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
