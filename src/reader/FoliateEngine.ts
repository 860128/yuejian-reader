import type { BookRecord, HighlightColor, HighlightStyle, ReaderSettings } from '../types/models';
import { makeTxtBook } from '../services/txtBookAdapter';
import { BookSearchHit, extractDocumentHits, findSearchHitRangeInDoc } from '../services/globalSearch';

export interface TocItem {
  label: string;
  href: string;
  id?: number;
  subitems?: TocItem[] | null;
}

export interface SectionSizeMetrics {
  prefixSizes: number[];
  totalSize: number;
  sectionFractions: number[];
}

export interface RelocateInfo {
  fraction: number;
  cfi: string;
  index: number;
  chapterTitle: string;
  pageLabel?: string;
  tocId?: number;
  tocHref?: string;
  sectionTotal?: number;
  locationCurrent?: number;
  locationTotal?: number;
}

export interface SelectionInfo {
  text: string;
  cfi: string;
  sectionIndex: number;
  chapterTitle: string;
  rect: DOMRect;
}

export interface SearchSubitem {
  cfi: string;
  excerpt: string;
}

export interface SearchResultGroup {
  label: string;
  subitems: SearchSubitem[];
}

export interface OverlayerLike {
  readonly element: SVGSVGElement;
  add(
    key: string,
    range: Range | ((root: Node) => Range),
    draw: (rects: DOMRectList | DOMRect[], options?: Record<string, unknown>) => SVGElement,
    options?: Record<string, unknown>
  ): void;
  remove(key: string): void;
  redraw(): void;
  hitTest(point: { x: number; y: number }): [string, Range] | [];
}

export interface OverlayerStatic {
  new (): OverlayerLike;
  highlight(rects: DOMRectList | DOMRect[], options?: Record<string, unknown>): SVGElement;
  underline(rects: DOMRectList | DOMRect[], options?: Record<string, unknown>): SVGElement;
  squiggly(rects: DOMRectList | DOMRect[], options?: Record<string, unknown>): SVGElement;
  strikethrough(rects: DOMRectList | DOMRect[], options?: Record<string, unknown>): SVGElement;
  outline(rects: DOMRectList | DOMRect[], options?: Record<string, unknown>): SVGElement;
}

export interface ScrollEdgeInfo {
  scrolled: boolean;
  atTop: boolean;
  atBottom: boolean;
  hasPrevSection: boolean;
  hasNextSection: boolean;
  prevIndex: number | null;
  nextIndex: number | null;
  remainingPx: number;
}

export interface RendererContent {
  index?: number;
  doc: Document;
  overlayer?: OverlayerLike;
}

export interface FoliateRendererElement extends HTMLElement {
  rtl?: boolean;
  readonly page?: number;
  readonly pages?: number;
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
  getContents(): RendererContent[];
  setStyles?(styles: string | [string, string]): void;
  goTo(target: unknown): Promise<void>;
  prev(distance?: number): Promise<void>;
  next(distance?: number): Promise<void>;
  prevSection?(): Promise<void>;
  prevSectionAtEnd?(): Promise<void>;
  nextSection?(): Promise<void>;
  getScrollEdgeInfo?(): ScrollEdgeInfo;
  expandView?(): void;
  destroy(): void;
}

export interface FoliateViewElement extends HTMLElement {
  book?: {
    toc?: TocItem[];
    sections?: Array<{ id: string | number; size: number; linear?: string; cfi?: string }>;
    dir?: string;
    metadata?: { title?: string; author?: string; language?: string };
    rendition?: { layout?: string };
    destroy?: () => void;
  };
  renderer?: FoliateRendererElement;
  isFixedLayout: boolean;
  lastLocation?: unknown;
  open(book: unknown): Promise<void>;
  close(): void;
  init(opts: { lastLocation?: unknown; showTextStart?: boolean }): Promise<void>;
  resolveNavigation?(target: unknown): { index: number; anchor?: unknown } | undefined;
  getSectionFractions?(): number[];
  goTo(target: unknown): Promise<unknown>;
  goToFraction(frac: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  next(distance?: number): Promise<void>;
  deselect(): void;
  getCFI(index: number, range?: Range | null): string;
  resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range | Element | null };
  addAnnotation(
    annotation: { value: string; color?: HighlightColor; style?: HighlightStyle; id?: string },
    remove?: boolean
  ): Promise<{ index: number; label: string } | undefined>;
  deleteAnnotation(annotation: { value: string }): Promise<unknown>;
  search(opts: { query: string; index?: number }): AsyncGenerator<
    | { progress: number }
    | { label: string; subitems: SearchSubitem[] }
    | { cfi: string; excerpt: string }
    | 'done',
    void,
    unknown
  >;
  clearSearch(): void;
}

export interface FoliateEngineCallbacks {
  onRelocate?: (info: RelocateInfo) => void;
  onSelection?: (info: SelectionInfo | null) => void;
  onDocLoad?: (doc: Document, index: number) => void;
  onTapStage?: (clientX: number, clientY: number) => void;
}

