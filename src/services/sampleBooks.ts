import JSZip from 'jszip';
import { getAllBooks, saveBook, saveBookBlob, saveAnnotation, addReadingSeconds } from './db';
import { generateTypographyCover } from './bookIngest';
import { AnnotationItem, BookRecord } from '../types/models';

export async function seedSampleBooksIfNeeded(): Promise<void> {
  const seeded = localStorage.getItem('yj_seeded');
  const books = await getAllBooks({ includeRemoved: true });
  if (seeded === '1' || books.length > 0) return;

  try {
    // 1. Guide EPUB
    const guideZip = new JSZip();
    guideZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    guideZip.file(
      'META-INF/container.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
    );

    const guideOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>阅见使用指南与排版示例</dc:title>
    <dc:creator>阅见研发团队</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:identifier id="BookId">urn:uuid:yuejian-guide-001</dc:identifier>
  </metadata>
  <manifest>
    <item id="chapter1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter3" href="chapter3.xhtml" media-type="application/xhtml+xml"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="chapter1"/>
    <itemref idref="chapter2"/>
    <itemref idref="chapter3"/>
  </spine>
</package>`;
    guideZip.file('OEBPS/content.opf', guideOpf);

    const guideNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:yuejian-guide-001"/></head>
  <docTitle><text>阅见使用指南与排版示例</text></docTitle>
  <navMap>
    <navPoint id="np1" playOrder="1"><navLabel><text>第一章：为什么做「阅见」</text></navLabel><content src="chapter1.xhtml"/></navPoint>
    <navPoint id="np2" playOrder="2"><navLabel><text>第二章：局域网 WiFi 传书</text></navLabel><content src="chapter2.xhtml"/></navPoint>
    <navPoint id="np3" playOrder="3"><navLabel><text>第三章：微信读书划线与起点段评体验</text></navLabel><content src="chapter3.xhtml"/></navPoint>
  </navMap>
</ncx>`;
    guideZip.file('OEBPS/toc.ncx', guideNcx);

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第一章：为什么做「阅见」</title></head>
<body>
  <h2>第一章：为什么做「阅见」——突破 500 本书架上限</h2>
  <p id="p1">欢迎使用「阅见 (YueJian)」离线版微信读书 Android 客户端。在日常阅读中，许多喜欢在 Z-Lib 收藏电子书的书友，常常苦恼于主流阅读软件的 500 本书架容量限制，以及繁琐的传书步骤。</p>
  <p id="p2">「阅见」采用完全本地化、隐私至上的 IndexedDB 与原生文件存储架构，不设任何书架上限，支持数千本藏书流畅分组管理，让每一位热爱阅读的朋友重新掌控自己的私人数字图书馆。</p>
</body>
</html>`;
    guideZip.file('OEBPS/chapter1.xhtml', ch1);

    const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第二章：局域网 WiFi 传书</title></head>
<body>
  <h2>第二章：局域网 WiFi 传书与全格式支持</h2>
  <p>「阅见」内置了极速局域网 WiFi 传书服务器。只需在书架点击「WiFi 传书」，手机端便会开启本地 Web 传输通道，并生成局域网访问地址与二维码。</p>
  <p>在电脑浏览器中打开手机显示的网址，即可一次性拖拽几十甚至上百本 EPUB、PDF、MOBI、AZW3、CBZ、TXT 电子书，流式直存手机本地存储，不占微信存储、无需数据线。</p>
</body>
</html>`;
    guideZip.file('OEBPS/chapter2.xhtml', ch2);

    const ch3 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第三章：微信读书划线与起点段评体验</title></head>
<body>
  <h2>第三章：微信读书划线与起点「本章说」段评体验</h2>
  <p id="p3_1">沉浸式阅读不仅需要精美的排版，更离不开随手记录的灵感与批注。「阅见」复刻了微信读书的高亮划线与多色笔记，并独创起点「本章说」式段尾评论气泡。</p>
  <p id="p3_2">长按选中文字即可划线或写想法；有批注的段落末尾会自动显示人数气泡，点击即可展开楼层式评论抽屉并继续追评。所有笔记均可在「笔记」中心统一检索与导出 Markdown。</p>
</body>
</html>`;
    guideZip.file('OEBPS/chapter3.xhtml', ch3);

    const guideBlob = await guideZip.generateAsync({ type: 'blob' });
    const guideCover = await generateTypographyCover('阅见使用指南与排版示例', '阅见研发团队', 'EPUB');
    const guideRecord: BookRecord = {
      id: 'book_sample_guide',
      title: '阅见使用指南与排版示例',
      author: '阅见研发团队',
      format: 'epub',
      fileSize: guideBlob.size,
      fileName: '阅见使用指南与排版示例.epub',
      coverDataUrl: guideCover,
      shelfIds: ['reading'],
      addedAt: Date.now(),
      lastReadAt: Date.now(),
      progress: 0,
      notesCount: 3,
      publisher: '阅见数字出版',
      category: '科普技术',
      wordCount: 2400,
      readingSeconds: 0,
      isFinished: false,
    };
    await saveBook(guideRecord);
    await saveBookBlob(guideRecord.id, guideBlob);

    // Exact valid EPUBCFIs matching chapter1.xhtml#p2 (/6/2!/4/6) and chapter3.xhtml#p3_1 (/6/6!/4/4)
    const ann1: AnnotationItem = {
      id: 'ann_sample_1',
      bookId: 'book_sample_guide',
      cfi: 'epubcfi(/6/2!/4/6,/1:0,/1:42)',
      sectionIndex: 0,
      chapterTitle: '第一章：为什么做「阅见」',
      selectedText: '「阅见」采用完全本地化、隐私至上的 IndexedDB 与原生文件存储架构，不设任何书架上限',
      color: 'yellow',
      style: 'highlight',
      thoughts: [
        {
          id: 't1',
          content: '终于不用担心 500 本书架上限了！几千本 Z-Lib 电子书随便放。',
          createdAt: Date.now() - 3600000,
        },
        {
          id: 't1_2',
          content: '试着点开本段末尾的「💬 2」气泡，还能继续往下盖楼写感想！',
          createdAt: Date.now() - 1800000,
        },
      ],
      createdAt: Date.now() - 3600000,
      updatedAt: Date.now() - 1800000,
    };
    const ann2: AnnotationItem = {
      id: 'ann_sample_2',
      bookId: 'book_sample_guide',
      cfi: 'epubcfi(/6/6!/4/4,/1:0,/1:38)',
      sectionIndex: 2,
      chapterTitle: '第三章：微信读书划线与起点段评体验',
      selectedText: '沉浸式阅读不仅需要精美的排版，更离不开随手记录的灵感与批注。「阅见」复刻了微信读书',
      color: 'blue',
      style: 'squiggly',
      thoughts: [
        {
          id: 't2_1',
          content: '有起点本章说内味了，波浪线和马克笔高亮也都能自由切换。',
          createdAt: Date.now() - 900000,
        },
      ],
      createdAt: Date.now() - 900000,
      updatedAt: Date.now() - 900000,
    };
    await saveAnnotation(ann1);
    await saveAnnotation(ann2);

    // 2. Manga EPUB
    const mangaZip = new JSZip();
    mangaZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    mangaZip.file(
      'META-INF/container.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
    );

    const mangaOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>漫画模式演示画册</dc:title>
    <dc:creator>阅见美术组</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:identifier id="BookId">urn:uuid:yuejian-manga-001</dc:identifier>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="page1" href="page1.xhtml" media-type="application/xhtml+xml"/>
    <item id="page2" href="page2.xhtml" media-type="application/xhtml+xml"/>
    <item id="page3" href="page3.xhtml" media-type="application/xhtml+xml"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  </manifest>
  <spine toc="ncx" page-progression-direction="rtl">
    <itemref idref="page1"/>
    <itemref idref="page2"/>
    <itemref idref="page3"/>
  </spine>
</package>`;
    mangaZip.file('OEBPS/content.opf', mangaOpf);

    const mangaNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:yuejian-manga-001"/></head>
  <docTitle><text>漫画模式演示画册</text></docTitle>
  <navMap>
    <navPoint id="mp1" playOrder="1"><navLabel><text>第 1 页：日漫右翻左演示</text></navLabel><content src="page1.xhtml"/></navPoint>
    <navPoint id="mp2" playOrder="2"><navLabel><text>第 2 页：双指无级缩放</text></navLabel><content src="page2.xhtml"/></navPoint>
    <navPoint id="mp3" playOrder="3"><navLabel><text>第 3 页：去白边沉浸阅读</text></navLabel><content src="page3.xhtml"/></navPoint>
  </navMap>
</ncx>`;
    mangaZip.file('OEBPS/toc.ncx', mangaNcx);

    const makeMangaPage = (pageNum: number, heading: string, sub: string, accent: string) => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>第 ${pageNum} 页</title>
  <meta name="viewport" content="width=800, height=1200"/>
</head>
<body style="margin:0; padding:0; background:#0d0d0f;">
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1200" width="800" height="1200">
    <rect width="800" height="1200" fill="#16161b"/>
    <rect x="36" y="36" width="728" height="360" rx="10" fill="#23232c" stroke="${accent}" stroke-width="4"/>
    <text x="400" y="195" fill="#ffffff" font-size="40" font-family="sans-serif" text-anchor="middle" font-weight="bold">${heading}</text>
    <text x="400" y="255" fill="#a1a1aa" font-size="24" font-family="sans-serif" text-anchor="middle">${sub}</text>
    <rect x="36" y="424" width="350" height="740" rx="10" fill="#1f1f27" stroke="#3f3f46" stroke-width="3"/>
    <rect x="414" y="424" width="350" height="356" rx="10" fill="#1f1f27" stroke="#3f3f46" stroke-width="3"/>
    <rect x="414" y="808" width="350" height="356" rx="10" fill="#1f1f27" stroke="#3f3f46" stroke-width="3"/>
    <circle cx="211" cy="794" r="95" fill="none" stroke="${accent}" stroke-width="3" stroke-dasharray="10 8"/>
    <text x="211" y="805" fill="#e4e4e7" font-size="28" font-family="sans-serif" text-anchor="middle">PAGE ${pageNum}</text>
    <text x="589" y="610" fill="#d4d4d8" font-size="24" font-family="sans-serif" text-anchor="middle">支持 EPUB / PDF / CBZ</text>
    <text x="589" y="995" fill="#d4d4d8" font-size="24" font-family="sans-serif" text-anchor="middle">右下角「本页说」吐槽</text>
  </svg>
</body>
</html>`;

    mangaZip.file('OEBPS/page1.xhtml', makeMangaPage(1, '第 1 页：日漫右翻左模式', '点击屏幕左侧下一页，右侧上一页', '#2080F0'));
    mangaZip.file('OEBPS/page2.xhtml', makeMangaPage(2, '第 2 页：双指无级缩放', '双指捏合 / 双击可放大看清台词细节', '#10B981'));
    mangaZip.file('OEBPS/page3.xhtml', makeMangaPage(3, '第 3 页：全屏去白边', '自动隐藏边距与黑底融合，沉浸读漫画', '#F59E0B'));

    const mangaBlob = await mangaZip.generateAsync({ type: 'blob' });
    const mangaCover = await generateTypographyCover('漫画模式演示画册', '阅见美术组', '漫画');
    const mangaRecord: BookRecord = {
      id: 'book_sample_manga',
      title: '漫画模式演示画册',
      author: '阅见美术组',
      format: 'epub',
      fileSize: mangaBlob.size,
      fileName: '漫画模式演示画册.epub',
      coverDataUrl: mangaCover,
      shelfIds: ['manga'],
      addedAt: Date.now() - 1000,
      lastReadAt: Date.now() - 1000,
      progress: 0,
      isMangaMode: true,
      mangaRtl: true,
      mangaBleed: true,
      notesCount: 1,
      publisher: '阅见美术组',
      category: '漫画绘本',
      wordCount: 0,
      readingSeconds: 0,
      isFinished: false,
    };
    await saveBook(mangaRecord);
    await saveBookBlob(mangaRecord.id, mangaBlob);

    const mangaAnn: AnnotationItem = {
      id: 'ann_sample_manga_1',
      bookId: 'book_sample_manga',
      cfi: '',
      sectionIndex: 0,
      pageLabel: '第 1 页',
      chapterTitle: '第 1 页：日漫右翻左演示',
      selectedText: '[漫画第 1 页画面批注]',
      color: 'none',
      style: 'thought-only',
      isPageComment: true,
      thoughts: [
        {
          id: 'tm1',
          content: 'Z-Lib 下载的图片版 EPUB 和 PDF 漫画都可以开「去白边 + 右翻左」来看！',
          createdAt: Date.now() - 600000,
        },
      ],
      createdAt: Date.now() - 600000,
      updatedAt: Date.now() - 600000,
    };
    await saveAnnotation(mangaAnn);

    const daysAgo = (days: number): Date => {
      const d = new Date();
      d.setDate(d.getDate() - days);
      return d;
    };
    await addReadingSeconds('book_sample_guide', 540, daysAgo(3));
    await addReadingSeconds('book_sample_guide', 720, daysAgo(2));
    await addReadingSeconds('book_sample_manga', 920, daysAgo(1));
    await addReadingSeconds('book_sample_guide', 600, daysAgo(0));

    localStorage.setItem('yj_seeded', '1');
  } catch (e) {
    console.error('Failed to seed sample books:', e);
  }
}
