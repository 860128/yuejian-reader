import {
  AchievementEventFlags,
  AchievementState,
  BookRecord,
  ShelfGroup,
  AnnotationItem,
  ReaderSettings,
  ReadingDailyLog,
  UserProfile,
} from '../types/models';
import {
  classifyBook,
  cleanBookFileName,
  estimateWordCount,
  isLikelyMangaVolume,
  isMangaBook,
  sanitizeAuthor,
} from './bookClassifier';

const DB_NAME = 'yuejian_db_v1';
const DB_VERSION = 2;
const DELETED_ANNS_KEY = 'yj_deleted_ann_ids';
const DELETED_BOOKS_KEY = 'yj_deleted_book_ids';

const dbMutateListeners = new Set<() => void>();
let suppressMutateNotify = false;

export function onDbMutated(cb: () => void): () => void {
  dbMutateListeners.add(cb);
  return () => {
    dbMutateListeners.delete(cb);
  };
}

function notifyDbMutated(): void {
  if (suppressMutateNotify) return;
  for (const cb of dbMutateListeners) {
    try {
      cb();
    } catch (e) {
      console.warn('onDbMutated listener error:', e);
    }
  }
}

export function getDeletedAnnotationIds(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DELETED_ANNS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeDeletedAnnotationIds(ids: string[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DELETED_ANNS_KEY, JSON.stringify(ids.slice(-500)));
  } catch {
    // ignore storage quota errors
  }
}

export function recordDeletedAnnotationId(id: string): void {
  if (!id) return;
  const current = getDeletedAnnotationIds();
  if (!current.includes(id)) {
    writeDeletedAnnotationIds([...current, id]);
  }
}

export function mergeDeletedAnnotationIds(remoteIds: string[]): Set<string> {
  const merged = new Set<string>(getDeletedAnnotationIds());
  for (const id of remoteIds) {
    if (typeof id === 'string' && id) merged.add(id);
  }
  const arr = Array.from(merged);
  writeDeletedAnnotationIds(arr);
  return new Set(arr.slice(-500));
}

export function getDeletedBookIds(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DELETED_BOOKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeDeletedBookIds(ids: string[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DELETED_BOOKS_KEY, JSON.stringify(ids.slice(-500)));
  } catch {
    // ignore storage quota errors
  }
}

export function recordDeletedBookId(id: string): void {
  if (!id) return;
  const current = getDeletedBookIds();
  if (!current.includes(id)) {
    writeDeletedBookIds([...current, id]);
  }
}

export function mergeDeletedBookIds(remoteIds: string[]): Set<string> {
  const merged = new Set<string>(getDeletedBookIds());
  for (const id of remoteIds) {
    if (typeof id === 'string' && id) merged.add(id);
  }
  const arr = Array.from(merged);
  writeDeletedBookIds(arr);
  return new Set(arr.slice(-500));
}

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
    req.onsuccess = () => {
      notifyDbMutated();
      resolve();
    };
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
    tx.oncomplete = () => {
      notifyDbMutated();
      resolve();
    };

    const booksStore = tx.objectStore('books');
    if (!keepFile) {
      tx.objectStore('bookBlobs').delete(id);
    }
    const annStore = tx.objectStore('annotations');
    const index = annStore.index('bookId');
    const annReq = index.getAllKeys(id);

    if (!keepNotes && !keepFile) {
      recordDeletedBookId(id);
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
        recordDeletedBookId(id);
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
    tx.oncomplete = () => {
      notifyDbMutated();
      resolve();
    };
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
    req.onsuccess = () => {
      notifyDbMutated();
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteShelf(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('shelves', 'readwrite');
    const store = tx.objectStore('shelves');
    const req = store.delete(id);
    req.onsuccess = () => {
      notifyDbMutated();
      resolve();
    };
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
      notifyDbMutated();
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
      recordDeletedAnnotationId(id);
      if (target) {
        try {
          await recalcBookNotesCount(target.bookId);
        } catch (e) {
          console.warn('Failed to recalc notes count:', e);
        }
      }
      notifyDbMutated();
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
  defaultHighlightColor: 'yellow',
  defaultHighlightStyle: 'highlight',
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
    tx.oncomplete = () => {
      notifyDbMutated();
      resolve();
    };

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
          equippedTitle: typeof val.equippedTitle === 'string' && val.equippedTitle.trim() ? val.equippedTitle.trim() : undefined,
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
    req.onsuccess = () => {
      notifyDbMutated();
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

// Achievements State (v2.2.0)
export const DEFAULT_ACHIEVEMENT_FLAGS: AchievementEventFlags = {
  spreadUsedCount: 0,
  zoomUsedCount: 0,
  searchUsedCount: 0,
  darkModeReadCount: 0,
  lanOrWifiUsedCount: 0,
  softRemovedCount: 0,
  midnightReadDays: 0,
  earlyBirdReadDays: 0,
  weekendReadDays: 0,
  dailyUniqueBooksMax: 0,
  dailyOpenedBookIds: [],
};

export function normalizeAchievementState(raw: unknown): AchievementState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      initialized: false,
      unlockedAt: {},
      flags: { ...DEFAULT_ACHIEVEMENT_FLAGS, dailyOpenedBookIds: [] },
    };
  }
  const obj = raw as Partial<AchievementState>;
  const rawUnlocked =
    obj.unlockedAt && typeof obj.unlockedAt === 'object' && !Array.isArray(obj.unlockedAt)
      ? (obj.unlockedAt as Record<string, unknown>)
      : {};
  const unlockedAt: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawUnlocked)) {
    if (typeof k === 'string' && typeof v === 'number' && Number.isFinite(v) && v > 0) {
      unlockedAt[k] = v;
    }
  }
  const f = (obj.flags && typeof obj.flags === 'object' && !Array.isArray(obj.flags)
    ? obj.flags
    : {}) as Partial<AchievementEventFlags>;
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

  return {
    initialized: Boolean(obj.initialized),
    unlockedAt,
    flags: {
      spreadUsedCount: num(f.spreadUsedCount),
      zoomUsedCount: num(f.zoomUsedCount),
      searchUsedCount: num(f.searchUsedCount),
      darkModeReadCount: num(f.darkModeReadCount),
      lanOrWifiUsedCount: num(f.lanOrWifiUsedCount),
      softRemovedCount: num(f.softRemovedCount),
      midnightReadDays: num(f.midnightReadDays),
      earlyBirdReadDays: num(f.earlyBirdReadDays),
      lastMidnightDateKey: typeof f.lastMidnightDateKey === 'string' ? f.lastMidnightDateKey : undefined,
      lastEarlyBirdDateKey: typeof f.lastEarlyBirdDateKey === 'string' ? f.lastEarlyBirdDateKey : undefined,
      weekendReadDays: num(f.weekendReadDays),
      lastWeekendDateKey: typeof f.lastWeekendDateKey === 'string' ? f.lastWeekendDateKey : undefined,
      dailyUniqueBooksMax: num(f.dailyUniqueBooksMax),
      dailyOpenedDateKey: typeof f.dailyOpenedDateKey === 'string' ? f.dailyOpenedDateKey : undefined,
      dailyOpenedBookIds: Array.isArray(f.dailyOpenedBookIds)
        ? f.dailyOpenedBookIds.filter((id): id is string => typeof id === 'string')
        : [],
    },
  };
}