export type DocTapConsumer = (
  doc: Document,
  index: number,
  target: Element,
  hostX: number,
  hostY: number
) => boolean;

interface ThemePalette {
  background: string;
  color: string;
  link: string;
}

const THEME_PALETTES: Record<ReaderSettings['theme'], ThemePalette> = {
  light: {
    background: '#ffffff',
    color: '#1c1c1e',
    link: '#2563eb',
  },
  sepia: {
    background: '#f4ecd8',
    color: '#3b2e1e',
    link: '#8b5a2b',
  },
  mist: {
    background: '#e3ece6',
    color: '#243028',
    link: '#2c6e49',
  },
  dark: {
    background: '#141416',
    color: '#d4d4d8',
    link: '#60a5fa',
  },
};

const FONT_FAMILIES: Record<ReaderSettings['fontFamily'], string> = {
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif',
  songti: '"Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif',
  kaiti: '"Kaiti SC", "STKaiti", "KaiTi", "BiauKai", serif',
  hei: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif',
};

const STYLE_ELEMENT_ID = 'yuejian-reader-style';
const HOST_FILTER_STYLE_ID = 'yuejian-fxl-filter-style';

let foliateModulesPromise: Promise<{ Overlayer: OverlayerStatic }> | null = null;

async function ensureFoliateModules(): Promise<{ Overlayer: OverlayerStatic }> {
  if (!foliateModulesPromise) {
    foliateModulesPromise = (async () => {
      const viewPath = '/foliate-js/view.js';
      const overlayerPath = '/foliate-js/overlayer.js';
      await import(/* @vite-ignore */ viewPath);
      const overlayerMod = (await import(/* @vite-ignore */ overlayerPath)) as {
        Overlayer: OverlayerStatic;
      };
      return { Overlayer: overlayerMod.Overlayer };
    })();
  }
  return foliateModulesPromise;
}

