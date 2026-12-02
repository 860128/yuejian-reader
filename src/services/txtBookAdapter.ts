export interface TxtTocItem {
  label: string;
  href: string;
  subitems?: TxtTocItem[] | null;
}

export interface TxtBookSection {
  id: string;
  size: number;
  linear?: string;
  load: () => Promise<string>;
  unload: () => void;
  createDocument: () => Promise<Document>;
}

export interface TxtBook {
  sections: TxtBookSection[];
  toc: TxtTocItem[];
  metadata: {
    title: string;
    author: string;
    language: string;
  };
  dir: 'ltr' | 'rtl';
  rendition: {
    layout: 'reflowable';
  };
  resolveHref: (href: string) => {
    index: number;
    anchor?: (doc: Document) => Element | null;
  } | null;
  splitTOCHref: (href: string) => [string, string | null];
  getTOCFragment: (doc: Document, id: string) => Element | null;
  destroy: () => void;
}

const CHAPTER_REGEX =
  /^\s*(第[零一二三四五六七八九十百千万0-9]+[章节回卷集部篇][^\r\n]{0,40}|Chapter\s+\d+[^\r\n]{0,40}|序言|楔子|前言|后记|番外[^\r\n]{0,30})\s*$/gm;

const SAMPLE_BYTES = 64 * 1024;
const FALLBACK_SECTION_CHARS = 12000;

/**
 * Trim incomplete trailing UTF-8 multi-byte sequence when slicing a buffer mid-stream
 * so valid UTF-8 files are not misclassified as GB18030 at the 64KB boundary.
 */
function trimIncompleteUtf8Tail(bytes: Uint8Array, totalFileSize: number): Uint8Array {
  if (bytes.length >= totalFileSize || bytes.length < 4) return bytes;

  let end = bytes.length;
  // Walk back over up to 3 UTF-8 continuation bytes (10xxxxxx)
  let contCount = 0;
  while (end > 0 && contCount < 3 && (bytes[end - 1] & 0xc0) === 0x80) {
    end--;
    contCount++;
  }

  if (end === 0) return bytes;

  const lead = bytes[end - 1];
  let expectedLen = 1;
  if ((lead & 0xe0) === 0xc0) expectedLen = 2;
  else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
  else if ((lead & 0xf8) === 0xf0) expectedLen = 4;

  const actualLen = bytes.length - (end - 1);
  if (expectedLen > 1 && actualLen < expectedLen) {
    return bytes.subarray(0, end - 1);
  }
  return bytes;
}

/**
 * Detect TXT encoding via BOM first, then UTF-8 strict decode on first 64KB,
 * falling back to GB18030 for legacy Chinese encodings.
 */
async function decodeTxtFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (bytes.length === 0) return '';

  // Check BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }

  const sampleRaw = bytes.subarray(0, Math.min(SAMPLE_BYTES, bytes.length));
  const sample = trimIncompleteUtf8Tail(sampleRaw, bytes.length);

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample);
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

/**
 * Strip illegal XML 1.0 control characters and escape XML entities.
 */
function escapeXml(str: string): string {
  return str
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface RawChapter {
  title: string;
  body: string;
}

function splitIntoChapters(normalizedText: string): RawChapter[] {
  const regex = new RegExp(CHAPTER_REGEX.source, CHAPTER_REGEX.flags);
  const matches: Array<{ title: string; index: number; endIndex: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(normalizedText)) !== null) {
    const title = match[1].trim();
    if (title) {
      matches.push({
        title,
        index: match.index,
        endIndex: match.index + match[0].length,
      });
    }
    if (match[0].length === 0) {
      regex.lastIndex++;
    }
  }

  if (matches.length > 0) {
    const chapters: RawChapter[] = [];
    const preamble = normalizedText.slice(0, matches[0].index).trim();
    if (preamble.length > 0) {
      chapters.push({ title: '引言', body: preamble });
    }

    for (let i = 0; i < matches.length; i++) {
      const start = matches[i].endIndex;
      const end = i + 1 < matches.length ? matches[i + 1].index : normalizedText.length;
      const body = normalizedText.slice(start, end).trim();
      chapters.push({
        title: matches[i].title,
        body,
      });
    }
    return chapters;
  }

  // Fallback: split into ~12,000 char sections on paragraph boundaries
  const paragraphs = normalizedText.split(/\n+/);
  const chapters: RawChapter[] = [];
  let buffer: string[] = [];
  let currentChars = 0;
  let partIndex = 1;

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (content.length > 0) {
      chapters.push({
        title: `第 ${partIndex} 节`,
        body: content,
      });
      partIndex++;
    }
    buffer = [];
    currentChars = 0;
  };

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    if (currentChars > 0 && currentChars + trimmed.length > FALLBACK_SECTION_CHARS) {
      flush();
    }

    // Handle an unusually long single paragraph without line breaks
    if (trimmed.length > FALLBACK_SECTION_CHARS * 2) {
      let offset = 0;
      while (offset < trimmed.length) {
        let sliceEnd = Math.min(offset + FALLBACK_SECTION_CHARS, trimmed.length);
        if (sliceEnd < trimmed.length) {
          const boundary = trimmed.lastIndexOf('。', sliceEnd);
          if (boundary > offset + FALLBACK_SECTION_CHARS * 0.5) {
            sliceEnd = boundary + 1;
          }
        }
        buffer.push(trimmed.slice(offset, sliceEnd));
        flush();
        offset = sliceEnd;
      }
      continue;
    }

    buffer.push(trimmed);
    currentChars += trimmed.length + 1;
  }

  flush();

  if (chapters.length === 0) {
    chapters.push({ title: '正文', body: '' });
  }

  return chapters;
}

