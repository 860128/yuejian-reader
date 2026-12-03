import {
  BookRecord,
  ShelfGroup,
  AnnotationItem,
  ReaderSettings,
  ReadingDailyLog,
  UserProfile,
} from '../types/models';
import { classifyBook, estimateWordCount, isLikelyMangaVolume, isMangaBook } from './bookClassifier';

const DB_NAME = 'yuejian_db_v1';
const DB_VERSION = 2;

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      
      if (!db.objectStoreNames.contains('books')) {
        const bookStore = db.createObjectStore('books', { keyPath: 'id' });
        bookStore.createIndex('lastReadAt', 'lastReadAt', { unique: false });
        bookStore.createIndex('addedAt', 'addedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains('shelves')) {
        const shelfStore = db.createObjectStore('shelves', { keyPath: 'id' });
        shelfStore.createIndex('sortOrder', 'sortOrder', { unique: false });
      }

      if (!db.objectStoreNames.contains('annotations')) {
        const annStore = db.createObjectStore('annotations', { keyPath: 'id' });
        annStore.createIndex('bookId', 'bookId', { unique: false });
        annStore.createIndex('byBookSection', ['bookId', 'sectionIndex'], { unique: false });
      }

      if (!db.objectStoreNames.contains('bookBlobs')) {
        db.createObjectStore('bookBlobs', { keyPath: 'bookId' });
      }

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }

      if (!db.objectStoreNames.contains('readingLogs')) {
        const logStore = db.createObjectStore('readingLogs', { keyPath: 'id' });
        logStore.createIndex('dateKey', 'dateKey', { unique: false });
        logStore.createIndex('bookId', 'bookId', { unique: false });
        logStore.createIndex('yearMonth', 'yearMonth', { unique: false });
        logStore.createIndex('year', 'year', { unique: false });
      }
    };
  });
}

// Books CRUD
export async function getAllBooks(opts?: { includeRemoved?: boolean }): Promise<BookRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readonly');
    const store = tx.objectStore('books');
    const req = store.getAll();
    req.onsuccess = () => {
      const list: BookRecord[] = req.result || [];
      resolve(opts?.includeRemoved ? list : list.filter((b) => !b.isRemoved));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getBook(id: string): Promise<BookRecord | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readonly');
    const store = tx.objectStore('books');
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveBook(book: BookRecord): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readwrite');
    const store = tx.objectStore('books');
    const req = store.put(book);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function deleteBook(
  id: string,
  opts: { keepNotes?: boolean; keepFile?: boolean } = { keepNotes: true, keepFile: false }
): Promise<void> {
  const db = await openDb();
  const keepNotes = opts.keepNotes !== false;
  const keepFile = Boolean(opts.keepFile);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['books', 'annotations', 'bookBlobs'], 'readwrite');
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve();

    const booksStore = tx.objectStore('books');
    if (!keepFile) {
      tx.objectStore('bookBlobs').delete(id);
    }
    const annStore = tx.objectStore('annotations');
    const index = annStore.index('bookId');
    const annReq = index.getAllKeys(id);

    if (!keepNotes && !keepFile) {
      booksStore.delete(id);
      annReq.onsuccess = () => {
        for (const key of annReq.result) {
          annStore.delete(key);
        }
      };
      return;
    }

    const bookReq = booksStore.get(id);
    let bookDone = false;
    let annDone = false;
    let bookRecord: BookRecord | undefined;
    let annCount = 0;

    const finalize = () => {
      if (!bookDone || !annDone || !bookRecord) return;
      if (keepFile) {
        booksStore.put({
          ...bookRecord,
          isRemoved: true,
          removedAt: Date.now(),
          fileKept: true,
        });
        return;
      }
      const hasHistory =
        annCount > 0 ||
        Boolean(bookRecord.isFinished) ||
        (bookRecord.progress || 0) > 0 ||
        (bookRecord.readingSeconds || 0) > 0;
      if (hasHistory) {
        booksStore.put({
          ...bookRecord,
          isRemoved: true,
          removedAt: Date.now(),
          fileKept: false,
          nativePath: undefined,
        });
      } else {
        booksStore.delete(id);
      }
    };

    bookReq.onsuccess = () => {
      bookRecord = bookReq.result as BookRecord | undefined;
      bookDone = true;
      finalize();
    };
    annReq.onsuccess = () => {
      annCount = annReq.result.length;
      annDone = true;
      finalize();
    };
  });
}