export async function getAchievementState(): Promise<AchievementState> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const store = tx.objectStore('settings');
    const req = store.get('achievements');
    req.onsuccess = () => resolve(normalizeAchievementState(req.result?.value));
    req.onerror = () => reject(req.error);
  });
}

export async function saveAchievementState(state: AchievementState): Promise<void> {
  const normalized = normalizeAchievementState(state);
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    const store = tx.objectStore('settings');
    const req = store.put({ key: 'achievements', value: normalized });
    req.onsuccess = () => {
      notifyDbMutated();
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

export function mergeLogsAfterDeduplication(
  allLogs: ReadingDailyLog[],
  dupToKeep: Map<string, string>
): ReadingDailyLog[] {
  const affectedKeepIds = new Set(dupToKeep.values());
  const byCanonicalId = new Map<string, ReadingDailyLog>();
  for (const log of allLogs) {
    const targetBookId = dupToKeep.get(log.bookId) ?? log.bookId;
    if (!dupToKeep.has(log.bookId) && !affectedKeepIds.has(log.bookId)) continue;
    const canonicalId = `${log.dateKey}__${targetBookId}`;
    const prev = byCanonicalId.get(canonicalId);
    if (prev) {
      byCanonicalId.set(canonicalId, {
        ...prev,
        seconds: (prev.seconds || 0) + (log.seconds || 0),
        updatedAt: Math.max(prev.updatedAt || 0, log.updatedAt || 0),
      });
    } else {
      byCanonicalId.set(canonicalId, {
        ...log,
        id: canonicalId,
        bookId: targetBookId,
      });
    }
  }
  return Array.from(byCanonicalId.values());
}

async function deduplicateActiveBooks(
  books: BookRecord[]
): Promise<{ books: BookRecord[]; orphanNativePaths: string[] }> {
  const active = books.filter((b) => !b.isRemoved);
  const groups = new Map<string, BookRecord[]>();
  for (const b of active) {
    if (!b.fileSize || b.fileSize <= 0) continue;
    const normTitle = cleanBookFileName(b.title || b.fileName || '').title.toLowerCase();
    if (!normTitle) continue;
    const key = `${b.format}::${b.fileSize}::${normTitle}`;
    const list = groups.get(key);
    if (list) list.push(b);
    else groups.set(key, [b]);
  }

  const dupPairs: Array<{ dupId: string; keepId: string }> = [];
  const candidateOrphanPaths = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Prefer entry with contentHash, higher readingSeconds/progress, or earlier addedAt
    group.sort((a, b) => {
      const scoreA = (a.contentHash ? 1000 : 0) + (a.notesCount || 0) * 10 + (a.progress || 0);
      const scoreB = (b.contentHash ? 1000 : 0) + (b.notesCount || 0) * 10 + (b.progress || 0);
      if (Math.abs(scoreB - scoreA) > 0.01) return scoreB - scoreA;
      return (a.addedAt || 0) - (b.addedAt || 0);
    });
    let survivor = group[0];
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      survivor = mergeBookPair(survivor, dup);
      dupPairs.push({ dupId: dup.id, keepId: survivor.id });
      if (dup.nativePath && dup.nativePath !== survivor.nativePath) {
        candidateOrphanPaths.add(dup.nativePath);
      }
    }
    await saveBook(survivor);
  }

  if (dupPairs.length > 0) {
    const db = await openDb();
    const [allAnns, allLogs] = await Promise.all([getAllAnnotations(), getAllReadingLogs()]);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['books', 'annotations', 'readingLogs'], 'readwrite');
      tx.onerror = () => reject(tx.error);
      tx.oncomplete = () => resolve();

      const dupToKeep = new Map(dupPairs.map((p) => [p.dupId, p.keepId]));
      const annStore = tx.objectStore('annotations');
      for (const ann of allAnns) {
        const keepId = dupToKeep.get(ann.bookId);
        if (keepId) {
          annStore.put({ ...ann, bookId: keepId });
        }
      }
      const logStore = tx.objectStore('readingLogs');
      const mergedLogs = mergeLogsAfterDeduplication(allLogs, dupToKeep);
      for (const log of allLogs) {
        if (dupToKeep.has(log.bookId)) {
          logStore.delete(log.id);
        }
      }
      for (const mergedLog of mergedLogs) {
        logStore.put(mergedLog);
      }
      const bookStore = tx.objectStore('books');
      for (const { dupId } of dupPairs) {
        bookStore.delete(dupId);
      }
    });
    const refreshed = await getAllBooks({ includeRemoved: true });
    const stillUsedPaths = new Set(
      refreshed.map((b) => b.nativePath).filter((p): p is string => Boolean(p))
    );
    const orphanNativePaths = [...candidateOrphanPaths].filter((p) => !stillUsedPaths.has(p));
    return { books: refreshed, orphanNativePaths };
  }
  return { books, orphanNativePaths: [] };
}

