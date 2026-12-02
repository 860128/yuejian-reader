import type { BookRecord } from '../types/models';
import { getAllAnnotations, getBookBlob } from './db';
import { loadBookFile } from './nativeBridge';
import { makeTxtBook } from './txtBookAdapter';

export interface BookSearchHit {
  sectionIndex: number;
  chapterTitle: string;
  cfi: string;
  excerptBefore: string;
  matchText: string;
  excerptAfter: string;
  isAnnotation?: boolean;
  matchOccurrence?: number;
}

export interface GlobalBookSearchResult {
  book: BookRecord;
  hits: BookSearchHit[];
}

interface SearchableSection {
  id?: string | number;
  cfi?: string;
  createDocument?: () => Promise<Document>;
}

interface SearchableBook {
  sections?: SearchableSection[];
  toc?: Array<{ label?: string; href?: string; subitems?: Array<{ label?: string; href?: string }> | null }>;
  destroy?: () => void;
}

interface CFIModule {
  fake: { fromIndex: (index: number) => string };
  joinIndir: (base: string, indir: string) => string;
  fromRange: (range: Range) => string;
}

let cfiModulePromise: Promise<CFIModule> | null = null;
async function getCfiModule(): Promise<CFIModule> {
  if (!cfiModulePromise) {
    const url = new URL('/foliate-js/epubcfi.js', window.location.origin).href;
    cfiModulePromise = import(/* @vite-ignore */ url) as Promise<CFIModule>;
  }
  return cfiModulePromise;
}

function collectReadableTextNodes(root: Element): {
  nodes: Text[];
  offsets: number[];
  combined: string;
} {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent) {
        const tag = parent.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.closest('.yj-qidian-badge')) {
          return NodeFilter.FILTER_REJECT;
        }
      }
      return node.nodeValue && node.nodeValue.length > 0
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP;
    },
  });
  const nodes: Text[] = [];
  const offsets: number[] = [];
  let combined = '';
  let n = walker.nextNode();
  while (n) {
    offsets.push(combined.length);
    combined += n.nodeValue ?? '';
    nodes.push(n as Text);
    n = walker.nextNode();
  }
  return { nodes, offsets, combined };
}

export function extractDocumentHits(
  doc: Document,
  sectionIndex: number,
  query: string,
  chapterTitle: string,
  baseCfi?: string,
  cfiMod?: CFIModule,
  skipCfi = false,
  limit = 100
): BookSearchHit[] {
  const hits: BookSearchHit[] = [];
  const root = doc.body ?? doc.documentElement;
  if (!root) return hits;

  const qLower = query.toLowerCase();
  const { nodes, offsets, combined } = collectReadableTextNodes(root);
  if (nodes.length === 0) return hits;

  const combinedLower = combined.toLowerCase();
  if (!combinedLower.includes(qLower)) {
    return hits;
  }

  let searchPos = 0;
  let occurrence = 0;

  while (hits.length < limit) {
    const idx = combinedLower.indexOf(qLower, searchPos);
    if (idx === -1) break;
    const endIdx = idx + query.length;
    searchPos = endIdx;

    let cfi = '';
    if (!skipCfi && cfiMod) {
      try {
        const startPos = locateTextOffset(nodes, offsets, idx);
        const endPos = locateTextOffset(nodes, offsets, endIdx);
        if (startPos && endPos) {
          const range = doc.createRange();
          range.setStart(startPos.node, startPos.offset);
          range.setEnd(endPos.node, endPos.offset);
          const base = baseCfi ?? cfiMod.fake.fromIndex(sectionIndex);
          cfi = cfiMod.joinIndir(base, cfiMod.fromRange(range));
        }
      } catch {
        cfi = '';
      }
    }

    const beforeStart = Math.max(0, idx - 32);
    const afterEnd = Math.min(combined.length, endIdx + 44);
    const excerptBefore = (beforeStart > 0 ? '…' : '') + combined.slice(beforeStart, idx).replace(/\s+/g, ' ');
    const matchText = combined.slice(idx, endIdx);
    const excerptAfter = combined.slice(endIdx, afterEnd).replace(/\s+/g, ' ') + (afterEnd < combined.length ? '…' : '');

    hits.push({
      sectionIndex,
      chapterTitle,
      cfi,
      excerptBefore,
      matchText,
      excerptAfter,
      matchOccurrence: occurrence++,
    });
  }

  return hits;
}

