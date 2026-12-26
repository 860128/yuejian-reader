import './ui/styles/theme.css';
import { App as CapApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { BookRecord, BookUploadedEvent } from './types/models';
import {
  backfillBooksV2Metadata,
  deleteBook,
  getAllBooks,
  getBook,
  getReaderSettings,
  onDbMutated,
  restoreBookToShelf,
} from './services/db';
import { ingestBookFile, detectFormat } from './services/bookIngest';
import { findOrphanedNativeFiles, NativeUploadQueue } from './services/uploadQueue';
import { seedSampleBooksIfNeeded } from './services/sampleBooks';
import {
  consumeIncomingPcSyncOnPhone,
  detectLanClientMode,
  getLanLastSyncedAt,
  hasPendingLanPush,
  isLanAuthRequired,
  isLanAuthenticated,
  isLanClientActive,
  isLanConnected,
  markLanOfflineCached,
  onLanSyncStatusChange,
  pullStateFromPhone,
  pushBookCoverToPhone,
  pushStateToPhone,
  submitLanPairingCode,
  syncPhoneSnapshotToNative,
  uploadFileToPhone,
} from './services/lanSync';
import {
  acknowledgeUpload,
  deleteNativeBookFile,
  getWifiServerStatus,
  isNativeAndroid,
  listPendingUploads,
  listStoredBookFiles,
  loadBookFile,
  onBookUploaded,
  onLanServerStateChanged,
  onLanServerStopped,
  onLanSyncPushed,
  pickLocalBookFiles,
  startWifiServer,
} from './services/nativeBridge';
import { BookshelfView } from './ui/BookshelfView';
import { NotesHubView } from './ui/NotesHubView';
import { WifiTransferModal } from './ui/WifiTransferModal';
import { GlobalSearchModal } from './ui/GlobalSearchModal';
import { ProfileView } from './ui/ProfileView';
import { ReadingStatsView } from './ui/ReadingStatsView';
import { AchievementsView } from './ui/AchievementsView';
import { ReaderView } from './ui/ReaderView';
import { recordAchievementAction, syncAndCheckAchievements } from './services/achievements';
import { syncMascotIconFromLogs } from './services/mascotMood';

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
  private activeAchievementsView: AchievementsView | null = null;
  private activeReader: ReaderView | null = null;
  private activeWifiModal: WifiTransferModal | null = null;
  private activeSearchModal: GlobalSearchModal | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private lanServerRunning = false;
  private phoneSyncPushTimer: ReturnType<typeof setTimeout> | null = null;
  private pcSyncPushTimer: ReturnType<typeof setTimeout> | null = null;
  private lanBarEl: HTMLElement | null = null;
  private uploadQueue: NativeUploadQueue<BookRecord>;
  private rescanInFlight: Promise<void> | null = null;

  constructor() {
    this.mainEl = document.getElementById('app-main')!;
    this.navEl = document.getElementById('app-nav')!;
    this.modalHostEl = document.getElementById('app-modal-host')!;
    this.readerHostEl = document.getElementById('app-reader-host')!;
    this.uploadQueue = new NativeUploadQueue<BookRecord>({
      processor: (ev, progress) => this.processQueuedUpload(ev, progress),
      onBatchComplete: (summary) => {
        void syncPhoneSnapshotToNative();
        void this.refreshCurrentTabView();
        if (summary.succeeded > 0 && summary.failed > 0) {
          this.showToast(`已入库 ${summary.succeeded} 本新书，${summary.failed} 本失败`);
        } else if (summary.succeeded > 0) {
          this.showToast(`已成功入库 ${summary.succeeded} 本新书`);
        }
      },
    });
  }

  public async init(): Promise<void> {
    if (!isNativeAndroid()) {
      const isLan = await detectLanClientMode();
      if (isLan) {
        await this.syncAppTheme();
        this.mountLanClientBar();
        this.bindPcLanClientSync();
        if (isLanAuthRequired() && !isLanAuthenticated()) {
          await this.waitForLanPairing();
        }
        this.mainEl.innerHTML =
          '<div style="display:flex;align-items:center;justify-content:center;min-height:60vh;color:var(--yj-text-secondary);font-size:14px;">正在同步手机书架…</div>';
        if (isLanConnected()) {
          void recordAchievementAction('lanOrWifiUsed');
          await pullStateFromPhone().catch(() => false);
        }
        this.bindBottomNav();
        this.bindAndroidBackButton();
        await this.switchTab('shelf');
        return;
      }
    }

    await seedSampleBooksIfNeeded();
    const { orphanNativePaths } = await backfillBooksV2Metadata();
    if (isNativeAndroid() && orphanNativePaths.length > 0) {
      await Promise.all(
        orphanNativePaths.map((p) => deleteNativeBookFile(p).catch(() => {}))
      );
    }
    if (isNativeAndroid()) {
      const stored = await listStoredBookFiles().catch(() => []);
      const staleBins = stored.filter(
        (f) => f.fileName.toLowerCase().endsWith('.bin') && !detectFormat(f.fileName)
      );
      if (staleBins.length > 0) {
        await Promise.all(
          staleBins.map((f) => deleteNativeBookFile(f.nativePath).catch(() => {}))
        );
      }
    }
    await syncAndCheckAchievements({ silent: true });
    void syncMascotIconFromLogs();
    await this.syncAppTheme();

    if (isNativeAndroid()) {
      await consumeIncomingPcSyncOnPhone();
      await syncPhoneSnapshotToNative();
      let status = await getWifiServerStatus().catch(() => ({
        running: false,
        url: '',
        ip: '',
        port: 0,
        uploadedCount: 0,
        autoStartOnOpen: false,
        idleTimeoutMinutes: 120,
      }));
      if (!status.running && status.autoStartOnOpen) {
        try {
          status = await startWifiServer();
        } catch {
          // non-fatal auto-start failure
        }
      }
      this.setLanServerRunning(Boolean(status.running));
      this.bindPhoneLanHostSync();
    }

    this.bindBottomNav();
    this.bindAndroidBackButton();
    await this.switchTab('shelf');
    if (isNativeAndroid()) {
      void this.drainPendingAndOrphanedUploads();
    }
  }

  private waitForLanPairing(): Promise<void> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.id = 'yj-lan-pair-gate';
      overlay.style.cssText =
        'position:fixed;inset:0;z-index:900;background:var(--yj-bg,#f4f6f9);display:flex;align-items:center;justify-content:center;padding:20px;';
      overlay.innerHTML = `
        <div style="width:100%;max-width:380px;background:var(--yj-card-bg,#fff);border:1px solid var(--yj-border,#e5e9f0);border-radius:18px;padding:26px 24px;box-shadow:0 12px 36px rgba(15,23,42,0.12);display:flex;flex-direction:column;gap:14px;">
          <div style="font-size:20px;font-weight:700;color:var(--yj-text-primary,#1c222b);">🔐 输入 6 位配对码</div>
          <div style="font-size:13px;line-height:1.6;color:var(--yj-text-secondary,#64748b);">手机端已开启局域网配对保护，请在手机「阅见 → 传书」弹窗中查看并输入 6 位数字：</div>
          <input id="yj-pair-gate-input" type="text" inputmode="numeric" maxlength="6" placeholder="例如 482916" style="width:100%;box-sizing:border-box;padding:12px;border:1px solid var(--yj-border,#d0d7e2);border-radius:12px;background:var(--yj-bg,#f8fafc);color:var(--yj-text-primary,#1c222b);font-size:22px;font-weight:700;letter-spacing:5px;text-align:center;font-family:monospace;outline:none;" />
          <div id="yj-pair-gate-err" style="font-size:12px;color:#dc2626;min-height:18px;"></div>
          <button id="yj-pair-gate-submit" type="button" class="yj-pill-btn-primary" style="width:100%;padding:12px;font-size:15px;">验证并进入书架</button>
        </div>
      `;
      document.body.appendChild(overlay);
      const input = overlay.querySelector<HTMLInputElement>('#yj-pair-gate-input')!;
      const errEl = overlay.querySelector<HTMLElement>('#yj-pair-gate-err')!;
      const btn = overlay.querySelector<HTMLButtonElement>('#yj-pair-gate-submit')!;

      const doSubmit = async () => {
        btn.disabled = true;
        errEl.textContent = '';
        const res = await submitLanPairingCode(input.value);
        btn.disabled = false;
        if (res.ok) {
          overlay.remove();
          resolve();
        } else {
          errEl.textContent = res.error || '配对码错误，请核对后重试';
          input.select();
        }
      };

      btn.addEventListener('click', () => void doSubmit());
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void doSubmit();
        }
      });
      setTimeout(() => input.focus(), 60);
    });
  }

  private setLanServerRunning(running: boolean): void {
    this.lanServerRunning = running;
    const btn = this.navEl.querySelector<HTMLElement>('[data-nav="wifi"]');
    if (!btn) return;
    btn.classList.toggle('server-live', running);
    let dot = btn.querySelector<HTMLElement>('.yj-nav-live-dot');
    if (running && !dot) {
      dot = document.createElement('span');
      dot.className = 'yj-nav-live-dot';
      btn.appendChild(dot);
    } else if (!running && dot) {
      dot.remove();
    }
  }

  private async refreshCurrentTabView(): Promise<void> {
    if (this.activeReader) return;
    if (this.activeTab === 'shelf') {
      await this.bookshelfView?.refreshData();
      this.bookshelfView?.render();
    } else if (this.activeTab === 'notes') {
      await this.notesHubView?.refreshData();
      this.notesHubView?.render();
    } else if (this.activeTab === 'stats') {
      await this.profileView?.refreshAndRender();
    }
  }

  private bindPhoneLanHostSync(): void {
    void onBookUploaded((ev) => {
      this.uploadQueue.enqueue([ev]);
    });

    void onLanSyncPushed(() => {
      void (async () => {
        const merged = await consumeIncomingPcSyncOnPhone();
        if (merged) {
          await this.refreshCurrentTabView();
        }
      })();
    });

    void onLanServerStopped(() => {
      this.setLanServerRunning(false);
    });

    void onLanServerStateChanged(({ running }) => {
      this.setLanServerRunning(Boolean(running));
    });

    onDbMutated(() => {
      if (this.phoneSyncPushTimer) clearTimeout(this.phoneSyncPushTimer);
      const delayMs = this.lanServerRunning ? 700 : 1800;
      this.phoneSyncPushTimer = setTimeout(() => {
        void syncPhoneSnapshotToNative();
      }, delayMs);
    });

    const handlePhoneResume = () => {
      void (async () => {
        const merged = await consumeIncomingPcSyncOnPhone();
        if (merged) {
          await this.refreshCurrentTabView();
        }
        const st = await getWifiServerStatus().catch(() => null);
        if (st) {
          this.setLanServerRunning(Boolean(st.running));
        }
        await this.drainPendingAndOrphanedUploads();
        void syncMascotIconFromLogs();
      })();
    };

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        handlePhoneResume();
      }
    });

    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        handlePhoneResume();
      }
    });
  }

  private mountLanClientBar(): void {
    if (this.lanBarEl) return;
    document.body.classList.add('yj-has-lan-bar');
    const bar = document.createElement('div');
    bar.id = 'yj-lan-status-bar';
    bar.className = 'yj-lan-bar';
    bar.innerHTML = `
      <div class="yj-lan-bar-left">
        <span id="yj-lan-dot" class="yj-lan-dot"></span>
        <span id="yj-lan-status-text">已连接手机端 (${window.location.host})</span>
        <span id="yj-lan-sync-time" style="opacity:0.78;">· 同步中...</span>
      </div>
      <div class="yj-lan-bar-actions">
        <button type="button" id="yj-lan-bar-sync" class="yj-small-btn">🔄 同步</button>
        <a href="/upload" target="_blank" class="yj-small-btn" style="text-decoration:none;">📤 传书</a>
      </div>
    `;
    document.body.prepend(bar);
    this.lanBarEl = bar;

    const wifiNavBtn = this.navEl.querySelector<HTMLElement>('[data-nav="wifi"]');
    if (wifiNavBtn) {
      wifiNavBtn.style.display = 'none';
    }

    const barLeft = bar.querySelector<HTMLElement>('.yj-lan-bar-left');
    if (barLeft) {
      barLeft.style.cursor = 'pointer';
      barLeft.title = '点击查看连接状态与传书入口';
      barLeft.addEventListener('click', () => this.openWifiModal());
    }

    const updateStatusUi = () => {
      const dotEl = bar.querySelector<HTMLElement>('#yj-lan-dot');
      const statusTextEl = bar.querySelector<HTMLElement>('#yj-lan-status-text');
      const timeEl = bar.querySelector<HTMLElement>('#yj-lan-sync-time');
      const syncBtn = bar.querySelector<HTMLButtonElement>('#yj-lan-bar-sync');
      const ts = getLanLastSyncedAt();
      const connected = isLanConnected();
      const pending = hasPendingLanPush();

      if (dotEl) {
        dotEl.style.background = connected
          ? pending
            ? '#f59e0b'
            : '#10b981'
          : '#f59e0b';
      }
      if (statusTextEl) {
        statusTextEl.textContent = connected
          ? pending
            ? '正在向手机回传数据...'
            : `已连接手机端 (${window.location.host})`
          : '手机暂未响应（已离线缓存本地，恢复后自动同步）';
      }
      if (timeEl) {
        timeEl.textContent = ts > 0 ? `· ${new Date(ts).toLocaleTimeString()}` : '';
      }
      if (syncBtn) {
        syncBtn.textContent = connected ? '🔄 同步' : '🔄 重连';
      }
    };
    onLanSyncStatusChange(updateStatusUi);
    updateStatusUi();

    bar.querySelector('#yj-lan-bar-sync')?.addEventListener('click', async () => {
      let ok = await pullStateFromPhone();
      if (ok && hasPendingLanPush()) {
        ok = (await pushStateToPhone()) && ok;
      }
      if (ok) {
        await this.refreshCurrentTabView();
        this.showToast('已恢复连接并完成双向同步');
      } else {
        this.showToast('手机暂未响应，请确认手机开启了电脑端服务或唤醒手机屏幕');
      }
    });
  }

  private bindPcLanClientSync(): void {
    onDbMutated(() => {
      if (!isLanClientActive()) return;
      if (this.pcSyncPushTimer) clearTimeout(this.pcSyncPushTimer);
      this.pcSyncPushTimer = setTimeout(() => {
        void pushStateToPhone();
      }, 800);
    });

    window.addEventListener('pagehide', () => {
      if (isLanClientActive()) {
        void pushStateToPhone({ keepalive: true });
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && isLanClientActive()) {
        void pushStateToPhone({ keepalive: true });
      } else if (!document.hidden && isLanClientActive() && hasPendingLanPush()) {
        void pushStateToPhone();
      }
    });

    setInterval(() => {
      if (document.hidden || !isLanClientActive()) return;
      void (async () => {
        if (hasPendingLanPush()) {
          const pushed = await pushStateToPhone();
          if (pushed && !this.activeReader) {
            await this.refreshCurrentTabView();
          }
          return;
        }
        if (!isLanConnected()) {
          const recovered = await pullStateFromPhone();
          if (recovered && !this.activeReader) {
            await this.refreshCurrentTabView();
          }
          return;
        }
        if (!this.activeReader) {
          const ok = await pullStateFromPhone();
          if (ok) {
            await this.refreshCurrentTabView();
          }
        }
      })();
    }, 10_000);
  }

  private async syncAppTheme(): Promise<void> {
    const settings = await getReaderSettings();
    const isDark = settings.theme === 'dark';
    document.body.classList.remove('app-dark', 'app-sepia', 'app-mist');
    if (isDark) document.body.classList.add('app-dark');
    if (isNativeAndroid()) {
      void StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light }).catch(() => {});
    }
  }

  private async drainPendingAndOrphanedUploads(
    manual = false,
    includeOrphans = true
  ): Promise<void> {
    if (!isNativeAndroid()) return;
    if (this.rescanInFlight) {
      await this.rescanInFlight;
      return;
    }

    this.rescanInFlight = (async () => {
      try {
        const pending = await listPendingUploads();
        let orphans: BookUploadedEvent[] = [];
        if (includeOrphans) {
          const [stored, allBooks] = await Promise.all([
            listStoredBookFiles(),
            getAllBooks({ includeRemoved: true }),
          ]);
          orphans = findOrphanedNativeFiles(stored, allBooks, (fileName) =>
            Boolean(detectFormat(fileName))
          );
        }
        const newlyQueued = this.uploadQueue.enqueue([...pending, ...orphans]);
        if (manual && newlyQueued === 0 && !this.uploadQueue.isBusy()) {
          this.showToast('本地书库文件已全部在书架中，无需补录');
        }
      } catch (e) {
        console.warn('drainPendingAndOrphanedUploads failed:', e);
      } finally {
        this.rescanInFlight = null;
      }
    })();

    await this.rescanInFlight;
  }

  private async processQueuedUpload(
    ev: BookUploadedEvent,
    progress: { index: number; total: number }
  ): Promise<BookRecord | undefined> {
    if (!detectFormat(ev.fileName)) {
      await acknowledgeUpload(ev.nativePath);
      await deleteNativeBookFile(ev.nativePath).catch(() => {});
      return undefined;
    }

    const existingActive = (await getAllBooks({ includeRemoved: true })).find(
      (b) => !b.isRemoved && ((ev.bookId && b.id === ev.bookId) || b.nativePath === ev.nativePath)
    );
    if (existingActive && !existingActive.provisional) {
      await acknowledgeUpload(ev.nativePath);
      return undefined;
    }

    this.showToast(`正在入库新书 (${progress.index}/${progress.total})：${ev.fileName}`);

    const dummyBook = {
      id: ev.bookId || 'tmp',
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
    let duplicateSkipped = false;
    const record = await ingestBookFile({
      file,
      nativePath: ev.nativePath,
      fileSize: ev.fileSize,
      preferredBookId: ev.bookId || existingActive?.id,
      allowUpgradeProvisional: true,
      onDuplicateSkipped: () => {
        duplicateSkipped = true;
      },
      onRestoredHistory: (restored, count) => {
        this.showToast(
          count > 0
            ? `已自动恢复《${restored.title}》的 ${count} 条历史笔记与阅读进度`
            : `已自动恢复《${restored.title}》的历史阅读进度`
        );
      },
    });
    await acknowledgeUpload(ev.nativePath);
    if (duplicateSkipped) {
      if (record.nativePath && record.nativePath !== ev.nativePath) {
        await deleteNativeBookFile(ev.nativePath).catch(() => {});
      }
      void syncPhoneSnapshotToNative();
      return undefined;
    }
    this.activeWifiModal?.notifyBookReceived(ev, record);
    await this.refreshCurrentTabView();
    void syncPhoneSnapshotToNative();
    return record;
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
            void recordAchievementAction('softRemoved');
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
        onOpenAchievements: () => this.openAchievementsView(),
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
      onOpenAchievements: () => this.openAchievementsView(),
    });
    void this.activeStatsView.mount();
  }

  private openAchievementsView(): void {
    if (this.activeAchievementsView?.isOpen()) return;
    this.activeAchievementsView = new AchievementsView(this.modalHostEl, {
      onClose: () => {
        this.activeAchievementsView = null;
        if (this.activeStatsView?.isOpen()) {
          void this.activeStatsView.mount();
        }
        if (this.activeTab === 'stats') {
          void this.profileView?.refreshAndRender();
        }
      },
      onProfileUpdated: () => {
        if (this.activeTab === 'stats') {
          void this.profileView?.refreshAndRender();
        }
      },
    });
    void this.activeAchievementsView.mount();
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
        if (isLanClientActive()) {
          const uploaded = await uploadFileToPhone(wf);
          const ingested = await ingestBookFile({
            file: wf,
            nativePath: uploaded.nativePath,
            fileSize: uploaded.fileSize,
            preferredBookId: uploaded.bookId,
            allowUpgradeProvisional: true,
            onRestoredHistory: (restored, count) => {
              restoredMsg =
                count > 0
                  ? `已传至手机并恢复《${restored.title}》的 ${count} 条历史笔记与进度`
                  : `已传至手机并恢复《${restored.title}》的历史进度`;
            },
          });
          if (ingested.coverDataUrl) {
            void pushBookCoverToPhone(ingested.id, ingested.coverDataUrl);
          }
        } else {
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
        }
        ok++;
      } catch (e) {
        console.warn('Web import failed:', wf.name, e);
      }
    }

    if (isLanClientActive() && ok > 0) {
      await pushStateToPhone();
    }

    await this.bookshelfView?.refreshData();
    this.bookshelfView?.render();
    this.showToast(restoredMsg || `成功导入 ${ok} 本书`);
  }

  private openWifiModal(): void {
    if (this.activeWifiModal) return;
    this.activeWifiModal = new WifiTransferModal(this.modalHostEl, {
      onRescanUploads: () => this.drainPendingAndOrphanedUploads(true),
      onOpenBook: (book) => this.openBook(book),
      onServerStateChanged: (running) => {
        this.setLanServerRunning(running);
        if (running) {
          void syncPhoneSnapshotToNative();
          void recordAchievementAction('lanOrWifiUsed');
        }
      },
      onSyncPulled: () => this.refreshCurrentTabView(),
      onClose: () => {
        this.activeWifiModal = null;
        if (this.activeTab === 'shelf') {
          void this.bookshelfView?.refreshData().then(() => this.bookshelfView?.render());
        } else if (this.activeTab === 'stats') {
          void this.profileView?.refreshAndRender();
        }
      },
    });
    void this.activeWifiModal.show().then(() => {
      if (isNativeAndroid()) {
        void this.drainPendingAndOrphanedUploads(false, false);
      }
    });
  }

  private openGlobalSearch(initialQuery?: string): void {
    if (this.activeSearchModal) return;
    void recordAchievementAction('searchUsed');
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
          void syncMascotIconFromLogs();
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
      if (this.activeAchievementsView?.isOpen()) {
        this.activeAchievementsView.close();
        this.activeAchievementsView = null;
        return;
      }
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
        this.activeWifiModal.minimize();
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
