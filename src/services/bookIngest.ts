import { BookRecord, BookFormat } from '../types/models';
import { getAllBooks, getAnnotationsByBook, saveBook, saveBookBlob } from './db';
import { deleteNativeBookFile, isNativeAndroid } from './nativeBridge';
import { makeTxtBook } from './txtBookAdapter';
import {
  classifyBook,
  cleanBookFileName,
  estimateWordCount,
  isLikelyMangaVolume,
  sanitizeAuthor,
} from './bookClassifier';

function fnv1aFeed(bytes: Uint8Array, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export async function computeBookFingerprint(file: File): Promise<string> {
  const chunk = Math.min(65536, file.size);
  const headBuf = new Uint8Array(await file.slice(0, chunk).arrayBuffer());
  const tailStart = Math.max(0, file.size - chunk);
  const tailBuf = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());

  let h1 = 0x811c9dc5;
  h1 = fnv1aFeed(headBuf, h1);
  h1 = fnv1aFeed(tailBuf, h1 ^ 0x9e3779b9);

  let h2 = 0x01000193;
  h2 = fnv1aFeed(tailBuf, h2);
  h2 = fnv1aFeed(headBuf, h2 ^ file.size);

  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}_${file.size}`;
}

function normMetaKey(s: string | undefined): string {
  return (s || '').trim().toLowerCase();
}

export function detectFormat(fileName: string): BookFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.epub')) return 'epub';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.mobi')) return 'mobi';
  if (lower.endsWith('.azw3') || lower.endsWith('.azw')) return 'azw3';
  if (lower.endsWith('.fb2') || lower.endsWith('.fbz') || lower.endsWith('.fb2.zip')) return 'fb2';
  if (lower.endsWith('.cbz')) return 'cbz';
  if (lower.endsWith('.txt')) return 'txt';
  return null;
}

function normalizeMetaText(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) {
    return val.map(normalizeMetaText).filter(Boolean).join(', ');
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.name === 'string') return obj.name.trim();
    const firstStr = Object.values(obj).find((v) => typeof v === 'string');
    if (typeof firstStr === 'string') return firstStr.trim();
  }
  return '';
}

const COVER_PALETTES: Array<[string, string]> = [
  ['#1E5EFF', '#0B37B0'],
  ['#0F766E', '#115E59'],
  ['#B45309', '#78350F'],
  ['#4338CA', '#312E81'],
  ['#9D174D', '#831843'],
  ['#334155', '#0F172A'],
];

export async function generateTypographyCover(title: string, author: string, _format = 'EPUB'): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 420;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  }
  const [c1, c2] = COVER_PALETTES[hash % COVER_PALETTES.length];

  const grad = ctx.createLinearGradient(0, 0, 300, 420);
  grad.addColorStop(0, c1);
  grad.addColorStop(1, c2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 300, 420);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 3;
  ctx.strokeRect(20, 20, 260, 380);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 24px "PingFang SC", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const wrapped = wrapText(ctx, title, 224);
  const startY = 185 - ((wrapped.length - 1) * 34) / 2;
  wrapped.forEach((line, i) => {
    ctx.fillText(line, 150, startY + i * 34);
  });

  ctx.font = '15px "PingFang SC", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.fillText((author || '本地导入').slice(0, 18), 150, 318);

  return canvas.toDataURL('image/webp', 0.84);
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const chars = Array.from(text);
  const lines: string[] = [];
  let currentLine = chars[0] || '';

  for (let i = 1; i < chars.length; i++) {
    const ch = chars[i];
    const width = ctx.measureText(currentLine + ch).width;
    if (width < maxWidth) {
      currentLine += ch;
    } else {
      lines.push(currentLine);
      currentLine = ch;
    }
  }
  if (currentLine) lines.push(currentLine);
  return lines.length > 3 ? [lines[0], lines[1], lines[2].slice(0, -1) + '…'] : lines;
}

async function processCoverBlob(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      const maxW = 240;
      const maxH = 336;
      let w = img.width || 240;
      let h = img.height || 336;

      if (w > maxW || h > maxH) {
        const ratio = Math.min(maxW / w, maxH / h);
        w = Math.max(1, Math.round(w * ratio));
        h = Math.max(1, Math.round(h * ratio));
      }

      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/webp', 0.76));
      } else {
        resolve('');
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve('');
    };
    img.src = url;
  });
}

export async function ingestBookFile(opts: {
  file: File;
  nativePath?: string;
  fileSize?: number;
  autoShelf?: boolean;
  preferredBookId?: string;
  allowUpgradeProvisional?: boolean;
  onRestoredHistory?: (book: BookRecord, restoredNotesCount: number) => void;
  onDuplicateSkipped?: (book: BookRecord) => void;
}): Promise<BookRecord> {
  const {
    file,
    nativePath,
    fileSize = file.size,
    preferredBookId,
    allowUpgradeProvisional = false,
    onRestoredHistory,
    onDuplicateSkipped,
  } = opts;
  const format = detectFormat(file.name) || 'epub';
  const parsedFile = cleanBookFileName(file.name);
  const cleanName = parsedFile.title;
  const contentHash = await computeBookFingerprint(file);

  let title = cleanName;
  let author = sanitizeAuthor('', parsedFile.authorFromFile);
  let coverDataUrl = '';
  let isFixedLayout = false;

  interface ExtractedMetadata {
    title?: string;
    author?: string;
    publisher?: string;
    subject?: string;
    description?: string;
    totalSectionBytes?: number;
    exactTextLength?: number;
    coverBlob?: Blob | null;
    isFixed?: boolean;
  }

  const extractionPromise = (async (): Promise<ExtractedMetadata> => {
    try {
      if (format === 'txt') {
        const txtBook = await makeTxtBook(file);
        const exactTextLength = Array.isArray(txtBook.sections)
          ? txtBook.sections.reduce((sum, s) => sum + (typeof s.size === 'number' ? s.size : 0), 0)
          : undefined;
        txtBook.destroy?.();
        return {
          title: txtBook.metadata?.title || cleanName,
          author: sanitizeAuthor(txtBook.metadata?.author, parsedFile.authorFromFile),
          exactTextLength,
        };
      }
      // Avoid loading huge (>80MB) PDFs in full during quick shelf ingest
      if (format === 'pdf' && fileSize > 80 * 1024 * 1024) {
        return {
          title: cleanName,
          author: sanitizeAuthor('', parsedFile.authorFromFile),
          isFixed: true,
        };
      }

      const foliateUrl = new URL('/foliate-js/view.js', window.location.origin).href;
      const mod = (await import(/* @vite-ignore */ foliateUrl)) as {
        makeBook: (f: File) => Promise<{
          metadata?: {
            title?: unknown;
            author?: unknown;
            publisher?: unknown;
            subject?: unknown;
            description?: unknown;
          };
          sections?: Array<{ size?: number }>;
          rendition?: { layout?: string };
          getCover?: () => Promise<Blob | null>;
          destroy?: () => void;
        }>;
      };
      const book = await mod.makeBook(file);
      const t = normalizeMetaText(book.metadata?.title) || cleanName;
      const a = sanitizeAuthor(normalizeMetaText(book.metadata?.author), parsedFile.authorFromFile);
      const publisher = normalizeMetaText(book.metadata?.publisher) || undefined;
      const subject = normalizeMetaText(book.metadata?.subject) || undefined;
      const description = normalizeMetaText(book.metadata?.description) || undefined;
      const totalSectionBytes = Array.isArray(book.sections)
        ? book.sections.reduce((sum, s) => sum + (typeof s?.size === 'number' && s.size > 0 ? s.size : 0), 0)
        : undefined;
      const isFixed = book.rendition?.layout === 'pre-paginated' || format === 'pdf' || format === 'cbz';
      let coverBlob: Blob | null = null;
      if (typeof book.getCover === 'function') {
        coverBlob = await book.getCover().catch(() => null);
      }
      book.destroy?.();
      return {
        title: t,
        author: a,
        publisher,
        subject,
        description,
        totalSectionBytes,
        coverBlob,
        isFixed,
      };
    } catch (e) {
      console.warn('Metadata extraction fallback:', e);
      return { title: cleanName, author: sanitizeAuthor('', parsedFile.authorFromFile) };
    }
  })();

  const timeoutPromise = new Promise<ExtractedMetadata>((resolve) =>
    setTimeout(() => resolve({ title: cleanName, author: sanitizeAuthor('', parsedFile.authorFromFile) }), 15000)
  );

  const extracted = await Promise.race([extractionPromise, timeoutPromise]);
  if (extracted.title) title = extracted.title;
  if (extracted.author) author = sanitizeAuthor(extracted.author, parsedFile.authorFromFile);
  if (extracted.isFixed) isFixedLayout = true;

  if (extracted.coverBlob) {
    coverDataUrl = await processCoverBlob(extracted.coverBlob);
  }
  if (!coverDataUrl) {
    coverDataUrl = await generateTypographyCover(title, author, format);
  }

  const shelfIds: string[] = [];
  let isMangaMode = false;
  let mangaRtl = false;
  let mangaBleed = false;

  const isImageDominantEpub =
    format === 'epub' &&
    fileSize >= 5 * 1024 * 1024 &&
    typeof extracted.totalSectionBytes === 'number' &&
    extracted.totalSectionBytes > 0 &&
    extracted.totalSectionBytes / fileSize < 0.03;
  const likelyMangaVol = isLikelyMangaVolume({
    title,
    fileName: file.name,
    format,
    fileSize,
  });

  if (format === 'pdf') {
    shelfIds.push('pdf');
  } else if (
    format === 'cbz' ||
    ((format === 'epub' || format === 'mobi' || format === 'azw3') && isFixedLayout) ||
    isImageDominantEpub ||
    likelyMangaVol
  ) {
    shelfIds.push('manga');
    isMangaMode = true;
    mangaRtl = true;
    mangaBleed = true;
  } else {
    shelfIds.push('reading');
  }

  const category = classifyBook({
    title,
    author,
    publisher: extracted.publisher,
    subject: extracted.subject,
    description: extracted.description,
    format,
    isMangaMode,
    fileName: file.name,
    fileSize,
  });
  if (category === '漫画绘本' && format !== 'txt') {
    isMangaMode = true;
    const filteredShelves = shelfIds.filter((s) => s !== 'reading');
    shelfIds.splice(
      0,
      shelfIds.length,
      ...(filteredShelves.includes('manga') ? filteredShelves : [...filteredShelves, 'manga']),
    );
  }
  const wordCount = estimateWordCount({
    format,
    fileSize,
    totalSectionBytes: extracted.totalSectionBytes,
    exactTextLength: extracted.exactTextLength,
    isMangaMode,
    category,
  });

  const allBooks = await getAllBooks({ includeRemoved: true });
  const existingActive =
    (preferredBookId ? allBooks.find((b) => !b.isRemoved && b.id === preferredBookId) : undefined) ??
    (nativePath ? allBooks.find((b) => !b.isRemoved && b.nativePath === nativePath) : undefined) ??
    allBooks.find((b) => !b.isRemoved && b.contentHash && b.contentHash === contentHash) ??
    allBooks.find(
      (b) =>
        !b.isRemoved &&
        !b.contentHash &&
        fileSize > 0 &&
        b.fileSize === fileSize &&
        b.format === format &&
        normMetaKey(b.title) === normMetaKey(title)
    );
  if (existingActive) {
    if (existingActive.provisional && allowUpgradeProvisional) {
      const hasDifferentNewPath = Boolean(
        nativePath && existingActive.nativePath && existingActive.nativePath !== nativePath
      );
      if (hasDifferentNewPath && isNativeAndroid()) {
        await deleteNativeBookFile(nativePath).catch(() => {});
      }
      const nextNativePath =
        !isNativeAndroid() && nativePath
          ? nativePath
          : existingActive.nativePath || nativePath;
      const upgraded: BookRecord = {
        ...existingActive,
        title,
        author,
        format,
        fileSize,
        nativePath: nextNativePath,
        fileName: file.name,
        coverDataUrl: coverDataUrl || existingActive.coverDataUrl,
        shelfIds: isMangaMode
          ? Array.from(new Set([...(existingActive.shelfIds || []).filter((s) => s !== 'reading'), 'manga']))
          : existingActive.shelfIds?.length
            ? existingActive.shelfIds
            : shelfIds,
        isMangaMode: existingActive.isMangaMode || isMangaMode,
        mangaRtl: existingActive.mangaRtl ?? mangaRtl,
        mangaBleed: existingActive.mangaBleed ?? mangaBleed,
        publisher: extracted.publisher || existingActive.publisher,
        category: isMangaMode ? '漫画绘本' : category || existingActive.category,
        wordCount,
        contentHash: existingActive.contentHash || contentHash,
        provisional: undefined,
      };
      await saveBook(upgraded);
      return upgraded;
    }

    let result = existingActive;
    const hasDifferentNewPath = Boolean(
      nativePath && existingActive.nativePath && existingActive.nativePath !== nativePath
    );
    if (hasDifferentNewPath && isNativeAndroid()) {
      await deleteNativeBookFile(nativePath).catch(() => {});
    }
    const nextNativePath =
      !isNativeAndroid() && nativePath
        ? nativePath
        : existingActive.nativePath || nativePath;
    if (
      !existingActive.contentHash ||
      (nativePath && !existingActive.nativePath) ||
      (!isNativeAndroid() && nativePath && nextNativePath !== existingActive.nativePath)
    ) {
      result = {
        ...existingActive,
        contentHash: existingActive.contentHash || contentHash,
        nativePath: nextNativePath,
      };
      await saveBook(result);
    }
    onDuplicateSkipped?.(result);
    return result;
  }

  const removed = allBooks.filter((b) => b.isRemoved);
  const archived =
    removed.find((b) => b.contentHash && b.contentHash === contentHash) ??
    removed.find(
      (b) =>
        b.format === format &&
        ((b.fileName === file.name && b.fileSize === fileSize) ||
          (normMetaKey(title).length > 0 &&
            normMetaKey(b.title) === normMetaKey(title) &&
            normMetaKey(b.author) === normMetaKey(author)))
    );

  const now = Date.now();
  let record: BookRecord;
  let restoredNotesCount = 0;

  if (archived) {
    const existingAnns = await getAnnotationsByBook(archived.id);
    restoredNotesCount = existingAnns.length;
    record = {
      ...archived,
      title,
      author,
      format,
      fileSize,
      nativePath,
      fileName: file.name,
      coverDataUrl: coverDataUrl || archived.coverDataUrl,
      shelfIds: isMangaMode
        ? Array.from(new Set([...archived.shelfIds.filter((s) => s !== 'reading'), 'manga']))
        : archived.shelfIds.length > 0
          ? archived.shelfIds
          : shelfIds,
      isMangaMode: archived.isMangaMode || isMangaMode,
      category: isMangaMode ? '漫画绘本' : archived.category || category,
      publisher: extracted.publisher || archived.publisher,
      wordCount,
      notesCount: existingAnns.reduce((acc, curr) => acc + (curr.thoughts?.length || 0), 0),
      addedAt: now,
      lastReadAt: now,
      isRemoved: false,
      removedAt: undefined,
      fileKept: undefined,
      provisional: undefined,
      contentHash,
    };
  } else {
    const bookId = preferredBookId || ('book_' + now + '_' + Math.random().toString(36).substring(2, 7));
    record = {
      id: bookId,
      title,
      author,
      format,
      fileSize,
      nativePath,
      fileName: file.name,
      coverDataUrl,
      shelfIds,
      addedAt: now,
      lastReadAt: now,
      progress: 0,
      isMangaMode,
      mangaRtl,
      mangaBleed,
      notesCount: 0,
      publisher: extracted.publisher,
      category,
      wordCount,
      readingSeconds: 0,
      isFinished: false,
      contentHash,
    };
  }

  await saveBook(record);
  if (archived?.nativePath && nativePath && archived.nativePath !== nativePath) {
    void deleteNativeBookFile(archived.nativePath).catch(() => {});
  }
  if (!nativePath) {
    await saveBookBlob(record.id, file);
  }

  if (archived && (restoredNotesCount > 0 || (archived.progress || 0) > 0 || archived.isFinished)) {
    onRestoredHistory?.(record, restoredNotesCount);
  }

  return record;
}