export function findSearchHitRangeInDoc(
  doc: Document,
  hit: Pick<BookSearchHit, 'matchText' | 'excerptBefore' | 'excerptAfter' | 'matchOccurrence'>
): Range | null {
  const root = doc.body ?? doc.documentElement;
  const query = hit.matchText;
  if (!root || !query) return null;

  const { nodes, offsets, combined } = collectReadableTextNodes(root);
  if (nodes.length === 0) return null;

  const combinedLower = combined.toLowerCase();
  const qLower = query.toLowerCase();
  const indices: number[] = [];
  let pos = 0;
  while (true) {
    const idx = combinedLower.indexOf(qLower, pos);
    if (idx === -1) break;
    indices.push(idx);
    pos = idx + qLower.length;
  }
  if (indices.length === 0) return null;

  let chosenIdx = indices[0];
  if (
    typeof hit.matchOccurrence === 'number' &&
    hit.matchOccurrence >= 0 &&
    hit.matchOccurrence < indices.length
  ) {
    chosenIdx = indices[hit.matchOccurrence];
  } else if (indices.length > 1) {
    const cleanBefore = hit.excerptBefore.replace(/^…/, '').replace(/\s+/g, '');
    const cleanAfter = hit.excerptAfter.replace(/…$/, '').replace(/\s+/g, '');
    let bestScore = -1;
    for (const idx of indices) {
      const domBefore = combined.slice(Math.max(0, idx - 32), idx).replace(/\s+/g, '');
      const domAfter = combined
        .slice(idx + query.length, idx + query.length + 44)
        .replace(/\s+/g, '');
      let score = 0;
      const tailBefore = cleanBefore.slice(-12);
      const headAfter = cleanAfter.slice(0, 12);
      if (tailBefore && domBefore.endsWith(tailBefore)) score += tailBefore.length * 2;
      else if (cleanBefore.slice(-5) && domBefore.endsWith(cleanBefore.slice(-5))) score += 5;
      if (headAfter && domAfter.startsWith(headAfter)) score += headAfter.length * 2;
      else if (cleanAfter.slice(0, 5) && domAfter.startsWith(cleanAfter.slice(0, 5))) score += 5;
      if (score > bestScore) {
        bestScore = score;
        chosenIdx = idx;
      }
    }
  }

  try {
    const startPos = locateTextOffset(nodes, offsets, chosenIdx);
    const endPos = locateTextOffset(nodes, offsets, chosenIdx + query.length);
    if (!startPos || !endPos) return null;
    const range = doc.createRange();
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);
    return range;
  } catch {
    return null;
  }
}

function locateTextOffset(
  nodes: Text[],
  offsets: number[],
  targetOffset: number
): { node: Text; offset: number } | null {
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = offsets[mid];
    const len = nodes[mid].nodeValue?.length ?? 0;
    if (targetOffset < start) {
      hi = mid - 1;
    } else if (targetOffset > start + len) {
      lo = mid + 1;
    } else {
      return { node: nodes[mid], offset: targetOffset - start };
    }
  }
  return null;
}

