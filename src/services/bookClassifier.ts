import { BookFormat, BookRecord, ProgressBucket } from '../types/models';

export const BOOK_CATEGORIES = [
  '文学小说',
  '历史传记',
  '社科哲学',
  '经管商业',
  '心理成长',
  '科幻悬疑',
  '科普技术',
  '漫画绘本',
  'PDF资料',
  '其他',
] as const;

export type BookCategory = (typeof BOOK_CATEGORIES)[number];

interface CategoryRule {
  category: BookCategory;
  cjkKeywords: string[];
  asciiKeywords: string[];
}

const CATEGORY_RULES: CategoryRule[] = [
  {
    category: '漫画绘本',
    cjkKeywords: ['漫画', '绘本', '画册', '连环画', '四格', '插画集', '同人志'],
    asciiKeywords: ['manga', 'comic', 'comics', 'graphic novel', 'webtoon', 'artbook'],
  },
  {
    category: '科幻悬疑',
    cjkKeywords: [
      '科幻',
      '三体',
      '阿西莫夫',
      '洛夫克拉夫特',
      '克苏鲁',
      '推理',
      '悬疑',
      '侦探',
      '东野圭吾',
      '怪谈',
      '惊悚',
      '犯罪',
      '奇幻',
      '赛博朋克',
      '反乌托邦',
      '刘慈欣',
      '阿加莎',
      '福尔摩斯',
      '星际',
      '太空歌剧',
    ],
    asciiKeywords: [
      'sci-fi',
      'science fiction',
      'mystery',
      'thriller',
      'detective',
      'suspense',
      'cyberpunk',
      'lovecraft',
      'cthulhu',
      'horror',
      'crime',
      'fantasy',
    ],
  },
  {
    category: '科普技术',
    cjkKeywords: [
      '编程',
      '算法',
      '人工智能',
      '机器学习',
      '深度学习',
      '物理',
      '数学',
      '科普',
      '计算机',
      '软件工程',
      '架构',
      '数据库',
      '前端',
      '后端',
      '操作系统',
      '量子',
      '天文',
      '生物',
      '化学',
      '图灵',
      '机械工业',
      '电子工业',
      '人民邮电',
      '程序设计',
      '指南',
      '排版',
      '手册',
      '教程',
      '阅见',
    ],
    asciiKeywords: [
      'javascript',
      'typescript',
      'python',
      'java',
      'golang',
      'rust',
      'linux',
      'programming',
      'algorithm',
      'algorithms',
      'artificial intelligence',
      'machine learning',
      'deep learning',
      'physics',
      'mathematics',
      'computer science',
      'software',
      'engineering',
      'science',
    ],
  },
  {
    category: '历史传记',
    cjkKeywords: [
      '历史',
      '传记',
      '史记',
      '明朝',
      '秦汉',
      '唐朝',
      '宋朝',
      '清朝',
      '三国',
      '二战',
      '一战',
      '战时手记',
      '人物传记',
      '人物传',
      '名人传',
      '回忆录',
      '自传',
      '评传',
      '资治通鉴',
      '二十四史',
      '世界史',
      '中国史',
      '近代史',
      '帝国',
      '王朝',
      '战史',
    ],
    asciiKeywords: ['history', 'historical', 'biography', 'autobiography', 'memoir', 'chronicle', 'world war'],
  },
  {
    category: '社科哲学',
    cjkKeywords: [
      '哲学',
      '社会学',
      '政治',
      '法律',
      '人类简史',
      '乌托邦',
      '思想',
      '伦理',
      '逻辑学',
      '美学',
      '宗教',
      '文明',
      '人类学',
      '宪政',
      '法学',
      '尼采',
      '康德',
      '柏拉图',
      '亚里士多德',
      '马克思',
      '福柯',
      '罗素',
      '萨特',
      '叔本华',
      '黑格尔',
    ],
    asciiKeywords: [
      'philosophy',
      'sociology',
      'politics',
      'political',
      'ethics',
      'anthropology',
      'jurisprudence',
      'law',
    ],
  },
  {
    category: '经管商业',
    cjkKeywords: [
      '经济',
      '金融',
      '管理',
      '商业',
      '投资',
      '创业',
      '营销',
      '财务',
      '会计',
      '股票',
      '基金',
      '货币',
      '银行',
      '战略',
      '领导力',
      '职场',
      '商学院',
      '德鲁克',
      '巴菲特',
      '财富',
    ],
    asciiKeywords: [
      'economics',
      'economy',
      'finance',
      'financial',
      'management',
      'business',
      'investing',
      'investment',
      'marketing',
      'startup',
      'entrepreneur',
      'leadership',
    ],
  },
  {
    category: '心理成长',
    cjkKeywords: [
      '心理',
      '情绪',
      '冥想',
      '原生家庭',
      '沟通',
      '认知',
      '治愈',
      '焦虑',
      '抑郁',
      '性格',
      '习惯',
      '自律',
      '成长',
      '亲密关系',
      '荣格',
      '弗洛伊德',
      '阿德勒',
      '非暴力沟通',
      '心流',
    ],
    asciiKeywords: [
      'psychology',
      'mindfulness',
      'meditation',
      'self-help',
      'habit',
      'habits',
      'cognitive',
      'emotional',
      'therapy',
    ],
  },
  {
    category: '文学小说',
    cjkKeywords: [
      '小说',
      '文学',
      '诗集',
      '散文',
      '红玫瑰',
      '莫言',
      '余华',
      '村上春树',
      '老舍',
      '卡夫卡',
      '陀思妥耶夫斯基',
      '马尔克斯',
      '小说集',
      '鲁迅',
      '张爱玲',
      '钱钟书',
      '沈从文',
      '王小波',
      '史铁生',
      '加缪',
      '海明威',
      '博尔赫斯',
      '托尔斯泰',
      '夏目漱石',
      '太宰治',
      '芥川龙之介',
      '随笔',
      '诗歌',
      '戏剧',
      '短篇集',
      '短篇合集',
      '短篇',
      '合集',
      '选集',
      '文集',
      '剧本',
      '话剧',
      '推销员',
      '阿瑟·米勒',
      '杰克·伦敦',
      '柏井寿',
      '食堂',
    ],
    asciiKeywords: ['literature', 'fiction', 'novel', 'poetry', 'poems', 'essay', 'essays', 'classic', 'stories'],
  },
];

