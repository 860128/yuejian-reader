export type BookFormat = 'epub' | 'pdf' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'txt';

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'none';
export type HighlightStyle = 'highlight' | 'underline' | 'squiggly' | 'thought-only';

export interface BookRecord {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  fileSize: number;
  nativePath?: string;
  fileName: string;
  coverDataUrl?: string;
  shelfIds: string[];
  addedAt: number;
  lastReadAt: number;
  progress: number; // 0..1
  lastLocation?: string; // CFI or fraction string
  totalLocations?: number;
  isMangaMode?: boolean;
  mangaRtl?: boolean;
  mangaBleed?: boolean;
  mangaScroll?: boolean;
  notesCount: number;
}

export interface ShelfGroup {
  id: string;
  name: string;
  createdAt: number;
  sortOrder: number;
}

export interface ThoughtReply {
  id: string;
  content: string;
  createdAt: number;
  updatedAt?: number;
}

export interface AnnotationItem {
  id: string;
  bookId: string;
  cfi: string;
  sectionIndex: number;
  pageLabel?: string;
  chapterTitle?: string;
  selectedText: string;
  color: HighlightColor;
  style: HighlightStyle;
  thoughts: ThoughtReply[];
  createdAt: number;
  updatedAt: number;
  isPageComment?: boolean;
}

export interface ReaderSettings {
  theme: 'light' | 'sepia' | 'mist' | 'dark';
  fontSize: number; // px, e.g. 18
  lineHeight: number; // e.g. 1.75
  paragraphSpacing: number; // em, e.g. 0.8
  pageMargin: number; // px, e.g. 20
  fontFamily: 'system' | 'songti' | 'kaiti' | 'hei';
  flow: 'paginated' | 'scrolled';
  pageTurnMode: 'curl' | 'slide' | 'none';
  showQidianBadges: boolean;
  tapParagraphToComment: boolean;
}

export interface WifiServerInfo {
  running: boolean;
  url: string;
  ip: string;
  port: number;
  uploadedCount: number;
}

export interface NativePickedFile {
  fileName: string;
  nativePath: string;
  fileSize: number;
}

export interface BookUploadedEvent {
  fileName: string;
  nativePath: string;
  fileSize: number;
  uploadedAt: number;
}