export async function searchSingleBookFullText(
  file: File,
  bookRecord: BookRecord,
  query: string,
  maxHitsPerBook = 50,
  signal?: AbortSignal
): Promise<BookSearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  if (bookRecord.format === 'cbz') return [];
  if (bookRecord.format === 'pdf' && bookRecord.fileSize > 80 * 1024 * 1024) return [];

  let book: SearchableBook | null = null;
  const hits: BookSearchHit[] = [];

  try {
    const cfiMod = await getCfiModule();
    if (bookRecord.format === 'txt' || file.name.toLowerCase().endsWith('.txt')) {
      book = (await makeTxtBook(file)) as unknown as SearchableBook;
    } else {
      const foliateUrl = new URL('/foliate-js/view.js', window.location.origin).href;
      const mod = (await import(/* @vite-ignore */ foliateUrl)) as {
        makeBook: (f: File) => Promise<SearchableBook>;
      };
      book = await mod.makeBook(file);
    }

    const sections = book?.sections ?? [];
    const tocFlat = flattenToc(book?.toc ?? []);

    for (let i = 0; i < sections.length; i++) {
      if (signal?.aborted || hits.length >= maxHitsPerBook) break;
      const sec = sections[i];
      if (!sec?.createDocument) continue;

      const doc = await sec.createDocument();
      const chapterTitle =
        tocFlat[i] ||
        (bookRecord.format === 'pdf' ? `第 ${i + 1} 页` : `第 ${i + 1} 节`);

      const remaining = maxHitsPerBook - hits.length;
      const secHits = extractDocumentHits(
        doc,
        i,
        trimmed,
        chapterTitle,
        sec.cfi,
        cfiMod,
        bookRecord.format === 'pdf',
        remaining
      );
      hits.push(...secHits);
    }
  } catch (e) {
    console.warn('searchSingleBookFullText failed for', bookRecord.title, e);
  } finally {
    try {
      book?.destroy?.();
    } catch {
      // ignore
    }
  }

  return hits;
}

function flattenToc(
  toc: Array<{ label?: string; href?: string; subitems?: Array<{ label?: string; href?: string }> | null }>
): string[] {
  const labels: string[] = [];
  const walk = (items: typeof toc) => {
    for (const item of items) {
      if (item.label) labels.push(item.label.trim());
      if (item.subitems?.length) walk(item.subitems);
    }
  };
  walk(toc);
  return labels;
}

export async function searchLibraryFullText(opts: {
  query: string;
  books: BookRecord[];
  signal: AbortSignal;
  onProgress: (done: number, total: number, currentTitle: string) => void;
  onResult: (res: GlobalBookSearchResult) => void;
}): Promise<void> {
  const { query, books, signal, onProgress, onResult } = opts;
  const trimmed = query.trim();
  if (!trimmed) return;

  const qLower = trimmed.toLowerCase();
  const allAnnotations = await getAllAnnotations();
  const annByBook = new Map<string, typeof allAnnotations>();
  for (const ann of allAnnotations) {
    const list = annByBook.get(ann.bookId) ?? [];
    list.push(ann);
    annByBook.set(ann.bookId, list);
  }

  for (let i = 0; i < books.length; i++) {
    if (signal.aborted) break;
    const book = books[i];
    onProgress(i, books.length, book.title);

    const hits: BookSearchHit[] = [];

    // 1. Check annotations & 本章说 thoughts
    for (const ann of annByBook.get(book.id) ?? []) {
      const thoughtHit = ann.thoughts?.find((t) => t.content.toLowerCase().includes(qLower));
      const textMatch = ann.selectedText.toLowerCase().includes(qLower);
      if (textMatch || thoughtHit) {
        const source = thoughtHit ? `[本章说] ${thoughtHit.content}` : ann.selectedText;
        const pos = source.toLowerCase().indexOf(qLower);
        const start = Math.max(0, pos - 24);
        const end = Math.min(source.length, pos + trimmed.length + 32);
        hits.push({
          sectionIndex: ann.sectionIndex,
          chapterTitle: ann.chapterTitle || '笔记与想法',
          cfi: ann.cfi,
          excerptBefore: (start > 0 ? '…' : '') + source.slice(start, Math.max(0, pos)),
          matchText: pos >= 0 ? source.slice(pos, pos + trimmed.length) : trimmed,
          excerptAfter: pos >= 0 ? source.slice(pos + trimmed.length, end) + (end < source.length ? '…' : '') : source,
          isAnnotation: true,
        });
      }
    }

    // 2. Full-text scan book content
    try {
      const blob = await getBookBlob(book.id);
      const file = await loadBookFile(book, blob);
      if (!signal.aborted) {
        const bodyHits = await searchSingleBookFullText(file, book, trimmed, 50, signal);
        hits.push(...bodyHits);
      }
    } catch (e) {
      console.warn('Skipping unreadable book in global search:', book.title, e);
    }

    if (hits.length > 0 && !signal.aborted) {
      onResult({ book, hits });
    }
  }

  onProgress(books.length, books.length, '完成');
}
