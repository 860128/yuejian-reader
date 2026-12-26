export type BookFormat = 'epub' | 'pdf' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'txt';

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'none';
export type HighlightStyle = 'highlight' | 'underline' | 'squiggly' | 'thought-only';

export type BookshelfSortTab = 'default' | 'progress' | 'title' | 'category' | 'wordCount' | 'shelves';
export type ProgressBucket = 'unread' | 'started' | 'reading' | 'finished';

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
  // v2.0 WeRead-inspired metadata & reading state
  publisher?: string;
  category?: string;
  wordCount?: number;
  isFinished?: boolean;
  finishedAt?: number;
  readingSeconds?: number;
  rating?: 'recommend' | 'ok' | 'meh';
  review?: string;
  // v2.0.2 archived metadata (when local file is deleted while preserving notes & stats)
  isRemoved?: boolean;
  removedAt?: number;
  fileKept?: boolean;
  contentHash?: string;
  provisional?: boolean;
}

export interface ReadingDailyLog {
  id: string; // `${dateKey}__${bookId}`
  dateKey: string; // YYYY-MM-DD
  yearMonth: string; // YYYY-MM
  year: string; // YYYY
  bookId: string;
  seconds: number;
  updatedAt: number;
}

export interface UserProfile {
  nickname: string;
  avatarText: string;
  joinedAt: number;
  equippedTitle?: string;
}

export type AchievementCategory = 'collection' | 'grind' | 'milestone' | 'manga_notes' | 'feats';

export type AchievementRarity = 'uncommon' | 'rare' | 'epic' | 'legendary' | 'feat';

export interface AchievementEventFlags {
  spreadUsedCount: number;
  zoomUsedCount: number;
  searchUsedCount: number;
  darkModeReadCount: number;
  lanOrWifiUsedCount: number;
  softRemovedCount: number;
  midnightReadDays: number;
  earlyBirdReadDays: number;
  lastMidnightDateKey?: string;
  lastEarlyBirdDateKey?: string;
  weekendReadDays: number;
  lastWeekendDateKey?: string;
  dailyUniqueBooksMax: number;
  dailyOpenedDateKey?: string;
  dailyOpenedBookIds?: string[];
}

export interface AchievementState {
  initialized: boolean;
  unlockedAt: Record<string, number>;
  flags: AchievementEventFlags;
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
  defaultHighlightColor?: Exclude<HighlightColor, 'none'>;
  defaultHighlightStyle?: 'highlight' | 'underline' | 'squiggly';
}

export interface WifiServerInfo {
  running: boolean;
  url: string;
  ip: string;
  port: number;
  uploadedCount: number;
  pairingEnabled?: boolean;
  pairingCode?: string;
  autoStartOnOpen?: boolean;
  idleTimeoutMinutes?: number;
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
  bookId?: string;
  contentHash?: string;
}