function ensureHostFilterStyle(): void {
  if (document.getElementById(HOST_FILTER_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = HOST_FILTER_STYLE_ID;
  style.textContent = `
    foliate-view[data-fxl-dark="true"]::part(filter) {
      filter: invert(0.9) hue-rotate(180deg);
    }
  `;
  document.head.appendChild(style);
}

export function buildReflowableCss(settings: ReaderSettings): string {
  const palette = THEME_PALETTES[settings.theme] ?? THEME_PALETTES.light;
  const fontFamily = FONT_FAMILIES[settings.fontFamily] ?? FONT_FAMILIES.system;
  const overrideBookFont = settings.fontFamily !== 'system';
  const isDark = settings.theme === 'dark';
  const navBorder = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)';
  const navMuted = isDark ? '#a1a1aa' : '#64748b';
  const navCardBg = isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(15, 23, 42, 0.035)';
  const navCardBgHover = isDark ? 'rgba(96, 165, 250, 0.16)' : 'rgba(37, 99, 235, 0.10)';
  const navArmedBg = isDark ? 'rgba(96, 165, 250, 0.20)' : 'rgba(37, 99, 235, 0.12)';

  return `
    html {
      background-color: ${palette.background} !important;
      color: ${palette.color} !important;
      -webkit-text-size-adjust: 100%;
    }
    ${
      overrideBookFont
        ? ''
        : `:where(body) {
      font-family: ${fontFamily};
    }`
    }
    body {
      background-color: ${palette.background} !important;
      color: ${palette.color} !important;
      ${overrideBookFont ? `font-family: ${fontFamily} !important;` : ''}
      font-size: ${settings.fontSize}px !important;
      line-height: ${settings.lineHeight} !important;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    p, li, blockquote, dd, dt {
      color: inherit !important;
      ${overrideBookFont ? 'font-family: inherit !important;' : ''}
      line-height: ${settings.lineHeight} !important;
    }
    p {
      margin-top: 0 !important;
      margin-bottom: ${settings.paragraphSpacing}em !important;
    }
    a, a:link, a:visited {
      color: ${palette.link} !important;
    }
    img, svg, video {
      max-width: 100% !important;
    }
    .yj-scrolled-chapter-nav {
      display: flex !important;
      flex-direction: column !important;
      align-items: center !important;
      justify-content: center !important;
      gap: 10px !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif !important;
      user-select: none !important;
      -webkit-user-select: none !important;
      box-sizing: border-box !important;
    }
    .yj-scrolled-chapter-top {
      margin: 4px 0 22px !important;
      padding: 6px 0 14px !important;
      border-bottom: 1px dashed ${navBorder} !important;
    }
    .yj-scrolled-chapter-footer {
      margin: 40px 0 56px !important;
      padding: 24px 16px 26px !important;
      border-radius: 16px !important;
      border: 1px solid ${navBorder} !important;
      background: ${navCardBg} !important;
      transition: border-color 180ms ease, background-color 180ms ease !important;
    }
    .yj-scrolled-chapter-nav.is-armed {
      border-color: ${palette.link} !important;
      background: ${navArmedBg} !important;
    }
    .yj-scrolled-divider {
      display: flex !important;
      align-items: center !important;
      gap: 12px !important;
      width: 100% !important;
      max-width: 320px !important;
      font-size: 12px !important;
      line-height: 1.4 !important;
      color: ${navMuted} !important;
    }
    .yj-scrolled-divider::before,
    .yj-scrolled-divider::after {
      content: "" !important;
      flex: 1 !important;
      height: 1px !important;
      background: ${navBorder} !important;
    }
    .yj-scrolled-prev-btn,
    .yj-scrolled-next-btn {
      appearance: none !important;
      -webkit-appearance: none !important;
      font-family: inherit !important;
      cursor: pointer !important;
      border-radius: 999px !important;
      transition: transform 120ms ease, background-color 160ms ease, border-color 160ms ease !important;
    }
    .yj-scrolled-prev-btn {
      padding: 6px 14px !important;
      font-size: 13px !important;
      line-height: 1.4 !important;
      font-weight: 500 !important;
      color: ${navMuted} !important;
      background: ${navCardBg} !important;
      border: 1px solid ${navBorder} !important;
      max-width: 100% !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
      white-space: nowrap !important;
    }
    .yj-scrolled-prev-btn:hover {
      color: ${palette.link} !important;
      border-color: ${palette.link} !important;
      background: ${navCardBgHover} !important;
    }
    .yj-scrolled-next-btn {
      padding: 11px 22px !important;
      font-size: 15px !important;
      line-height: 1.4 !important;
      font-weight: 600 !important;
      color: ${palette.link} !important;
      background: ${navCardBgHover} !important;
      border: 1px solid ${palette.link} !important;
      max-width: 100% !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
      white-space: nowrap !important;
    }
    .yj-scrolled-next-btn:hover {
      transform: translateY(-1px) !important;
      background: ${navArmedBg} !important;
    }
    .yj-scrolled-next-btn.is-finish {
      color: ${palette.color} !important;
      border-color: ${navBorder} !important;
      background: ${navCardBg} !important;
    }
    .yj-scrolled-hint {
      font-size: 12px !important;
      line-height: 1.4 !important;
      color: ${navMuted} !important;
      min-height: 16px !important;
      text-align: center !important;
    }
    .yj-scrolled-chapter-nav.is-armed .yj-scrolled-hint {
      color: ${palette.link} !important;
      font-weight: 600 !important;
    }
  `;
}

export class FoliateEngine {
  #container: HTMLElement | null = null;
  #view: FoliateViewElement | null = null;
  #overlayerClass: OverlayerStatic | null = null;
  #callbacks: FoliateEngineCallbacks;
  #currentSettings: ReaderSettings | null = null;
  #bookRecord: BookRecord | null = null;
  #mangaBleed = false;
  #lastRelocateInfo: RelocateInfo | null = null;
  #docAbortControllers = new Map<Document, AbortController>();
  #tapConsumers = new Set<DocTapConsumer>();
  #hasActiveSelection = false;
  #searchAborted = false;
  #boundListeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];

  constructor(callbacks: FoliateEngineCallbacks = {}) {
    this.#callbacks = callbacks;
  }

  get view(): FoliateViewElement | null {
    return this.#view;
  }

  get Overlayer(): OverlayerStatic | null {
    return this.#overlayerClass;
  }

  setCallbacks(callbacks: FoliateEngineCallbacks): void {
    this.#callbacks = { ...this.#callbacks, ...callbacks };
  }

  registerTapConsumer(consumer: DocTapConsumer): () => void {
    this.#tapConsumers.add(consumer);
    return () => {
      this.#tapConsumers.delete(consumer);
    };
  }

  async mount(container: HTMLElement): Promise<FoliateViewElement> {
    const { Overlayer } = await ensureFoliateModules();
    this.#overlayerClass = Overlayer;
    ensureHostFilterStyle();

    if (this.#view && this.#container === container) {
      return this.#view;
    }

    this.#cleanupViewOnly();
    this.#container = container;

    const view = document.createElement('foliate-view') as FoliateViewElement;
    view.setAttribute('animated', '');
    view.setAttribute('max-column-count', '1');
    Object.assign(view.style, {
      display: 'block',
      width: '100%',
      height: '100%',
      overflow: 'hidden',
      position: 'relative',
    });

    container.appendChild(view);
    this.#view = view;
    this.#attachViewListeners(view);
    return view;
  }

  #addViewListener(view: FoliateViewElement, type: string, handler: EventListener): void {
    view.addEventListener(type, handler);
    this.#boundListeners.push({ target: view, type, handler });
  }

  #attachViewListeners(view: FoliateViewElement): void {
    this.#addViewListener(view, 'relocate', ((e: CustomEvent) => {
      const detail = e.detail ?? {};
      const total = this.getSectionCount();
      const index: number =
        typeof detail.section?.current === 'number'
          ? detail.section.current
          : (view.renderer?.getContents?.()?.[0]?.index ?? 0);

      let fraction = typeof detail.fraction === 'number' ? detail.fraction : NaN;
      if (!Number.isFinite(fraction)) {
        fraction = total > 1 ? index / (total - 1) : 0;
      }
      fraction = Math.max(0, Math.min(1, fraction));

      const chapterTitle: string = detail.tocItem?.label ?? '';
      const pageLabel: string | undefined =
        detail.pageItem?.label ??
        (this.isFixedLayout() && total > 0 ? `${index + 1} / ${total}` : undefined);

      const rawLocTotal = detail.location?.total;
      const rawLocCurrent = detail.location?.current;
      const locationTotal =
        typeof rawLocTotal === 'number' && Number.isFinite(rawLocTotal) && rawLocTotal > 0
          ? Math.floor(rawLocTotal)
          : undefined;
      const locationCurrent =
        typeof rawLocCurrent === 'number' && Number.isFinite(rawLocCurrent) && locationTotal !== undefined
          ? Math.min(
              locationTotal,
              Math.max(1, fraction >= 0.995 ? locationTotal : Math.floor(rawLocCurrent) + 1)
            )
          : undefined;

      const info: RelocateInfo = {
        fraction,
        cfi: typeof detail.cfi === 'string' ? detail.cfi : '',
        index,
        chapterTitle,
        pageLabel,
        tocId: typeof detail.tocItem?.id === 'number' ? detail.tocItem.id : undefined,
        tocHref: typeof detail.tocItem?.href === 'string' ? detail.tocItem.href : undefined,
        sectionTotal: total > 0 ? total : undefined,
        locationCurrent,
        locationTotal,
      };
      this.#lastRelocateInfo = info;
      this.#callbacks.onRelocate?.(info);
    }) as EventListener);

    this.#addViewListener(view, 'load', ((e: CustomEvent) => {
      const { doc, index } = (e.detail ?? {}) as { doc?: Document; index?: number };
      if (!doc || typeof index !== 'number') return;

      this.#injectReaderStyleIntoDoc(doc);
      this.#attachDocListeners(doc, index);
      this.#callbacks.onDocLoad?.(doc, index);
    }) as EventListener);
  }

  #attachDocListeners(doc: Document, index: number): void {
    const prevController = this.#docAbortControllers.get(doc);
    prevController?.abort();

    const controller = new AbortController();
    this.#docAbortControllers.set(doc, controller);
    const { signal } = controller;

    let selectionTimer: ReturnType<typeof setTimeout> | null = null;
    let pointerDownState: {
      x: number;
      y: number;
      t: number;
      button: number;
      hadSelection: boolean;
    } | null = null;

    const emitCurrentSelection = () => {
      const sel = doc.getSelection();
      const text = sel?.toString().trim() ?? '';
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !text) {
        if (this.#hasActiveSelection) {
          this.#hasActiveSelection = false;
          this.#callbacks.onSelection?.(null);
        }
        return;
      }

      const range = sel.getRangeAt(0);
      const rawRect = range.getBoundingClientRect();
      const hostRect = this.toHostRect(doc, rawRect, index);
      const cfi = this.#view ? this.#view.getCFI(index, range) : '';
      const chapterTitle = this.#lastRelocateInfo?.chapterTitle ?? '';

      this.#hasActiveSelection = true;
      this.#callbacks.onSelection?.({
        text,
        cfi,
        sectionIndex: index,
        chapterTitle,
        rect: hostRect,
      });
    };

    const scheduleSelectionCheck = (delayMs: number) => {
      if (selectionTimer !== null) clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        selectionTimer = null;
        emitCurrentSelection();
      }, delayMs);
    };

    doc.addEventListener(
      'selectionchange',
      () => {
        scheduleSelectionCheck(160);
      },
      { signal }
    );

    doc.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        if (!e.isPrimary) {
          pointerDownState = null;
          return;
        }
        const existingText = doc.getSelection()?.toString().trim() ?? '';
        pointerDownState = {
          x: e.clientX,
          y: e.clientY,
          t: e.timeStamp,
          button: e.button,
          hadSelection: existingText.length > 0,
        };
      },
      { signal }
    );

    doc.addEventListener(
      'pointerup',
      (e: PointerEvent) => {
        scheduleSelectionCheck(30);

        if (!pointerDownState || !e.isPrimary || pointerDownState.button !== 0) {
          pointerDownState = null;
          return;
        }

        const dx = Math.abs(e.clientX - pointerDownState.x);
        const dy = Math.abs(e.clientY - pointerDownState.y);
        const dt = e.timeStamp - pointerDownState.t;
        const hadSelection = pointerDownState.hadSelection;
        pointerDownState = null;

        if (dx > 10 || dy > 10 || dt > 450) return;

        // Defer slightly so selectionchange / link click / overlayer hit can settle
        setTimeout(() => {
          if (signal.aborted) return;

          const currentSel = doc.getSelection()?.toString().trim() ?? '';
          if (hadSelection || currentSel.length > 0) return;

          const rawTarget = e.target as Node | null;
          const target =
            rawTarget && typeof rawTarget === 'object'
              ? rawTarget.nodeType === 1
                ? (rawTarget as Element)
                : rawTarget.parentElement
              : null;
          if (target?.closest('a[href], .yj-scrolled-chapter-nav')) return;

          if (!target?.closest('.yj-qidian-badge')) {
            const overlayer = this.#getOverlayerForIndex(index);
            if (overlayer) {
              const [hitValue] = overlayer.hitTest({ x: e.clientX, y: e.clientY });
              if (hitValue && !hitValue.startsWith('foliate-search:')) {
                return;
              }
            }
          }

          const hostPt = this.toHostPoint(doc, e.clientX, e.clientY, index);
          const hostX = hostPt.x;
          const hostY = hostPt.y;

          if (target) {
            for (const consumer of this.#tapConsumers) {
              if (consumer(doc, index, target, hostX, hostY)) {
                return;
              }
            }
          }

          this.#callbacks.onTapStage?.(hostX, hostY);
        }, 40);
      },
      { signal }
    );

    doc.addEventListener(
      'touchend',
      () => {
        scheduleSelectionCheck(60);
      },
      { signal, passive: true }
    );

    doc.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault();
      },
      { signal }
    );

    signal.addEventListener('abort', () => {
      if (selectionTimer !== null) {
        clearTimeout(selectionTimer);
        selectionTimer = null;
      }
    });
  }

  #getOverlayerForIndex(index: number): OverlayerLike | undefined {
    const contents = this.#view?.renderer?.getContents?.() ?? [];
    return contents.find((c) => c.index === index)?.overlayer;
  }

  getIframeOffset(doc: Document, sectionIndex?: number): { left: number; top: number; scaleX: number; scaleY: number } {
    const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
    if (frameEl) {
      const rect = frameEl.getBoundingClientRect();
      const docW = doc.documentElement?.clientWidth || rect.width;
      const docH = doc.documentElement?.clientHeight || rect.height;
      return {
        left: rect.left,
        top: rect.top,
        scaleX: docW > 0 ? rect.width / docW : 1,
        scaleY: docH > 0 ? rect.height / docH : 1,
      };
    }

    // In foliate-fxl (fixed layout), iframe is inside a closed shadow root and CSS-scaled to fit viewport.
    if (this.isFixedLayout() && this.#view) {
      const viewRect = this.#view.getBoundingClientRect();
      const docW = doc.documentElement?.clientWidth || viewRect.width;
      const docH = doc.documentElement?.clientHeight || viewRect.height;
      if (docW > 0 && docH > 0 && viewRect.width > 0 && viewRect.height > 0) {
        const scale = Math.min(viewRect.width / docW, viewRect.height / docH);
        const renderedW = docW * scale;
        const renderedH = docH * scale;
        return {
          left: viewRect.left + (viewRect.width - renderedW) / 2,
          top: viewRect.top + (viewRect.height - renderedH) / 2,
          scaleX: scale,
          scaleY: scale,
        };
      }
    }

    // In foliate-paginator, the iframe is inside a closed shadow root so frameElement is null.
    // Its Overlayer SVG shares the exact same offset/scroll position inside View.#element.
    const contents = this.#view?.renderer?.getContents?.() ?? [];
    const match =
      contents.find((c) => c.doc === doc) ??
      (typeof sectionIndex === 'number'
        ? contents.find((c) => c.index === sectionIndex)
        : contents[0]);

    if (match?.overlayer?.element) {
      const rect = match.overlayer.element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, scaleX: 1, scaleY: 1 };
    }

    const viewRect = this.#view?.getBoundingClientRect();
    return viewRect
      ? { left: viewRect.left, top: viewRect.top, scaleX: 1, scaleY: 1 }
      : { left: 0, top: 0, scaleX: 1, scaleY: 1 };
  }

  toHostPoint(doc: Document, x: number, y: number, sectionIndex?: number): { x: number; y: number } {
    const offset = this.getIframeOffset(doc, sectionIndex);
    return {
      x: offset.left + x * offset.scaleX,
      y: offset.top + y * offset.scaleY,
    };
  }

  toHostRect(doc: Document, rect: DOMRect, sectionIndex?: number): DOMRect {
    const offset = this.getIframeOffset(doc, sectionIndex);
    return new DOMRect(
      offset.left + rect.left * offset.scaleX,
      offset.top + rect.top * offset.scaleY,
      rect.width * offset.scaleX,
      rect.height * offset.scaleY
    );
  }

  async openFile(file: File, bookRecord: BookRecord, settings: ReaderSettings): Promise<void> {
    if (!this.#view) {
      throw new Error('FoliateEngine must be mounted before calling openFile');
    }

    const view = this.#view;
    this.#closeCurrentBook();

    this.#bookRecord = bookRecord;
    this.#currentSettings = settings;
    this.#mangaBleed = Boolean(bookRecord.mangaBleed);
    this.#lastRelocateInfo = null;
    this.#hasActiveSelection = false;

    const isTxt =
      bookRecord.format === 'txt' || file.name.toLowerCase().endsWith('.txt');

    if (isTxt) {
      const txtBook = await makeTxtBook(file);
      await view.open(txtBook);
    } else {
      await view.open(file);
    }

    if (bookRecord.isMangaMode && bookRecord.mangaRtl !== undefined && view.renderer) {
      const rtl = Boolean(bookRecord.mangaRtl);
      view.renderer.rtl = rtl;
      view.renderer.setAttribute('dir', rtl ? 'rtl' : 'ltr');
      if (view.book) {
        view.book.dir = rtl ? 'rtl' : 'ltr';
      }
    }

    this.applySettings(settings, bookRecord.mangaBleed);

    const lastLocation = this.#parseLastLocation(bookRecord.lastLocation);
    await view.init({
      lastLocation,
      showTextStart: lastLocation == null,
    });
  }

  #parseLastLocation(raw?: string): unknown {
    if (!raw || !raw.trim()) return undefined;
    const trimmed = raw.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = parseFloat(trimmed);
      if (Number.isFinite(num) && num >= 0 && num <= 1) {
        return { fraction: num };
      }
    }
    return trimmed;
  }

  applySettings(settings: ReaderSettings, mangaBleed?: boolean): void {
    this.#currentSettings = settings;
    if (mangaBleed !== undefined) {
      this.#mangaBleed = mangaBleed;
    }

    const view = this.#view;
    if (!view) return;

    const fixed = this.isFixedLayout();
    const isPdfDark =
      fixed &&
      settings.theme === 'dark' &&
      this.#bookRecord?.format === 'pdf' &&
      !this.#mangaBleed;

    if (isPdfDark) {
      view.setAttribute('data-fxl-dark', 'true');
    } else {
      view.removeAttribute('data-fxl-dark');
    }

    const renderer = view.renderer;
    if (!renderer) return;

    if (!fixed) {
      renderer.setAttribute('flow', settings.flow);
      renderer.setAttribute('margin', this.#mangaBleed ? '0px' : `${settings.pageMargin}px`);
      renderer.setAttribute('gap', this.#mangaBleed ? '0%' : '6%');
      renderer.setAttribute(
        'max-inline-size',
        this.#mangaBleed ? (settings.flow === 'scrolled' ? '760px' : '1600px') : '720px'
      );
      renderer.setAttribute('max-column-count', '1');
      if (settings.flow === 'paginated' && settings.pageTurnMode === 'slide') {
        renderer.setAttribute('animated', '');
      } else {
        renderer.removeAttribute('animated');
      }
      if (settings.flow === 'paginated' && settings.pageTurnMode !== 'slide') {
        renderer.setAttribute('data-external-touch', 'true');
      } else {
        renderer.removeAttribute('data-external-touch');
      }

      const contents = renderer.getContents?.() ?? [];
      for (const item of contents) {
        if (item.doc) {
          this.#injectReaderStyleIntoDoc(item.doc);
        }
      }
      renderer.setStyles?.('');
      renderer.expandView?.();
    }
  }

  #injectReaderStyleIntoDoc(doc: Document): void {
    if (!this.#currentSettings || this.isFixedLayout()) return;
    const head = doc.head ?? doc.documentElement;
    if (!head) return;

    let styleEl = doc.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.id = STYLE_ELEMENT_ID;
      head.appendChild(styleEl);
    }
    styleEl.textContent = buildReflowableCss(this.#currentSettings);
  }

  async prev(): Promise<void> {
    await this.#view?.prev();
  }

  async next(): Promise<void> {
    await this.#view?.next();
  }

  getScrollEdgeInfo(): ScrollEdgeInfo {
    const renderer = this.#view?.renderer;
    if (!renderer || this.isFixedLayout() || typeof renderer.getScrollEdgeInfo !== 'function') {
      return {
        scrolled: false,
        atTop: false,
        atBottom: false,
        hasPrevSection: false,
        hasNextSection: false,
        prevIndex: null,
        nextIndex: null,
        remainingPx: 0,
      };
    }
    return renderer.getScrollEdgeInfo();
  }

  async nextSection(): Promise<boolean> {
    const renderer = this.#view?.renderer;
    if (renderer && typeof renderer.nextSection === 'function') {
      await renderer.nextSection();
      return true;
    }
    const total = this.getSectionCount();
    const cur = this.#lastRelocateInfo?.index ?? 0;
    if (cur + 1 < total) {
      return this.goTo({ index: cur + 1, anchor: 0 });
    }
    return false;
  }

  async prevSectionAtEnd(): Promise<boolean> {
    const renderer = this.#view?.renderer;
    if (renderer && typeof renderer.prevSectionAtEnd === 'function') {
      await renderer.prevSectionAtEnd();
      return true;
    }
    const cur = this.#lastRelocateInfo?.index ?? 0;
    if (cur > 0) {
      return this.goTo({ index: cur - 1, anchor: 1 });
    }
    return false;
  }

  expandView(): void {
    this.#view?.renderer?.expandView?.();
  }

  getSectionLabel(sectionIndex: number): string {
    const toc = this.getToc();
    const stack: TocItem[] = [...toc];
    while (stack.length > 0) {
      const item = stack.shift()!;
      const resolved = this.resolveTocTarget(item);
      if (resolved && typeof resolved === 'object' && resolved.index === sectionIndex) {
        const clean = item.label.replace(/\s+/g, ' ').trim();
        if (clean) {
          return clean.length > 24 ? `${clean.slice(0, 23)}…` : clean;
        }
      }
      if (item.subitems?.length) {
        stack.unshift(...item.subitems);
      }
    }
    return `第 ${sectionIndex + 1} 章`;
  }

  canTurn(dir: 'next' | 'prev'): boolean {
    const renderer = this.#view?.renderer;
    if (!renderer) return false;
    if (this.isFixedLayout()) {
      const idx = this.#lastRelocateInfo?.index ?? 0;
      const total = this.getSectionCount();
      return dir === 'prev' ? idx > 0 : total === 0 || idx < total - 1;
    }
    return dir === 'prev' ? !renderer.atStart : !renderer.atEnd;
  }

  willCrossSection(dir: 'next' | 'prev'): boolean {
    if (this.isFixedLayout()) return true;
    const renderer = this.#view?.renderer;
    const page = renderer?.page;
    const pages = renderer?.pages;
    if (typeof page !== 'number' || typeof pages !== 'number' || pages <= 2) {
      return true;
    }
    return dir === 'next' ? page >= pages - 2 : page <= 1;
  }

  async goTo(
    target: string | number | { fraction: number } | { index: number; anchor?: number | ((doc: Document) => unknown) }
  ): Promise<boolean> {
    const res = await this.#view?.goTo(target);
    return Boolean(res);
  }

  async goToFraction(frac: number): Promise<void> {
    const clamped = Math.max(0, Math.min(1, frac));
    await this.#view?.goToFraction(clamped);
  }

  private resolveTocTarget(item: TocItem): { index: number; anchor?: unknown } | string | null {
    const view = this.#view;
    if (!view) return null;

    const tryHref = (href?: string): { index: number; anchor?: unknown } | string | null => {
      if (!href) return null;
      const resolved = view.resolveNavigation?.(href);
      if (resolved && typeof resolved.index === 'number' && resolved.index >= 0) {
        return resolved;
      }
      return null;
    };

    const direct = tryHref(item.href);
    if (direct) return direct;

    if (item.subitems?.length) {
      const walk = (subs: TocItem[]): { index: number; anchor?: unknown } | string | null => {
        for (const sub of subs) {
          const hit = tryHref(sub.href);
          if (hit) return hit;
          if (sub.subitems?.length) {
            const nested = walk(sub.subitems);
            if (nested) return nested;
          }
        }
        return null;
      };
      const subTarget = walk(item.subitems);
      if (subTarget) return subTarget;
    }

    return item.href || null;
  }

  resolveTocHrefToSectionIndex(item: TocItem): number {
    const target = this.resolveTocTarget(item);
    if (target && typeof target === 'object' && typeof target.index === 'number') {
      return target.index;
    }
    const flat: TocItem[] = [];
    const walk = (items: TocItem[]) => {
      for (const it of items) {
        flat.push(it);
        if (it.subitems?.length) walk(it.subitems);
      }
    };
    walk(this.getToc());
    return Math.max(0, flat.indexOf(item));
  }

  /** Strictly resolve a TOC item to its spine section index, returning null if unresolved. */
  resolveTocSectionIndex(item: TocItem): number | null {
    const target = this.resolveTocTarget(item);
    if (target && typeof target === 'object' && typeof target.index === 'number' && Number.isFinite(target.index)) {
      const idx = Math.floor(target.index);
      const count = this.getSectionCount();
      if (idx >= 0 && (count <= 0 || idx < count)) {
        return idx;
      }
    }
    return null;
  }

  /** Compute cumulative section byte sizes and foliate section fractions for TOC page mapping. */
  getSectionSizeMetrics(): SectionSizeMetrics {
    const sections = this.#view?.book?.sections ?? [];
    const prefixSizes: number[] = new Array(sections.length);
    let totalSize = 0;
    for (let i = 0; i < sections.length; i++) {
      prefixSizes[i] = totalSize;
      const s = sections[i];
      const sz = s && s.linear !== 'no' && typeof s.size === 'number' && Number.isFinite(s.size) && s.size > 0 ? s.size : 0;
      totalSize += sz;
    }
    const rawFractions = this.#view?.getSectionFractions?.();
    const sectionFractions = Array.isArray(rawFractions) ? rawFractions : [];
    return { prefixSizes, totalSize, sectionFractions };
  }

  async goToTocItem(item: TocItem): Promise<boolean> {
    const target = this.resolveTocTarget(item);
    if (!target) return false;
    const res = await this.#view?.goTo(target);
    return Boolean(res);
  }

  async goToSearchHit(hit: BookSearchHit): Promise<boolean> {
    const view = this.#view;
    if (!view) return false;
    const isFixed = this.isFixedLayout() || this.#bookRecord?.format === 'pdf';
    const target = isFixed
      ? { index: hit.sectionIndex, anchor: 0 }
      : {
          index: hit.sectionIndex,
          anchor: (doc: Document) => findSearchHitRangeInDoc(doc, hit) ?? 0,
        };
    const res = await view.goTo(target);
    return Boolean(res);
  }

  getToc(): TocItem[] {
    return this.#view?.book?.toc ?? [];
  }

  getSectionCount(): number {
    return this.#view?.book?.sections?.length ?? 0;
  }

  isFixedLayout(): boolean {
    return Boolean(this.#view?.isFixedLayout);
  }

  getActiveDocument(): { doc: Document; index: number } | null {
    const contents = this.#view?.renderer?.getContents?.() ?? [];
    const targetIndex = this.#lastRelocateInfo?.index;
    const match =
      (typeof targetIndex === 'number'
        ? contents.find((c) => c.index === targetIndex && c.doc)
        : undefined) ?? contents.find((c) => Boolean(c.doc));
    if (!match?.doc) return null;
    return { doc: match.doc, index: match.index ?? targetIndex ?? 0 };
  }

  clearSelection(): void {
    this.#view?.deselect();
    if (this.#hasActiveSelection) {
      this.#hasActiveSelection = false;
      this.#callbacks.onSelection?.(null);
    }
  }

  async search(
    query: string,
    onProgress?: (progress: number) => void
  ): Promise<SearchResultGroup[]> {
    const view = this.#view;
    const trimmed = query.trim();
    if (!view || !trimmed) return [];

    this.#searchAborted = false;
    const results: SearchResultGroup[] = [];

    for await (const item of view.search({ query: trimmed })) {
      if (this.#searchAborted) break;
      if (item === 'done') break;
      if ('progress' in item) {
        onProgress?.(item.progress);
      } else if ('subitems' in item) {
        results.push({
          label: item.label || '正文',
          subitems: item.subitems,
        });
      }
    }

    return results;
  }

  clearSearch(): void {
    this.#searchAborted = true;
    this.#view?.clearSearch();
  }

  async searchFast(
    query: string,
    onProgress?: (progress: number) => void
  ): Promise<BookSearchHit[]> {
    const view = this.#view;
    const trimmed = query.trim();
    if (!view || !trimmed) return [];

    this.#searchAborted = false;
    const sections = view.book?.sections ?? [];
    const cfiUrl = new URL('/foliate-js/epubcfi.js', window.location.origin).href;
    const cfiMod = (await import(/* @vite-ignore */ cfiUrl)) as {
      fake: { fromIndex: (index: number) => string };
      joinIndir: (base: string, indir: string) => string;
      fromRange: (range: Range) => string;
    };

    const hits: BookSearchHit[] = [];
    const isPdf = this.#bookRecord?.format === 'pdf';
    const toc = this.getToc();
    const flatLabels: string[] = [];
    const walkToc = (items: TocItem[]) => {
      for (const it of items) {
        if (it.label) flatLabels.push(it.label.trim());
        if (it.subitems?.length) walkToc(it.subitems);
      }
    };
    walkToc(toc);

    for (let i = 0; i < sections.length; i++) {
      if (this.#searchAborted) break;
      const sec = sections[i] as {
        cfi?: string;
        createDocument?: () => Promise<Document>;
      };
      if (!sec?.createDocument) continue;

      const doc = await sec.createDocument();
      const chapterTitle = flatLabels[i] || (isPdf ? `第 ${i + 1} 页` : `第 ${i + 1} 节`);
      const secHits = extractDocumentHits(
        doc,
        i,
        trimmed,
        chapterTitle,
        sec.cfi,
        cfiMod,
        isPdf,
        200 - hits.length
      );
      hits.push(...secHits);
      onProgress?.((i + 1) / Math.max(1, sections.length));
      if (hits.length >= 200) break;
    }

    return hits;
  }

  #closeCurrentBook(): void {
    for (const controller of this.#docAbortControllers.values()) {
      controller.abort();
    }
    this.#docAbortControllers.clear();

    if (this.#view) {
      try {
        this.#view.book?.destroy?.();
      } catch {
        // ignore cleanup error
      }
      try {
        this.#view.close();
      } catch {
        // ignore cleanup error
      }
    }
  }

  #cleanupViewOnly(): void {
    this.#closeCurrentBook();
    for (const { target, type, handler } of this.#boundListeners) {
      target.removeEventListener(type, handler);
    }
    this.#boundListeners = [];
    this.#view?.remove();
    this.#view = null;
  }

  destroy(): void {
    this.#searchAborted = true;
    this.#tapConsumers.clear();
    this.#cleanupViewOnly();
    this.#container = null;
  }
}
