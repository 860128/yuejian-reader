import { BookRecord, ShelfGroup, AnnotationItem, ReaderSettings } from '../types/models';

const DB_NAME = 'yuejian_db_v1';
const DB_VERSION = 1;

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
    };
  });
}

// Books CRUD
export async function getAllBooks(): Promise<BookRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readonly');
    const store = tx.objectStore('books');
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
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

export async function deleteBook(id: string): Promise<void> {
  const db = await openDb();
  // Remove book, its annotations, and its blob in a single multi-store transaction if possible
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['books', 'annotations', 'bookBlobs'], 'readwrite');
    tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve();

    tx.objectStore('books').delete(id);
    tx.objectStore('bookBlobs').delete(id);

    const annStore = tx.objectStore('annotations');
    const index = annStore.index('bookId');
    const req = index.getAllKeys(id);
    req.onsuccess = () => {
      const keys = req.result;
      for (const key of keys) {
        annStore.delete(key);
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
        resolve({ ...DEFAULT_READER_SETTINGS, ...req.result.value });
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

// Export / Backup
export async function exportNotesAsMarkdown(bookId?: string): Promise<string> {
  const books = await getAllBooks();
  const annotations = await getAllAnnotations();

  const filteredBooks = bookId ? books.filter(b => b.id === bookId) : books;
  let md = `# 阅见 (YueJian) 读书笔记与划线导出\n\n导出时间：${new Date().toLocaleString()}\n\n---\n\n`;

  for (const b of filteredBooks) {
    const bAnns = annotations.filter(a => a.bookId === b.id);
    if (bAnns.length === 0 && bookId) {
      md += `## 《${b.title}》\n\n作者：${b.author}\n\n*暂无划线与想法*\n\n---\n\n`;
      continue;
    }
    if (bAnns.length === 0) continue;

    md += `## 《${b.title}》\n\n- **作者**：${b.author}\n- **格式**：${b.format.toUpperCase()}\n- **划线总数**：${bAnns.length}\n\n`;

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
  const books = await getAllBooks();
  const shelves = await getAllShelves();
  const annotations = await getAllAnnotations();
  const settings = await getReaderSettings();

  const backup = {
    version: 1,
    exportedAt: Date.now(),
    books,
    shelves,
    annotations,
    settings,
  };
  return JSON.stringify(backup, null, 2);
}