const INVALID_AUTHOR_TOKENS = new Set([
  'python-docx',
  'calibre',
  'microsoft word',
  'wps',
  'adobe',
  'pdf 文档',
  '本地导入',
  '本地文本',
  'unknown',
  '未知',
  '未知作者',
  'admin',
  'administrator',
  'user',
  'lenovo',
  'kindle',
]);

const NON_AUTHOR_PAREN_TAGS = /^(完|全本|全集|精校|精排|高清|插图|扫描|文字|mobi|epub|pdf|txt|cbz|azw3|z-lib.*|1lib.*)$/i;

/** Clean Z-Library/domain noise from book filenames and extract trailing parenthesized author if any. */
export function cleanBookFileName(rawName: string): { title: string; authorFromFile?: string } {
  let stem = rawName.replace(/\.[^/.]+$/, '').trim();
  // Strip Z-Library / Anna's Archive / mirror domain suffixes (both complete and truncated)
  stem = stem
    .replace(/\s*[(\[（【][^)\]）】]*(?:z-lib|zlibrary|z-library|1lib|b-ok|annas-archive)[^)\]）】]*[)\]）】]/gi, '')
    .replace(/\s*[(\[（【][^)\]）】]*(?:z-lib|zlibrary|z-library|1lib|b-ok|annas-archive).*$/gi, '')
    .replace(/\s*(?:z-library\.sk|1lib\.sk|z-lib\.sk|z-lib\.org).*$/i, '')
    .replace(/\s*[(\[（【][^)\]）】]*$/u, '')
    .trim();

  let authorFromFile: string | undefined;
  // Strip trailing status tags like [完] or （完） first, then inspect author parentheses
  const work = stem.replace(/\s*[(\[（【]\s*(?:完|全本|全集|精校版?)\s*[)\]）】]\s*$/u, '').trim();
  const parenMatch = /^(.*?)\s*[（(]([^（）()]{2,28})[)）]\s*$/.exec(work);
  if (parenMatch) {
    const baseTitle = parenMatch[1].trim();
    const candidate = parenMatch[2].trim();
    if (baseTitle.length > 0 && candidate.length > 0 && !NON_AUTHOR_PAREN_TAGS.test(candidate)) {
      stem = baseTitle;
      authorFromFile = candidate;
    }
  }

  return {
    title: stem || rawName.replace(/\.[^/.]+$/, '').trim() || '未命名书籍',
    authorFromFile,
  };
}

