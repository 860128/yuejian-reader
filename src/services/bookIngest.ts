import { BookRecord, BookFormat } from '../types/models';
import { saveBook, saveBookBlob } from './db';
import { makeTxtBook } from './txtBookAdapter';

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

export async function generateTypographyCover(title: string, author: string, format = 'EPUB'): Promise<string> {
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

  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(36, 42, 74, 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 12px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(format.toUpperCase(), 73, 54);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 24px "PingFang SC", system-ui, sans-serif';
  const wrapped = wrapText(ctx, title, 224);
  const startY = 200 - ((wrapped.length - 1) * 34) / 2;
  wrapped.forEach((line, i) => {
    ctx.fillText(line, 150, startY + i * 34);
  });

  ctx.font = '15px "PingFang SC", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.fillText((author || '本地导入').slice(0, 18), 150, 360);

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
      const maxW = 300;
      const maxH = 420;
      let w = img.width || 300;
      let h = img.height || 420;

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
        resolve(canvas.toDataURL('image/webp', 0.82));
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
}): Promise<BookRecord> {
  const { file, nativePath, fileSize = file.size } = opts;
  const format = detectFormat(file.name) || 'epub';
  const cleanName = file.name.replace(/\.[^/.]+$/, '');

  let title = cleanName;
  let author = '本地导入';
  let coverDataUrl = '';
  let isFixedLayout = false;

  const extractionPromise = (async (): Promise<{
    title?: string;
    author?: string;
    coverBlob?: Blob | null;
    isFixed?: boolean;
  }> => {
    try {
      if (format === 'txt') {
        const txtBook = await makeTxtBook(file);
        txtBook.destroy?.();
        return {
          title: txtBook.metadata?.title || cleanName,
          author: txtBook.metadata?.author || '本地文本',
        };
      }
      // Avoid loading huge (>80MB) PDFs in full during quick shelf ingest
      if (format === 'pdf' && fileSize > 80 * 1024 * 1024) {
        return { title: cleanName, author: 'PDF 文档', isFixed: true };
      }

      const foliateUrl = new URL('/foliate-js/view.js', window.location.origin).href;
      const mod = (await import(/* @vite-ignore */ foliateUrl)) as {
        makeBook: (f: File) => Promise<{
          metadata?: { title?: unknown; author?: unknown };
          rendition?: { layout?: string };
          getCover?: () => Promise<Blob | null>;
          destroy?: () => void;
        }>;
      };
      const book = await mod.makeBook(file);
      const t = normalizeMetaText(book.metadata?.title) || cleanName;
      const a = normalizeMetaText(book.metadata?.author) || (format === 'pdf' ? 'PDF 文档' : '本地导入');
      const isFixed = book.rendition?.layout === 'pre-paginated' || format === 'pdf' || format === 'cbz';
      let coverBlob: Blob | null = null;
      if (typeof book.getCover === 'function') {
        coverBlob = await book.getCover().catch(() => null);
      }
      book.destroy?.();
      return { title: t, author: a, coverBlob, isFixed };
    } catch (e) {
      console.warn('Metadata extraction fallback:', e);
      return { title: cleanName, author: '本地导入' };
    }
  })();

  const timeoutPromise = new Promise<{
    title?: string;
    author?: string;
    coverBlob?: Blob | null;
    isFixed?: boolean;
  }>((resolve) => setTimeout(() => resolve({ title: cleanName, author: '本地导入' }), 15000));

  const extracted = await Promise.race([extractionPromise, timeoutPromise]);
  if (extracted.title) title = extracted.title;
  if (extracted.author) author = extracted.author;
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

  if (format === 'pdf') {
    shelfIds.push('pdf');
  } else if (format === 'cbz' || (format === 'epub' && isFixedLayout)) {
    shelfIds.push('manga');
    isMangaMode = true;
    mangaRtl = true;
    mangaBleed = true;
  } else {
    shelfIds.push('reading');
  }

  const bookId = 'book_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);

  const record: BookRecord = {
    id: bookId,
    title,
    author,
    format,
    fileSize,
    nativePath,
    fileName: file.name,
    coverDataUrl,
    shelfIds,
    addedAt: Date.now(),
    lastReadAt: Date.now(),
    progress: 0,
    isMangaMode,
    mangaRtl,
    mangaBleed,
    notesCount: 0,
  };

  await saveBook(record);
  if (!nativePath) {
    await saveBookBlob(bookId, file);
  }

  return record;
}