export async function restoreBookToShelf(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readwrite');
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve();
    const store = tx.objectStore('books');
    const req = store.get(id);
    req.onsuccess = () => {
      const book = req.result as BookRecord | undefined;
      if (book) {
        store.put({
          ...book,
          isRemoved: false,
          removedAt: undefined,
          fileKept: undefined,
          lastReadAt: Date.now(),
        });
      }
    };
  });
}

// Shelves CRUD
export async function getAllShelves(): Promise<ShelfGroup[]> {
  const db = await openDb();
  let shelves: ShelfGroup[] = await new Promise((resolve, reject) => {
    const tx = db.transaction('shelves', 'readonly');
    const store = tx.objectStore('shelves');
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });

  if (shelves.length === 0) {
    const defaults: ShelfGroup[] = [
      { id: 'reading', name: '在读', createdAt: Date.now(), sortOrder: 0 },
      { id: 'manga', name: '漫画', createdAt: Date.now(), sortOrder: 1 },
      { id: 'pdf', name: 'PDF资料', createdAt: Date.now(), sortOrder: 2 },
    ];
    for (const s of defaults) {
      await saveShelf(s);
    }
    shelves = defaults;
  }
  return shelves.sort((a, b) => a.sortOrder - b.sortOrder);
}

export async function saveShelf(shelf: ShelfGroup): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('shelves', 'readwrite');
    const store = tx.objectStore('shelves');
    const req = store.put(shelf);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function deleteShelf(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('shelves', 'readwrite');
    const store = tx.objectStore('shelves');
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// Annotations CRUD
export async function getAnnotationsByBook(bookId: string): Promise<AnnotationItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('annotations', 'readonly');
    const store = tx.objectStore('annotations');
    const index = store.index('bookId');
    const req = index.getAll(bookId);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllAnnotations(): Promise<AnnotationItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('annotations', 'readonly');
    const store = tx.objectStore('annotations');
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAnnotation(ann: AnnotationItem): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('annotations', 'readwrite');
    const store = tx.objectStore('annotations');
    const req = store.put(ann);
    req.onsuccess = async () => {
      try {
        await recalcBookNotesCount(ann.bookId);
      } catch (e) {
        console.warn('Failed to recalc notes count:', e);
      }
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteAnnotation(id: string): Promise<void> {
  const db = await openDb();
  // First get the annotation to know its bookId
  const anns = await getAllAnnotations();
  const target = anns.find(a => a.id === id);

  return new Promise((resolve, reject) => {
    const tx = db.transaction('annotations', 'readwrite');
    const store = tx.objectStore('annotations');
    const req = store.delete(id);
    req.onsuccess = async () => {
      if (target) {
        try {
          await recalcBookNotesCount(target.bookId);
        } catch (e) {
          console.warn('Failed to recalc notes count:', e);
        }
      }
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function recalcBookNotesCount(bookId: string): Promise<void> {
  const book = await getBook(bookId);
  if (!book) return;
  const anns = await getAnnotationsByBook(bookId);
  book.notesCount = anns.reduce((acc, curr) => acc + (curr.thoughts?.length || 0), 0);
  await saveBook(book);
}

// Blobs
export async function saveBookBlob(bookId: string, blob: Blob): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('bookBlobs', 'readwrite');
    const store = tx.objectStore('bookBlobs');
    const req = store.put({ bookId, blob });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getBookBlob(bookId: string): Promise<Blob | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('bookBlobs', 'readonly');
    const store = tx.objectStore('bookBlobs');
    const req = store.get(bookId);
    req.onsuccess = () => resolve(req.result?.blob);
    req.onerror = () => reject(req.error);
  });
}

// Settings
export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'light',
  fontSize: 18,
  lineHeight: 1.75,
  paragraphSpacing: 0.8,
  pageMargin: 20,
  fontFamily: 'system',
  flow: 'paginated',
  pageTurnMode: 'curl',
  showQidianBadges: true,
  tapParagraphToComment: false,
};

export async function getReaderSettings(): Promise<ReaderSettings> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const store = tx.objectStore('settings');
    const req = store.get('reader');
    req.onsuccess = () => {
      if (req.result && req.result.value) {
        resolve({ ...DEFAULT_READER_SETTINGS, ...req.result.value, tapParagraphToComment: false });
      } else {
        resolve(DEFAULT_READER_SETTINGS);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveReaderSettings(settings: ReaderSettings): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    const store = tx.objectStore('settings');
    const req = store.put({ key: 'reader', value: settings });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// Date & Reading Logs (v2.0)
export function formatDateKey(date: Date = new Date()): {
  dateKey: string;
  yearMonth: string;
  year: string;
} {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return {
    dateKey: `${y}-${m}-${d}`,
    yearMonth: `${y}-${m}`,
    year: y,
  };
}

export async function addReadingSeconds(
  bookId: string,
  seconds: number,
  dateOverride?: Date
): Promise<void> {
  const delta = Math.round(seconds);
  if (!bookId || !Number.isFinite(delta) || delta <= 0) return;

  const targetDate = dateOverride ?? new Date();
  const { dateKey, yearMonth, year } = formatDateKey(targetDate);
  const logId = `${dateKey}__${bookId}`;
  const eventTs = targetDate.getTime();

  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['readingLogs', 'books'], 'readwrite');
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve();

    const logStore = tx.objectStore('readingLogs');
    const logReq = logStore.get(logId);
    logReq.onsuccess = () => {
      const existing = logReq.result as ReadingDailyLog | undefined;
      const updatedLog: ReadingDailyLog = existing
        ? {
            ...existing,
            seconds: (existing.seconds || 0) + delta,
            updatedAt: Date.now(),
          }
        : {
            id: logId,
            dateKey,
            yearMonth,
            year,
            bookId,
            seconds: delta,
            updatedAt: Date.now(),
          };
      logStore.put(updatedLog);
    };

    const bookStore = tx.objectStore('books');
    const bookReq = bookStore.get(bookId);
    bookReq.onsuccess = () => {
      const book = bookReq.result as BookRecord | undefined;
      if (!book) return;
      book.readingSeconds = (book.readingSeconds || 0) + delta;
      book.lastReadAt = Math.max(book.lastReadAt || 0, eventTs);
      bookStore.put(book);
    };
  });
}

export async function getAllReadingLogs(): Promise<ReadingDailyLog[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('readingLogs', 'readonly');
    const store = tx.objectStore('readingLogs');
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// User Profile (v2.0)
export async function getUserProfile(): Promise<UserProfile> {
  const db = await openDb();
  const existing = await new Promise<UserProfile | undefined>((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const store = tx.objectStore('settings');
    const req = store.get('profile');
    req.onsuccess = () => {
      const val = req.result?.value as Partial<UserProfile> | undefined;
      if (val && typeof val.nickname === 'string') {
        resolve({
          nickname: val.nickname || '书友',
          avatarText: val.avatarText || '阅',
          joinedAt: typeof val.joinedAt === 'number' ? val.joinedAt : Date.now(),
        });
      } else {
        resolve(undefined);
      }
    };
    req.onerror = () => reject(req.error);
  });

  if (existing) return existing;

  const defaultProfile: UserProfile = {
    nickname: '书友',
    avatarText: '阅',
    joinedAt: Date.now(),
  };
  await saveUserProfile(defaultProfile);
  return defaultProfile;
}

export async function saveUserProfile(profile: UserProfile): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    const store = tx.objectStore('settings');
    const req = store.put({ key: 'profile', value: profile });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// V1 -> V2 Metadata Backfill
export async function backfillBooksV2Metadata(): Promise<void> {
  const books = await getAllBooks({ includeRemoved: true });
  for (const book of books) {
    const detectedManga =
      isMangaBook(book) ||
      isLikelyMangaVolume({
        title: book.title,
        fileName: book.fileName,
        format: book.format,
        fileSize: book.fileSize,
      });
    const needsCategory = !book.category || book.category === '其他';
    const needsWordCount = typeof book.wordCount !== 'number';
    const needsReadingSeconds = typeof book.readingSeconds !== 'number';
    const needsIsFinished = typeof book.isFinished !== 'boolean';
    const needsSamplePublisher =
      !book.publisher && (book.id === 'book_sample_guide' || book.id === 'book_sample_manga');
    const needsMangaRepair =
      detectedManga &&
      ((book.wordCount ?? 0) > 0 || !book.isMangaMode || book.category !== '漫画绘本');

    if (
      !needsCategory &&
      !needsWordCount &&
      !needsReadingSeconds &&
      !needsIsFinished &&
      !needsSamplePublisher &&
      !needsMangaRepair
    ) {
      continue;
    }

    const nextCategory = detectedManga
      ? '漫画绘本'
      : needsCategory
        ? classifyBook({
            title: book.title,
            author: book.author,
            publisher: book.publisher,
            format: book.format,
            isMangaMode: book.isMangaMode,
            fileName: book.fileName,
            fileSize: book.fileSize,
          })
        : book.category;

    const nextShelfIds = detectedManga
      ? Array.from(new Set([...(book.shelfIds || []).filter((s) => s !== 'reading'), 'manga']))
      : book.shelfIds;

    const updated: BookRecord = {
      ...book,
      isMangaMode: detectedManga ? true : book.isMangaMode,
      shelfIds: nextShelfIds,
      publisher: needsSamplePublisher
        ? book.id === 'book_sample_guide'
          ? '阅见数字出版'
          : '阅见美术组'
        : book.publisher,
      category: nextCategory,
      wordCount: detectedManga
        ? 0
        : needsWordCount
          ? estimateWordCount({
              format: book.format,
              fileSize: book.fileSize,
              isMangaMode: book.isMangaMode,
              category: nextCategory,
            })
          : book.wordCount,
      readingSeconds: needsReadingSeconds ? 0 : book.readingSeconds,
      isFinished: needsIsFinished ? false : book.isFinished,
    };

    await saveBook(updated);
  }

  // If upgrading from v1.x with only starter books and zero reading logs yet, seed initial demo logs once
  if (typeof localStorage !== 'undefined' && localStorage.getItem('yj_v2_sample_logs') !== '1') {
    localStorage.setItem('yj_v2_sample_logs', '1');
    const existingLogs = await getAllReadingLogs();
    if (existingLogs.length === 0) {
      const hasGuide = books.some((b) => b.id === 'book_sample_guide' && (b.readingSeconds ?? 0) === 0);
      const hasManga = books.some((b) => b.id === 'book_sample_manga' && (b.readingSeconds ?? 0) === 0);
      const daysAgo = (d: number): Date => {
        const dt = new Date();
        dt.setDate(dt.getDate() - d);
        return dt;
      };
      if (hasGuide) {
        await addReadingSeconds('book_sample_guide', 540, daysAgo(3));
        await addReadingSeconds('book_sample_guide', 720, daysAgo(1));
        await addReadingSeconds('book_sample_guide', 600, daysAgo(0));
      }
      if (hasManga) {
        await addReadingSeconds('book_sample_manga', 500, daysAgo(2));
        await addReadingSeconds('book_sample_manga', 420, daysAgo(0));
      }
    }
  }
}

// Export / Backup
export async function exportNotesAsMarkdown(bookId?: string): Promise<string> {
  const books = await getAllBooks({ includeRemoved: true });
  const annotations = await getAllAnnotations();

  const filteredBooks = bookId ? books.filter(b => b.id === bookId) : books;
  let md = `# 阅见 (YueJian) 读书笔记与划线导出\n\n导出时间：${new Date().toLocaleString()}\n\n---\n\n`;

  for (const b of filteredBooks) {
    const bAnns = annotations.filter(a => a.bookId === b.id);
    const removedTag = b.isRemoved ? '（本地文件已移除）' : '';
    if (bAnns.length === 0 && bookId) {
      md += `## 《${b.title}》${removedTag}\n\n作者：${b.author}\n\n*暂无划线与想法*\n\n---\n\n`;
      continue;
    }
    if (bAnns.length === 0) continue;

    md += `## 《${b.title}》${removedTag}\n\n- **作者**：${b.author}\n- **格式**：${b.format.toUpperCase()}\n- **划线总数**：${bAnns.length}\n\n`;

    // Group by chapter
    const chapters = new Map<string, AnnotationItem[]>();
    for (const ann of bAnns) {
      const ch = ann.chapterTitle || `章节 ${ann.sectionIndex + 1}`;
      if (!chapters.has(ch)) chapters.set(ch, []);
      chapters.get(ch)!.push(ann);
    }

    for (const [chTitle, anns] of chapters.entries()) {
      md += `### 📖 ${chTitle}\n\n`;
      for (const ann of anns) {
        md += `> ${ann.selectedText}\n>\n> *颜色: ${ann.color} | 时间: ${new Date(ann.createdAt).toLocaleString()}*\n\n`;
        if (ann.thoughts && ann.thoughts.length > 0) {
          md += `**本章说 (${ann.thoughts.length})**：\n`;
          ann.thoughts.forEach((th, idx) => {
            md += `${idx + 1}. ${th.content} *(${new Date(th.createdAt).toLocaleString()})*\n`;
          });
          md += `\n`;
        }
      }
    }
    md += `---\n\n`;
  }
  return md;
}

export async function exportBackupJson(): Promise<string> {
  const books = await getAllBooks({ includeRemoved: true });
  const shelves = await getAllShelves();
  const annotations = await getAllAnnotations();
  const readingLogs = await getAllReadingLogs();
  const settings = await getReaderSettings();
  const profile = await getUserProfile();

  const backup = {
    version: 2,
    exportedAt: Date.now(),
    books,
    shelves,
    annotations,
    readingLogs,
    settings,
    profile,
  };
  return JSON.stringify(backup, null, 2);
}

export async function importBackupJson(
  jsonStr: string
): Promise<{ books: number; annotations: number; logs: number }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('备份数据结构无效');
  }

  const data = parsed as {
    books?: unknown;
    shelves?: unknown;
    annotations?: unknown;
    readingLogs?: unknown;
    settings?: unknown;
    profile?: unknown;
  };

  const rawBooks = Array.isArray(data.books) ? data.books : [];
  const rawShelves = Array.isArray(data.shelves) ? data.shelves : [];
  const rawAnnotations = Array.isArray(data.annotations) ? data.annotations : [];
  const rawLogs = Array.isArray(data.readingLogs) ? data.readingLogs : [];

  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ['books', 'shelves', 'annotations', 'readingLogs', 'settings'],
      'readwrite'
    );

    let booksCount = 0;
    let annotationsCount = 0;
    let logsCount = 0;

    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () =>
      resolve({
        books: booksCount,
        annotations: annotationsCount,
        logs: logsCount,
      });

    const bookStore = tx.objectStore('books');
    for (const item of rawBooks) {
      if (!item || typeof item !== 'object') continue;
      const b = item as Partial<BookRecord>;
      if (typeof b.id !== 'string' || !b.id || typeof b.title !== 'string') continue;

      const normalizedShelfIds = Array.isArray(b.shelfIds) ? b.shelfIds : ['reading'];
      const format = b.format || 'epub';
      const fileSize = typeof b.fileSize === 'number' ? b.fileSize : 0;
      const resolvedCategory =
        b.category ||
        classifyBook({
          title: b.title,
          author: typeof b.author === 'string' ? b.author : undefined,
          publisher: b.publisher,
          format,
          isMangaMode: b.isMangaMode,
          fileName: b.fileName,
          fileSize,
        });
      const resolvedManga =
        isMangaBook({
          format,
          isMangaMode: b.isMangaMode,
          category: resolvedCategory,
          shelfIds: normalizedShelfIds,
        }) ||
        isLikelyMangaVolume({
          title: b.title,
          fileName: b.fileName,
          format,
          fileSize,
        });
      const normalizedBook: BookRecord = {
        ...b,
        id: b.id,
        title: b.title,
        author: typeof b.author === 'string' ? b.author : '未知作者',
        format,
        fileSize,
        fileName: typeof b.fileName === 'string' ? b.fileName : `${b.title}.epub`,
        shelfIds: normalizedShelfIds,
        addedAt: typeof b.addedAt === 'number' ? b.addedAt : Date.now(),
        lastReadAt: typeof b.lastReadAt === 'number' ? b.lastReadAt : Date.now(),
        progress: typeof b.progress === 'number' ? b.progress : 0,
        notesCount: typeof b.notesCount === 'number' ? b.notesCount : 0,
        isMangaMode: resolvedManga ? true : b.isMangaMode,
        category: resolvedManga ? '漫画绘本' : resolvedCategory,
        wordCount: resolvedManga
          ? 0
          : typeof b.wordCount === 'number'
            ? b.wordCount
            : estimateWordCount({
                format,
                fileSize,
                isMangaMode: b.isMangaMode,
                category: resolvedCategory,
              }),
        readingSeconds: typeof b.readingSeconds === 'number' ? b.readingSeconds : 0,
        isFinished: typeof b.isFinished === 'boolean' ? b.isFinished : false,
      };
      bookStore.put(normalizedBook);
      booksCount++;
    }

    const shelfStore = tx.objectStore('shelves');
    for (const item of rawShelves) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Partial<ShelfGroup>;
      if (typeof s.id !== 'string' || !s.id || typeof s.name !== 'string') continue;
      shelfStore.put({
        id: s.id,
        name: s.name,
        createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now(),
        sortOrder: typeof s.sortOrder === 'number' ? s.sortOrder : 0,
      } satisfies ShelfGroup);
    }

    const annStore = tx.objectStore('annotations');
    for (const item of rawAnnotations) {
      if (!item || typeof item !== 'object') continue;
      const a = item as Partial<AnnotationItem>;
      if (typeof a.id !== 'string' || !a.id || typeof a.bookId !== 'string' || !a.bookId) continue;
      annStore.put({
        ...a,
        id: a.id,
        bookId: a.bookId,
        cfi: typeof a.cfi === 'string' ? a.cfi : '',
        sectionIndex: typeof a.sectionIndex === 'number' ? a.sectionIndex : 0,
        selectedText: typeof a.selectedText === 'string' ? a.selectedText : '',
        color: a.color || 'yellow',
        style: a.style || 'highlight',
        thoughts: Array.isArray(a.thoughts) ? a.thoughts : [],
        createdAt: typeof a.createdAt === 'number' ? a.createdAt : Date.now(),
        updatedAt: typeof a.updatedAt === 'number' ? a.updatedAt : Date.now(),
      } satisfies AnnotationItem);
      annotationsCount++;
    }

    const logStore = tx.objectStore('readingLogs');
    for (const item of rawLogs) {
      if (!item || typeof item !== 'object') continue;
      const l = item as Partial<ReadingDailyLog>;
      if (typeof l.id !== 'string' || !l.id || typeof l.dateKey !== 'string' || typeof l.bookId !== 'string') {
        continue;
      }
      const yearMonth = typeof l.yearMonth === 'string' ? l.yearMonth : l.dateKey.slice(0, 7);
      const year = typeof l.year === 'string' ? l.year : l.dateKey.slice(0, 4);
      logStore.put({
        id: l.id,
        dateKey: l.dateKey,
        yearMonth,
        year,
        bookId: l.bookId,
        seconds: typeof l.seconds === 'number' && l.seconds > 0 ? l.seconds : 0,
        updatedAt: typeof l.updatedAt === 'number' ? l.updatedAt : Date.now(),
      } satisfies ReadingDailyLog);
      logsCount++;
    }

    const settingsStore = tx.objectStore('settings');
    if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
      settingsStore.put({
        key: 'reader',
        value: { ...DEFAULT_READER_SETTINGS, ...(data.settings as Partial<ReaderSettings>) },
      });
    }

    if (data.profile && typeof data.profile === 'object' && !Array.isArray(data.profile)) {
      const p = data.profile as Partial<UserProfile>;
      settingsStore.put({
        key: 'profile',
        value: {
          nickname: typeof p.nickname === 'string' && p.nickname.trim() ? p.nickname : '书友',
          avatarText: typeof p.avatarText === 'string' && p.avatarText.trim() ? p.avatarText : '阅',
          joinedAt: typeof p.joinedAt === 'number' ? p.joinedAt : Date.now(),
        } satisfies UserProfile,
      });
    }
  });
}