// V1 -> V2 Metadata Backfill
export async function backfillBooksV2Metadata(): Promise<{ orphanNativePaths: string[] }> {
  const { books, orphanNativePaths } = await deduplicateActiveBooks(
    await getAllBooks({ includeRemoved: true })
  );
  for (const book of books) {
    const detectedManga =
      isMangaBook(book) ||
      isLikelyMangaVolume({
        title: book.title,
        fileName: book.fileName,
        format: book.format,
        fileSize: book.fileSize,
      });

    const parsedFile = cleanBookFileName(book.fileName || book.title || '');
    const cleanedAuthor = sanitizeAuthor(book.author, parsedFile.authorFromFile);
    const needsAuthorClean = cleanedAuthor !== book.author;

    const recomputedCategory = classifyBook({
      title: book.title,
      author: cleanedAuthor,
      publisher: book.publisher,
      format: book.format,
      isMangaMode: book.isMangaMode,
      fileName: book.fileName,
      fileSize: book.fileSize,
    });

    const needsCategory =
      !book.category ||
      book.category === '其他' ||
      (book.category === '历史传记' && recomputedCategory === '文学小说');
    const needsWordCount = typeof book.wordCount !== 'number';
    const needsReadingSeconds = typeof book.readingSeconds !== 'number';
    const needsIsFinished = typeof book.isFinished !== 'boolean';
    const needsSamplePublisher =
      !book.publisher && (book.id === 'book_sample_guide' || book.id === 'book_sample_manga');
    const needsMangaRepair =
      detectedManga &&
      ((book.wordCount ?? 0) > 0 || !book.isMangaMode || book.category !== '漫画绘本');
    const prog = book.progress ?? 0;
    const nextIsFinished = needsIsFinished
      ? prog >= 0.985
      : book.isFinished || prog >= 0.985;
    const nextFinishedAt = nextIsFinished
      ? book.finishedAt ?? book.lastReadAt ?? Date.now()
      : undefined;
    const needsFinishNormalize =
      nextIsFinished !== book.isFinished || nextFinishedAt !== book.finishedAt;

    if (
      !needsCategory &&
      !needsWordCount &&
      !needsReadingSeconds &&
      !needsIsFinished &&
      !needsSamplePublisher &&
      !needsMangaRepair &&
      !needsAuthorClean &&
      !needsFinishNormalize
    ) {
      continue;
    }

    const nextCategory = detectedManga
      ? '漫画绘本'
      : needsCategory
        ? recomputedCategory
        : book.category;

    const nextShelfIds = detectedManga
      ? Array.from(new Set([...(book.shelfIds || []).filter((s) => s !== 'reading'), 'manga']))
      : book.shelfIds;

    const updated: BookRecord = {
      ...book,
      author: cleanedAuthor,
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
      isFinished: nextIsFinished,
      finishedAt: nextFinishedAt,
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

  await reconcileReadingSecondsAndLogs(await getAllBooks({ includeRemoved: true }));
  return { orphanNativePaths };
}

export function computeDurationReconciliation(
  books: BookRecord[],
  logs: ReadingDailyLog[]
): { booksToSave: BookRecord[]; logsToPut: ReadingDailyLog[] } {
  const logSumByBook = new Map<string, number>();
  const logsById = new Map<string, ReadingDailyLog>();
  for (const log of logs) {
    logsById.set(log.id, log);
    logSumByBook.set(log.bookId, (logSumByBook.get(log.bookId) ?? 0) + (log.seconds || 0));
  }

  const booksToSave: BookRecord[] = [];
  const logsToPut: ReadingDailyLog[] = [];
  for (const book of books) {
    const logSum = Math.round(logSumByBook.get(book.id) ?? 0);
    const bookSec = Math.round(book.readingSeconds || 0);
    if (logSum > bookSec) {
      booksToSave.push({ ...book, readingSeconds: logSum });
    } else if (bookSec > logSum) {
      const delta = bookSec - logSum;
      const anchorTs = book.lastReadAt || book.addedAt || Date.now();
      const { dateKey, yearMonth, year } = formatDateKey(new Date(anchorTs));
      const logId = `${dateKey}__${book.id}`;
      const existing = logsById.get(logId);
      const nextLog: ReadingDailyLog = existing
        ? {
            ...existing,
            seconds: (existing.seconds || 0) + delta,
            updatedAt: Math.max(existing.updatedAt || 0, anchorTs),
          }
        : {
            id: logId,
            dateKey,
            yearMonth,
            year,
            bookId: book.id,
            seconds: delta,
            updatedAt: anchorTs,
          };
      logsById.set(logId, nextLog);
      logsToPut.push(nextLog);
    }
  }
  return { booksToSave, logsToPut };
}

async function reconcileReadingSecondsAndLogs(books: BookRecord[]): Promise<void> {
  const logs = await getAllReadingLogs();
  const { booksToSave, logsToPut } = computeDurationReconciliation(books, logs);
  if (booksToSave.length === 0 && logsToPut.length === 0) return;

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['books', 'readingLogs'], 'readwrite');
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve();
    const bookStore = tx.objectStore('books');
    for (const b of booksToSave) {
      bookStore.put(b);
    }
    const logStore = tx.objectStore('readingLogs');
    for (const l of logsToPut) {
      logStore.put(l);
    }
  });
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
  const achievements = await getAchievementState();

  const backup = {
    version: 2,
    exportedAt: Date.now(),
    books,
    shelves,
    annotations,
    readingLogs,
    settings,
    profile,
    achievements,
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
    achievements?: unknown;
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
          equippedTitle:
            typeof p.equippedTitle === 'string' && p.equippedTitle.trim()
              ? p.equippedTitle.trim()
              : undefined,
        } satisfies UserProfile,
      });
    }

    if (data.achievements && typeof data.achievements === 'object' && !Array.isArray(data.achievements)) {
      settingsStore.put({
        key: 'achievements',
        value: normalizeAchievementState(data.achievements),
      });
    }
  });
}