/** Replace generator tool names or placeholders (python-docx, PDF 文档, etc.) with real author or 未知作者. */
export function sanitizeAuthor(rawAuthor: string | undefined, fallbackAuthorFromFile?: string): string {
  const cleaned = (rawAuthor || '').trim();
  const lower = cleaned.toLowerCase();
  const isInvalid =
    !cleaned ||
    INVALID_AUTHOR_TOKENS.has(lower) ||
    lower.includes('python-docx') ||
    lower.includes('calibre') ||
    lower.startsWith('microsoft ');

  if (!isInvalid) {
    return cleaned;
  }
  const fb = (fallbackAuthorFromFile || '').trim();
  if (fb && !INVALID_AUTHOR_TOKENS.has(fb.toLowerCase())) {
    return fb;
  }
  return '未知作者';
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesRule(corpus: string, rule: CategoryRule): boolean {
  for (const kw of rule.cjkKeywords) {
    if (corpus.includes(kw)) return true;
  }
  for (const kw of rule.asciiKeywords) {
    const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(kw)}([^a-z0-9]|$)`, 'i');
    if (pattern.test(corpus)) return true;
  }
  return false;
}

export function isMangaBook(
  book: Pick<BookRecord, 'format' | 'isMangaMode' | 'category' | 'shelfIds'>,
): boolean {
  return Boolean(
    book.format === 'cbz' ||
      book.isMangaMode ||
      book.category === '漫画绘本' ||
      book.shelfIds?.includes('manga'),
  );
}

export function isLikelyMangaVolume(opts: {
  title?: string;
  fileName?: string;
  format?: BookFormat;
  fileSize?: number;
}): boolean {
  if (!opts.format || opts.format === 'txt' || (opts.fileSize || 0) < 15 * 1024 * 1024) {
    return false;
  }
  const text = `${opts.title || ''} ${opts.fileName || ''}`.trim();
  if (!text) return false;
  return /(?:第\s*\d+\s*[卷册话回集]|(?:^|[\s._《》【】\[\]()\-—])\d{1,3}\s*[卷册话]|vol(?:ume)?\.?\s*0*\d+|\[\s*0*\d{1,3}\s*\]|\bch(?:apter)?\.?\s*0*\d+)/i.test(
    text,
  );
}

export function classifyBook(info: {
  title: string;
  author?: string;
  publisher?: string;
  subject?: string;
  description?: string;
  format?: BookFormat;
  isMangaMode?: boolean;
  fileName?: string;
  fileSize?: number;
}): string {
  if (info.isMangaMode || info.format === 'cbz' || isLikelyMangaVolume(info)) {
    return '漫画绘本';
  }

  const primaryCorpus = [info.title, info.author, info.subject]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toLowerCase();

  if (primaryCorpus) {
    for (const rule of CATEGORY_RULES) {
      if (matchesRule(primaryCorpus, rule)) {
        return rule.category;
      }
    }
  }

  const secondaryCorpus = [info.publisher, info.description]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toLowerCase();

  if (secondaryCorpus) {
    for (const rule of CATEGORY_RULES) {
      if (matchesRule(secondaryCorpus, rule)) {
        return rule.category;
      }
    }
  }

  if (info.format === 'pdf') {
    return 'PDF资料';
  }
  return '其他';
}

export function estimateWordCount(opts: {
  format: BookFormat;
  fileSize: number;
  totalSectionBytes?: number;
  exactTextLength?: number;
  isMangaMode?: boolean;
  category?: string;
}): number {
  if (opts.format === 'cbz' || opts.isMangaMode || opts.category === '漫画绘本') {
    return 0;
  }

  if (typeof opts.exactTextLength === 'number' && Number.isFinite(opts.exactTextLength) && opts.exactTextLength >= 0) {
    return Math.round(opts.exactTextLength);
  }

  if (typeof opts.totalSectionBytes === 'number' && Number.isFinite(opts.totalSectionBytes) && opts.totalSectionBytes > 0) {
    return Math.round(opts.totalSectionBytes * 0.28);
  }

  const size = Math.max(0, opts.fileSize || 0);
  switch (opts.format) {
    case 'txt':
      return Math.round(size * 0.42);
    case 'pdf':
      return Math.round(Math.min(size, 50_000_000) * 0.04);
    case 'epub':
    case 'mobi':
    case 'azw3':
    case 'fb2':
    default:
      return Math.round(size * 0.35);
  }
}

export function formatWordCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 10000) {
    return `${(count / 10000).toFixed(1)}万字`;
  }
  return `${Math.round(count)}字`;
}

export function getProgressBucket(book: BookRecord): ProgressBucket {
  const progress = book.progress ?? 0;
  if (book.isFinished || progress >= 0.98) {
    return 'finished';
  }
  if (progress >= 0.15) {
    return 'reading';
  }
  if (progress > 0) {
    return 'started';
  }
  return 'unread';
}