function buildSectionXhtml(title: string, body: string, sectionIdx: number): string {
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const headingId = `toc-${sectionIdx}`;
  const paragraphsHtml = lines
    .map((line, paraIdx) => `<p data-para-idx="${paraIdx}">${escapeXml(line)}</p>`)
    .join('\n');

  const safeTitle = escapeXml(title);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html>',
    '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8" />',
    `  <title>${safeTitle}</title>`,
    '  <style>',
    '    h1.txt-chapter-title {',
    '      font-size: 1.35em;',
    '      font-weight: 700;',
    '      line-height: 1.4;',
    '      margin: 0.6em 0 1em 0;',
    '      text-indent: 0;',
    '    }',
    '    p[data-para-idx] {',
    '      text-indent: 2em;',
    '      margin-top: 0;',
    '      word-break: break-word;',
    '    }',
    '  </style>',
    '</head>',
    '<body>',
    `  <h1 class="txt-chapter-title" id="${headingId}">${safeTitle}</h1>`,
    paragraphsHtml || '  <p data-para-idx="0">&#160;</p>',
    '</body>',
    '</html>',
  ].join('\n');
}

function inferLanguage(sampleText: string): string {
  const cjkMatches = sampleText.match(/[\u4e00-\u9fff]/g);
  return cjkMatches && cjkMatches.length >= 10 ? 'zh' : 'en';
}

export async function makeTxtBook(file: File): Promise<TxtBook> {
  const rawText = await decodeTxtFile(file);
  const normalizedText = rawText.replace(/\r\n?/g, '\n');
  const chapters = splitIntoChapters(normalizedText);

  const activeUrls = new Map<number, string>();

  const sections: TxtBookSection[] = chapters.map((chapter, index) => {
    const id = `txt-section-${index}.xhtml`;
    const byteSize = Math.max(1, chapter.title.length + chapter.body.length);

    const getXhtml = () => buildSectionXhtml(chapter.title, chapter.body, index);

    return {
      id,
      size: byteSize,
      load: async () => {
        const existing = activeUrls.get(index);
        if (existing) return existing;
        const blob = new Blob([getXhtml()], { type: 'application/xhtml+xml' });
        const url = URL.createObjectURL(blob);
        activeUrls.set(index, url);
        return url;
      },
      unload: () => {
        const url = activeUrls.get(index);
        if (url) {
          URL.revokeObjectURL(url);
          activeUrls.delete(index);
        }
      },
      createDocument: async () => {
        const parser = new DOMParser();
        return parser.parseFromString(getXhtml(), 'application/xhtml+xml');
      },
    };
  });

  const toc: TxtTocItem[] = chapters.map((chapter, index) => ({
    label: chapter.title,
    href: `txt-section-${index}.xhtml#toc-${index}`,
    subitems: null,
  }));

  const sectionIndexMap = new Map<string, number>(
    sections.map((section, index) => [section.id, index])
  );

  const baseTitle = file.name.replace(/\.txt$/i, '') || 'Untitled TXT';

  return {
    sections,
    toc,
    metadata: {
      title: baseTitle,
      author: '',
      language: inferLanguage(normalizedText.slice(0, 2000)),
    },
    dir: 'ltr',
    rendition: { layout: 'reflowable' },
    splitTOCHref: (href: string) => {
      if (!href) return ['', null];
      const hashIdx = href.indexOf('#');
      if (hashIdx === -1) return [href, null];
      return [href.slice(0, hashIdx), href.slice(hashIdx + 1) || null];
    },
    getTOCFragment: (doc: Document, id: string) => {
      if (!id) return doc.body;
      return doc.getElementById(id) ?? doc.body;
    },
    resolveHref: (href: string) => {
      if (!href) return null;
      const [sectionId, fragment] = href.split('#');
      const index = sectionIndexMap.get(sectionId);
      if (index === undefined) return null;
      return {
        index,
        anchor: (doc: Document) => {
          if (fragment) {
            return doc.getElementById(fragment) ?? doc.body;
          }
          return doc.body.firstElementChild ?? doc.body;
        },
      };
    },
    destroy: () => {
      for (const url of activeUrls.values()) {
        URL.revokeObjectURL(url);
      }
      activeUrls.clear();
    },
  };
}