function bookFreshness(book: Partial<BookRecord>): number {
  return Math.max(
    book.lastReadAt || 0,
    book.removedAt || 0,
    book.finishedAt || 0,
    book.addedAt || 0
  );
}

export function mergeBookPair(
  local: BookRecord,
  remote: BookRecord,
  opts?: { preferRemoteNativePath?: boolean }
): BookRecord {
  const remoteFresher = bookFreshness(remote) > bookFreshness(local);
  const primary = remoteFresher ? remote : local;
  const secondary = remoteFresher ? local : remote;

  // Prefer full parsed metadata over provisional placeholder while keeping fresher reading progress
  const localProv = Boolean(local.provisional);
  const remoteProv = Boolean(remote.provisional);
  const metaWinner =
    localProv && !remoteProv ? remote : !localProv && remoteProv ? local : primary;
  const bothProvisional = localProv && remoteProv;

  const isRemoved = Boolean(primary.isRemoved);
  const fileKept = isRemoved ? (primary.fileKept ?? secondary.fileKept) : undefined;
  const resolvedNativePath =
    isRemoved && !fileKept
      ? undefined
      : opts?.preferRemoteNativePath
        ? remote.nativePath || local.nativePath
        : local.nativePath || remote.nativePath;

  const mergedShelfIds =
    metaWinner.shelfIds && metaWinner.shelfIds.length > 0
      ? metaWinner.shelfIds
      : primary.shelfIds;
  const mergedManga = Boolean(metaWinner.isMangaMode ?? primary.isMangaMode);

  return {
    ...secondary,
    ...primary,
    id: local.id,
    title: metaWinner.title || primary.title,
    author: metaWinner.author || primary.author,
    publisher: metaWinner.publisher || secondary.publisher,
    category: metaWinner.category || primary.category,
    shelfIds: mergedShelfIds,
    isMangaMode: mergedManga || undefined,
    mangaRtl: metaWinner.mangaRtl ?? primary.mangaRtl,
    mangaBleed: metaWinner.mangaBleed ?? primary.mangaBleed,
    nativePath: resolvedNativePath,
    coverDataUrl: local.coverDataUrl || remote.coverDataUrl,
    wordCount:
      isMangaBook({
        format: metaWinner.format || primary.format || 'epub',
        isMangaMode: mergedManga,
        category: metaWinner.category || primary.category,
        shelfIds: mergedShelfIds,
      })
        ? 0
        : Math.max(local.wordCount || 0, remote.wordCount || 0),
    readingSeconds: Math.max(local.readingSeconds || 0, remote.readingSeconds || 0),
    addedAt: Math.min(local.addedAt || Date.now(), remote.addedAt || Date.now()),
    lastReadAt: Math.max(local.lastReadAt || 0, remote.lastReadAt || 0),
    isRemoved,
    removedAt: isRemoved ? primary.removedAt ?? secondary.removedAt : undefined,
    fileKept,
    provisional: bothProvisional ? true : undefined,
    contentHash: local.contentHash || remote.contentHash,
  };
}

export function mergeAnnotationPair(local: AnnotationItem, remote: AnnotationItem): AnnotationItem {
  const remoteFresher = (remote.updatedAt || remote.createdAt || 0) > (local.updatedAt || local.createdAt || 0);
  const primary = remoteFresher ? remote : local;
  const secondary = remoteFresher ? local : remote;

  const thoughtMap = new Map<string, AnnotationItem['thoughts'][number]>();
  for (const th of [...(local.thoughts || []), ...(remote.thoughts || [])]) {
    if (!th || typeof th.id !== 'string' || !th.id) continue;
    const prev = thoughtMap.get(th.id);
    if (!prev || (th.updatedAt || th.createdAt || 0) >= (prev.updatedAt || prev.createdAt || 0)) {
      thoughtMap.set(th.id, th);
    }
  }
  const mergedThoughts = Array.from(thoughtMap.values()).sort(
    (a, b) => (a.createdAt || 0) - (b.createdAt || 0)
  );

  return {
    ...secondary,
    ...primary,
    id: local.id,
    bookId: local.bookId,
    thoughts: mergedThoughts,
    createdAt: Math.min(local.createdAt || Date.now(), remote.createdAt || Date.now()),
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0),
  };
}

export async function exportLanSyncStateJson(): Promise<string> {
  const [books, shelves, annotations, readingLogs, profile, achievements] = await Promise.all([
    getAllBooks({ includeRemoved: true }),
    getAllShelves(),
    getAllAnnotations(),
    getAllReadingLogs(),
    getUserProfile(),
    getAchievementState(),
  ]);

  // Strip embedded base64 covers from sync state so polling stays tiny & fast;
  // covers are served independently via cached GET /api/sync/covers (ETag).
  const slimBooks = books.map(({ coverDataUrl: _omit, ...rest }) => rest);

  return JSON.stringify({
    version: 2,
    exportedAt: Date.now(),
    books: slimBooks,
    deletedBookIds: getDeletedBookIds(),
    shelves,
    annotations,
    deletedAnnotationIds: getDeletedAnnotationIds(),
    readingLogs,
    profile,
    achievements,
  });
}

export async function exportLanSyncCoversJson(): Promise<{ json: string; signature: string }> {
  const books = await getAllBooks({ includeRemoved: true });
  const coverMap: Record<string, string> = {};
  const sigParts: string[] = [];

  for (const b of books) {
    if (b.isRemoved || !b.coverDataUrl) continue;
    coverMap[b.id] = b.coverDataUrl;
    sigParts.push(`${b.id}:${b.coverDataUrl.length}`);
  }
  sigParts.sort();
  return {
    json: JSON.stringify(coverMap),
    signature: sigParts.join('|'),
  };
}

export async function applyLanSyncCoversJson(jsonStr: string): Promise<number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    return 0;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
  const coverMap = parsed as Record<string, unknown>;

  const localBooks = await getAllBooks({ includeRemoved: true });
  const toUpdate: BookRecord[] = [];
  for (const b of localBooks) {
    if (b.isRemoved) continue;
    const raw = coverMap[b.id];
    if (typeof raw === 'string' && raw.length > 0 && raw !== b.coverDataUrl) {
      toUpdate.push({ ...b, coverDataUrl: raw });
    }
  }
  if (toUpdate.length === 0) return 0;

  suppressMutateNotify = true;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite');
      tx.onerror = () => reject(tx.error);
      tx.oncomplete = () => resolve();
      const store = tx.objectStore('books');
      for (const b of toUpdate) {
        store.put(b);
      }
    });
    return toUpdate.length;
  } finally {
    suppressMutateNotify = false;
  }
}

export async function mergeLanSyncStateJson(
  jsonStr: string,
  opts?: { preferRemoteNativePath?: boolean }
): Promise<{
  booksMerged: number;
  annotationsMerged: number;
  logsMerged: number;
  removedNativePaths: string[];
}> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    return { booksMerged: 0, annotationsMerged: 0, logsMerged: 0, removedNativePaths: [] };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { booksMerged: 0, annotationsMerged: 0, logsMerged: 0, removedNativePaths: [] };
  }

  const data = parsed as {
    empty?: boolean;
    books?: unknown;
    deletedBookIds?: unknown;
    shelves?: unknown;
    annotations?: unknown;
    deletedAnnotationIds?: unknown;
    readingLogs?: unknown;
    profile?: unknown;
    achievements?: unknown;
  };
  if (data.empty) {
    return { booksMerged: 0, annotationsMerged: 0, logsMerged: 0, removedNativePaths: [] };
  }

  const rawDeletedIds = Array.isArray(data.deletedAnnotationIds)
    ? data.deletedAnnotationIds.filter((id): id is string => typeof id === 'string')
    : [];
  const deletedSet = mergeDeletedAnnotationIds(rawDeletedIds);

  const rawDeletedBookIds = Array.isArray(data.deletedBookIds)
    ? data.deletedBookIds.filter((id): id is string => typeof id === 'string')
    : [];
  const deletedBookSet = mergeDeletedBookIds(rawDeletedBookIds);

  const rawBooks = Array.isArray(data.books) ? data.books : [];
  const rawShelves = Array.isArray(data.shelves) ? data.shelves : [];
  const rawAnns = Array.isArray(data.annotations) ? data.annotations : [];
  const rawLogs = Array.isArray(data.readingLogs) ? data.readingLogs : [];

  suppressMutateNotify = true;
  try {
    const [localBooks, localShelves, localAnns, localLogs, localProfile, localAchievements] = await Promise.all([
      getAllBooks({ includeRemoved: true }),
      getAllShelves(),
      getAllAnnotations(),
      getAllReadingLogs(),
      getUserProfile(),
      getAchievementState(),
    ]);

    const bookMap = new Map<string, BookRecord>();
    const hashToBookId = new Map<string, string>();
    const pathToBookId = new Map<string, string>();
    const remoteToLocalBookId = new Map<string, string>();
    const booksToDelete: string[] = [];
    const blobIdsToInvalidate = new Set<string>();
    const candidateRemovedPaths = new Set<string>();

    for (const lb of localBooks) {
      if (deletedBookSet.has(lb.id)) {
        booksToDelete.push(lb.id);
        if (lb.nativePath) candidateRemovedPaths.add(lb.nativePath);
        continue;
      }
      bookMap.set(lb.id, lb);
      if (lb.contentHash) hashToBookId.set(lb.contentHash, lb.id);
      if (lb.nativePath) pathToBookId.set(lb.nativePath, lb.id);
    }

    let booksMerged = 0;
    for (const item of rawBooks) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Partial<BookRecord>;
      if (typeof r.id !== 'string' || !r.id || typeof r.title !== 'string') continue;
      if (deletedBookSet.has(r.id)) continue;

      const format = r.format || 'epub';
      const fileSize = typeof r.fileSize === 'number' ? r.fileSize : 0;
      const shelfIds = Array.isArray(r.shelfIds) ? r.shelfIds : ['reading'];
      const resolvedCategory =
        r.category ||
        classifyBook({
          title: r.title,
          author: typeof r.author === 'string' ? r.author : undefined,
          publisher: r.publisher,
          format,
          isMangaMode: r.isMangaMode,
          fileName: r.fileName,
          fileSize,
        });
      const resolvedManga =
        isMangaBook({
          format,
          isMangaMode: r.isMangaMode,
          category: resolvedCategory,
          shelfIds,
        }) ||
        isLikelyMangaVolume({
          title: r.title,
          fileName: r.fileName,
          format,
          fileSize,
        });

      const normalizedRemote: BookRecord = {
        ...r,
        id: r.id,
        title: r.title,
        author: typeof r.author === 'string' ? r.author : '未知作者',
        format,
        fileSize,
        fileName: typeof r.fileName === 'string' ? r.fileName : `${r.title}.epub`,
        shelfIds,
        addedAt: typeof r.addedAt === 'number' ? r.addedAt : Date.now(),
        lastReadAt: typeof r.lastReadAt === 'number' ? r.lastReadAt : Date.now(),
        progress: typeof r.progress === 'number' ? r.progress : 0,
        notesCount: typeof r.notesCount === 'number' ? r.notesCount : 0,
        isMangaMode: resolvedManga ? true : r.isMangaMode,
        category: resolvedManga ? '漫画绘本' : resolvedCategory,
        wordCount: resolvedManga
          ? 0
          : typeof r.wordCount === 'number'
            ? r.wordCount
            : estimateWordCount({
                format,
                fileSize,
                isMangaMode: r.isMangaMode,
                category: resolvedCategory,
              }),
        readingSeconds: typeof r.readingSeconds === 'number' ? r.readingSeconds : 0,
        isFinished: typeof r.isFinished === 'boolean' ? r.isFinished : false,
      };

      const matchedLocalId =
        bookMap.has(normalizedRemote.id)
          ? normalizedRemote.id
          : normalizedRemote.contentHash && hashToBookId.has(normalizedRemote.contentHash)
            ? hashToBookId.get(normalizedRemote.contentHash)
            : normalizedRemote.nativePath
              ? pathToBookId.get(normalizedRemote.nativePath)
              : undefined;

      if (matchedLocalId) {
        if (deletedBookSet.has(matchedLocalId)) continue;
        remoteToLocalBookId.set(normalizedRemote.id, matchedLocalId);
        const existingLocal = bookMap.get(matchedLocalId)!;
        const mergedBook = mergeBookPair(existingLocal, normalizedRemote, opts);
        if (
          existingLocal.nativePath &&
          mergedBook.isRemoved &&
          !mergedBook.fileKept &&
          !mergedBook.nativePath
        ) {
          candidateRemovedPaths.add(existingLocal.nativePath);
        }
        if (
          (existingLocal.nativePath &&
            mergedBook.nativePath &&
            existingLocal.nativePath !== mergedBook.nativePath) ||
          (mergedBook.isRemoved && !mergedBook.fileKept)
        ) {
          blobIdsToInvalidate.add(matchedLocalId);
        }
        bookMap.set(matchedLocalId, mergedBook);
        if (mergedBook.nativePath) {
          pathToBookId.set(mergedBook.nativePath, matchedLocalId);
        }
      } else {
        remoteToLocalBookId.set(normalizedRemote.id, normalizedRemote.id);
        bookMap.set(normalizedRemote.id, normalizedRemote);
        if (normalizedRemote.contentHash) {
          hashToBookId.set(normalizedRemote.contentHash, normalizedRemote.id);
        }
        if (normalizedRemote.nativePath) {
          pathToBookId.set(normalizedRemote.nativePath, normalizedRemote.id);
        }
      }
      booksMerged++;
    }

    const shelfMap = new Map<string, ShelfGroup>();
    for (const ls of localShelves) {
      shelfMap.set(ls.id, ls);
    }
    for (const item of rawShelves) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Partial<ShelfGroup>;
      if (typeof s.id !== 'string' || !s.id || typeof s.name !== 'string') continue;
      if (!shelfMap.has(s.id)) {
        shelfMap.set(s.id, {
          id: s.id,
          name: s.name,
          createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now(),
          sortOrder: typeof s.sortOrder === 'number' ? s.sortOrder : 0,
        });
      }
    }

    const annMap = new Map<string, AnnotationItem>();
    const annsToDelete: string[] = [];
    for (const la of localAnns) {
      if (deletedSet.has(la.id)) {
        annsToDelete.push(la.id);
      } else {
        annMap.set(la.id, la);
      }
    }

    let annotationsMerged = 0;
    for (const item of rawAnns) {
      if (!item || typeof item !== 'object') continue;
      const a = item as Partial<AnnotationItem>;
      if (typeof a.id !== 'string' || !a.id || typeof a.bookId !== 'string' || !a.bookId) continue;
      if (deletedSet.has(a.id)) continue;

      const mappedBookId = remoteToLocalBookId.get(a.bookId) ?? a.bookId;
      const normalizedAnn: AnnotationItem = {
        ...a,
        id: a.id,
        bookId: mappedBookId,
        cfi: typeof a.cfi === 'string' ? a.cfi : '',
        sectionIndex: typeof a.sectionIndex === 'number' ? a.sectionIndex : 0,
        selectedText: typeof a.selectedText === 'string' ? a.selectedText : '',
        color: a.color || 'yellow',
        style: a.style || 'highlight',
        thoughts: Array.isArray(a.thoughts) ? a.thoughts : [],
        createdAt: typeof a.createdAt === 'number' ? a.createdAt : Date.now(),
        updatedAt: typeof a.updatedAt === 'number' ? a.updatedAt : Date.now(),
      };

      const existing = annMap.get(normalizedAnn.id);
      annMap.set(
        normalizedAnn.id,
        existing ? mergeAnnotationPair(existing, normalizedAnn) : normalizedAnn
      );
      annotationsMerged++;
    }

    // Recompute notesCount for every book from merged annotations
    const thoughtCountsByBook = new Map<string, number>();
    for (const ann of annMap.values()) {
      const prevCount = thoughtCountsByBook.get(ann.bookId) ?? 0;
      thoughtCountsByBook.set(ann.bookId, prevCount + (ann.thoughts?.length || 0));
    }
    for (const [id, book] of bookMap.entries()) {
      bookMap.set(id, {
        ...book,
        notesCount: thoughtCountsByBook.get(id) ?? 0,
      });
    }

    const logMap = new Map<string, ReadingDailyLog>();
    for (const ll of localLogs) {
      logMap.set(ll.id, ll);
    }
    let logsMerged = 0;
    for (const item of rawLogs) {
      if (!item || typeof item !== 'object') continue;
      const l = item as Partial<ReadingDailyLog>;
      if (typeof l.id !== 'string' || !l.id || typeof l.dateKey !== 'string' || typeof l.bookId !== 'string') {
        continue;
      }
      const mappedBookId = remoteToLocalBookId.get(l.bookId) ?? l.bookId;
      const canonicalId = `${l.dateKey}__${mappedBookId}`;
      const existing = logMap.get(canonicalId);
      const seconds = Math.max(
        existing?.seconds || 0,
        typeof l.seconds === 'number' && l.seconds > 0 ? l.seconds : 0
      );
      const updatedAt = Math.max(
        existing?.updatedAt || 0,
        typeof l.updatedAt === 'number' ? l.updatedAt : Date.now()
      );
      logMap.set(canonicalId, {
        id: canonicalId,
        dateKey: l.dateKey,
        yearMonth: typeof l.yearMonth === 'string' ? l.yearMonth : l.dateKey.slice(0, 7),
        year: typeof l.year === 'string' ? l.year : l.dateKey.slice(0, 4),
        bookId: mappedBookId,
        seconds,
        updatedAt,
      });
      logsMerged++;
    }

    const { booksToSave, logsToPut } = computeDurationReconciliation(
      Array.from(bookMap.values()),
      Array.from(logMap.values())
    );
    for (const b of booksToSave) {
      bookMap.set(b.id, b);
    }
    for (const l of logsToPut) {
      logMap.set(l.id, l);
    }

    let mergedProfile: UserProfile | null = null;
    if (data.profile && typeof data.profile === 'object' && !Array.isArray(data.profile)) {
      const rp = data.profile as Partial<UserProfile>;
      const remoteNick = typeof rp.nickname === 'string' && rp.nickname.trim() ? rp.nickname.trim() : '';
      const remoteAvatar = typeof rp.avatarText === 'string' && rp.avatarText.trim() ? rp.avatarText.trim() : '';
      const remoteTitle =
        typeof rp.equippedTitle === 'string' && rp.equippedTitle.trim() ? rp.equippedTitle.trim() : undefined;
      mergedProfile = {
        nickname:
          localProfile.nickname && localProfile.nickname !== '书友'
            ? localProfile.nickname
            : remoteNick || localProfile.nickname || '书友',
        avatarText:
          localProfile.avatarText && localProfile.avatarText !== '阅'
            ? localProfile.avatarText
            : remoteAvatar || localProfile.avatarText || '阅',
        joinedAt: Math.min(
          localProfile.joinedAt || Date.now(),
          typeof rp.joinedAt === 'number' ? rp.joinedAt : Date.now()
        ),
        equippedTitle: localProfile.equippedTitle || remoteTitle,
      };
    }

    let mergedAchievements: AchievementState | null = null;
    if (data.achievements && typeof data.achievements === 'object' && !Array.isArray(data.achievements)) {
      const ra = normalizeAchievementState(data.achievements);
      const mergedUnlocked: Record<string, number> = { ...localAchievements.unlockedAt };
      for (const [id, ts] of Object.entries(ra.unlockedAt)) {
        mergedUnlocked[id] = mergedUnlocked[id] ? Math.min(mergedUnlocked[id], ts) : ts;
      }
      const lf = localAchievements.flags;
      const rf = ra.flags;
      mergedAchievements = {
        initialized: localAchievements.initialized || ra.initialized,
        unlockedAt: mergedUnlocked,
        flags: {
          spreadUsedCount: Math.max(lf.spreadUsedCount, rf.spreadUsedCount),
          zoomUsedCount: Math.max(lf.zoomUsedCount, rf.zoomUsedCount),
          searchUsedCount: Math.max(lf.searchUsedCount, rf.searchUsedCount),
          darkModeReadCount: Math.max(lf.darkModeReadCount, rf.darkModeReadCount),
          lanOrWifiUsedCount: Math.max(lf.lanOrWifiUsedCount, rf.lanOrWifiUsedCount),
          softRemovedCount: Math.max(lf.softRemovedCount, rf.softRemovedCount),
          midnightReadDays: Math.max(lf.midnightReadDays, rf.midnightReadDays),
          earlyBirdReadDays: Math.max(lf.earlyBirdReadDays, rf.earlyBirdReadDays),
          lastMidnightDateKey: lf.lastMidnightDateKey || rf.lastMidnightDateKey,
          lastEarlyBirdDateKey: lf.lastEarlyBirdDateKey || rf.lastEarlyBirdDateKey,
          weekendReadDays: Math.max(lf.weekendReadDays, rf.weekendReadDays),
          lastWeekendDateKey: lf.lastWeekendDateKey || rf.lastWeekendDateKey,
          dailyUniqueBooksMax: Math.max(lf.dailyUniqueBooksMax, rf.dailyUniqueBooksMax),
          dailyOpenedDateKey: lf.dailyOpenedDateKey || rf.dailyOpenedDateKey,
          dailyOpenedBookIds: Array.from(
            new Set([...(lf.dailyOpenedBookIds || []), ...(rf.dailyOpenedBookIds || [])])
          ),
        },
      };
    }

    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        ['books', 'bookBlobs', 'shelves', 'annotations', 'readingLogs', 'settings'],
        'readwrite'
      );
      tx.onerror = () => reject(tx.error);
      tx.oncomplete = () => resolve();

      const bookStore = tx.objectStore('books');
      const blobStore = tx.objectStore('bookBlobs');
      for (const delBookId of booksToDelete) {
        bookStore.delete(delBookId);
        blobStore.delete(delBookId);
      }
      for (const blobId of blobIdsToInvalidate) {
        blobStore.delete(blobId);
      }
      for (const b of bookMap.values()) {
        bookStore.put(b);
      }

      const shelfStore = tx.objectStore('shelves');
      for (const s of shelfMap.values()) {
        shelfStore.put(s);
      }

      const annStore = tx.objectStore('annotations');
      for (const delId of annsToDelete) {
        annStore.delete(delId);
      }
      for (const a of annMap.values()) {
        annStore.put(a);
      }

      const logStore = tx.objectStore('readingLogs');
      for (const l of logMap.values()) {
        logStore.put(l);
      }

      if (mergedProfile) {
        tx.objectStore('settings').put({ key: 'profile', value: mergedProfile });
      }
      if (mergedAchievements) {
        tx.objectStore('settings').put({ key: 'achievements', value: mergedAchievements });
      }
    });

    const stillUsedPaths = new Set(
      Array.from(bookMap.values())
        .map((b) => b.nativePath)
        .filter((p): p is string => Boolean(p))
    );
    const removedNativePaths = Array.from(candidateRemovedPaths).filter(
      (p) => !stillUsedPaths.has(p)
    );

    return { booksMerged, annotationsMerged, logsMerged, removedNativePaths };
  } finally {
    suppressMutateNotify = false;
  }
}
