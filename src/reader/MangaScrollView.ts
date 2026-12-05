export interface FoliateBookLike {
  sections: Array<{
    id?: string | number;
    load: () => Promise<
      | string
      | {
          src: string;
          onZoom?: (opts: { doc: Document; scale: number }) => Promise<void> | void;
        }
    >;
    unload?: () => void;
  }>;
  toc?: Array<{ label?: string; href?: string; subitems?: unknown[] }>;
  dir?: string;
  metadata?: { title?: string };
}

export interface MangaScrollRelocateInfo {
  index: number;
  fraction: number;
  pageLabel: string;
  chapterTitle: string;
}

export interface MangaScrollMountOptions {
  initialIndex?: number;
  bleed?: boolean;
  initialZoom?: number;
  onRelocate?: (info: MangaScrollRelocateInfo) => void;
  onTapCenter?: () => void;
  onZoomChange?: (scale: number) => void;
}

const MIN_MANGA_SCROLL_ZOOM = 0.4;
const MAX_MANGA_SCROLL_ZOOM = 2.5;

/**
 * Computes the layout width for the vertical manga strip column.
 * Narrow screens (<= 860px) remain full-width (100% bleed at 1.0x), while wide
 * desktop screens fit a comfortable single-page reading column by default (~72%
 * of viewport height) instead of stretching edge-to-edge.
 */
export function computeMangaScrollContentWidth(
  containerWidth: number,
  containerHeight: number,
  zoomScale = 1
): number {
  const safeW = Math.max(240, containerWidth || 360);
  const safeH = Math.max(320, containerHeight || 640);
  const clampedScale = Math.max(
    MIN_MANGA_SCROLL_ZOOM,
    Math.min(MAX_MANGA_SCROLL_ZOOM, Number.isFinite(zoomScale) ? zoomScale : 1)
  );
  const baseWidth =
    safeW <= 860
      ? safeW
      : Math.min(safeW - 32, Math.max(520, Math.min(820, Math.round(safeH * 0.72))));
  return Math.max(240, Math.min(Math.round(safeW * MAX_MANGA_SCROLL_ZOOM), Math.round(baseWidth * clampedScale)));
}

type SlotStatus = 'unloaded' | 'loading' | 'loaded';
type SlotKind = 'pdf' | 'image' | 'svg' | 'html';

interface SlotRecord {
  index: number;
  el: HTMLDivElement;
  status: SlotStatus;
  generation: number;
  kind?: SlotKind;
  iframe?: HTMLIFrameElement;
  vw?: number;
  vh?: number;
  onZoom?: (opts: { doc: Document; scale: number }) => Promise<void> | void;
}

interface TapCandidate {
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
}

const OBSERVER_ROOT_MARGIN = '1400px 0px 1400px 0px';
const UNLOAD_DISTANCE_PAGES = 6;
const TAP_MAX_MOVE_PX = 10;
const TAP_MAX_DURATION_MS = 320;
const INJECTED_STYLE_ID = 'yj-manga-scroll-style';
const SUBCASE3_IMG_WAIT_MS = 400;

function createIframeElement(): HTMLIFrameElement {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts');
  iframe.setAttribute('scrolling', 'no');
  iframe.style.width = '100%';
  iframe.style.border = '0';
  iframe.style.display = 'block';
  iframe.style.pointerEvents = 'none';
  iframe.style.overflow = 'hidden';
  return iframe;
}

function createPlaceholder(index: number, text?: string): HTMLDivElement {
  const placeholder = document.createElement('div');
  placeholder.className = 'yj-manga-page-placeholder';
  placeholder.textContent = text ?? `第 ${index + 1} 页加载中…`;
  return placeholder;
}

function parseViewportDimensions(doc: Document): { vw: number; vh: number } | null {
  const meta = doc.querySelector('meta[name="viewport"]');
  const content = meta?.getAttribute('content') ?? '';
  if (!content) return null;

  const widthMatch = content.match(/width\s*=\s*([0-9]+(?:\.[0-9]+)?)/i);
  const heightMatch = content.match(/height\s*=\s*([0-9]+(?:\.[0-9]+)?)/i);
  const vw = widthMatch ? Number(widthMatch[1]) : NaN;
  const vh = heightMatch ? Number(heightMatch[1]) : NaN;

  if (Number.isFinite(vw) && vw > 0 && Number.isFinite(vh) && vh > 0) {
    return { vw, vh };
  }
  return null;
}

function parseSvgDimensions(svg: SVGElement, doc: Document): { vw: number; vh: number } {
  const viewBox = svg.getAttribute('viewBox');
  if (viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && parts[2] > 0 && Number.isFinite(parts[3]) && parts[3] > 0) {
      return { vw: parts[2], vh: parts[3] };
    }
  }

  const fromMeta = parseViewportDimensions(doc);
  if (fromMeta) return fromMeta;

  const attrW = Number(svg.getAttribute('width'));
  const attrH = Number(svg.getAttribute('height'));
  if (Number.isFinite(attrW) && attrW > 0 && Number.isFinite(attrH) && attrH > 0) {
    return { vw: attrW, vh: attrH };
  }

  return { vw: 800, vh: 1136 };
}

function injectOrUpdateStyle(doc: Document, cssText: string): void {
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return;

  let styleEl = doc.getElementById(INJECTED_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = INJECTED_STYLE_ID;
    parent.appendChild(styleEl);
  }
  styleEl.textContent = cssText;
}

function buildHtmlScrollCss(bleed: boolean): string {
  return (
    `html,body{margin:0!important;padding:${bleed ? '0' : '8px'}!important;` +
    `background:#0d0d0f!important;color:#e4e4e7!important;box-sizing:border-box!important;}` +
    `img{max-width:100%!important;width:100%!important;height:auto!important;display:block!important;margin:0 auto!important;}`
  );
}

const SVG_SCROLL_CSS =
  'html,body,body>div{margin:0!important;padding:0!important;width:100%!important;height:100%!important;' +
  'overflow:hidden!important;background:#0d0d0f!important;}' +
  'svg{width:100%!important;height:100%!important;display:block!important;}';

function waitForIframeLoad(iframe: HTMLIFrameElement, src: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const cleanup = (): void => {
      iframe.removeEventListener('load', onLoad);
      iframe.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };

    const onLoad = (): void => {
      cleanup();
      resolve();
    };

    const onError = (): void => {
      cleanup();
      reject(new Error('Failed to load iframe section'));
    };

    const onAbort = (): void => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    iframe.addEventListener('load', onLoad, { once: true });
    iframe.addEventListener('error', onError, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
    iframe.src = src;
  });
}

async function waitForImageReady(img: HTMLImageElement, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;

  if (!img.complete) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        img.removeEventListener('load', done);
        img.removeEventListener('error', done);
        signal.removeEventListener('abort', done);
        resolve();
      };
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
      signal.addEventListener('abort', done, { once: true });
    });
  }

  if (signal.aborted) return;

  if (typeof img.decode === 'function') {
    try {
      await img.decode();
    } catch {
      // Some SVGs or already-decoded/broken images reject decode(); ignore gracefully.
    }
  }
}

async function waitForDocImages(doc: Document, timeoutMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const pending = Array.from(doc.images).filter((img) => !img.complete);
  if (pending.length === 0) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let remaining = pending.length;

    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      for (const img of pending) {
        img.removeEventListener('load', onOneDone);
        img.removeEventListener('error', onOneDone);
      }
      resolve();
    };

    const onOneDone = (): void => {
      remaining -= 1;
      if (remaining <= 0) finish();
    };

    const timer = setTimeout(finish, timeoutMs);
    signal.addEventListener('abort', finish, { once: true });
    for (const img of pending) {
      img.addEventListener('load', onOneDone, { once: true });
      img.addEventListener('error', onOneDone, { once: true });
    }
  });
}

function normalizeHref(href: string): string {
  const withoutHash = href.split('#')[0] ?? href;
  try {
    return decodeURI(withoutHash).replace(/^\/+/, '');
  } catch {
    return withoutHash.replace(/^\/+/, '');
  }
}

function buildChapterTitleMap(book: FoliateBookLike): string[] {
  const count = book.sections.length;
  const titles = new Array<string>(count).fill('');
  if (count === 0 || !book.toc?.length) return titles;

  interface FlatTocEntry {
    label: string;
    href: string;
  }

  const flatToc: FlatTocEntry[] = [];
  const walk = (items: unknown[]): void => {
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as { label?: string; href?: string; subitems?: unknown[] };
      if (typeof item.label === 'string' && typeof item.href === 'string') {
        flatToc.push({ label: item.label.trim(), href: normalizeHref(item.href) });
      }
      if (Array.isArray(item.subitems) && item.subitems.length > 0) {
        walk(item.subitems);
      }
    }
  };
  walk(book.toc);

  if (flatToc.length === 0) return titles;

  const sectionIds = book.sections.map((s) => (s.id !== undefined ? normalizeHref(String(s.id)) : ''));

  for (const entry of flatToc) {
    if (!entry.href || !entry.label) continue;
    const matchIndex = sectionIds.findIndex(
      (sid) => sid !== '' && (sid === entry.href || sid.endsWith('/' + entry.href) || entry.href.endsWith('/' + sid))
    );
    if (matchIndex >= 0 && !titles[matchIndex]) {
      titles[matchIndex] = entry.label;
    }
  }

  let lastTitle = '';
  for (let i = 0; i < count; i++) {
    if (titles[i]) {
      lastTitle = titles[i];
    } else if (lastTitle) {
      titles[i] = lastTitle;
    }
  }

  return titles;
}

/**
 * Vertical continuous manga / fixed-layout scroll renderer ("条漫模式").
 * Virtualizes slot mounting and unloading via IntersectionObserver and preserves
 * scroll position across dynamic height adjustments.
 */
export class MangaScrollView {
  #container: HTMLElement | null = null;
  #scrollEl: HTMLDivElement | null = null;
  #trackEl: HTMLDivElement | null = null;
  #book: FoliateBookLike | null = null;
  #opts: MangaScrollMountOptions = {};
  #bleed = false;
  #zoomScale = 1;

  #slots: SlotRecord[] = [];
  #chapterTitles: string[] = [];
  #intersectingIndices = new Set<number>();

  #observer: IntersectionObserver | null = null;
  #resizeObserver: ResizeObserver | null = null;
  #abortController: AbortController | null = null;

  #activeIndex = 0;
  #lastEmittedIndex = -1;
  #lastEmittedFraction = -1;
  #scrollRafId: number | null = null;
  #resizeRafId: number | null = null;
  #lastWidth = 0;
  #lastHeight = 0;
  #estimatedHeight = 520;
  #mountToken = 0;
  #destroyed = false;
  #tapCandidate: TapCandidate | null = null;

  #getContentWidth(): number {
    const cw = this.#scrollEl?.clientWidth || this.#container?.clientWidth || this.#lastWidth || 360;
    const ch = this.#scrollEl?.clientHeight || this.#container?.clientHeight || this.#lastHeight || 640;
    return computeMangaScrollContentWidth(cw, ch, this.#zoomScale);
  }

  getZoomScale(): number {
    return this.#zoomScale;
  }

  setZoomScale(nextScale: number): number {
    const clamped = Math.max(
      MIN_MANGA_SCROLL_ZOOM,
      Math.min(MAX_MANGA_SCROLL_ZOOM, Number.isFinite(nextScale) ? nextScale : 1)
    );
    const snapped = Math.abs(clamped - 1) < 0.03 ? 1 : clamped;
    if (Math.abs(snapped - this.#zoomScale) < 0.001) {
      return this.#zoomScale;
    }

    const scrollEl = this.#scrollEl;
    const anchorIdx = this.#findActiveIndexAtScroll();
    const anchorSlot = this.#slots[anchorIdx];
    const oldAnchorHeight = anchorSlot
      ? Math.max(1, anchorSlot.el.getBoundingClientRect().height || anchorSlot.el.offsetHeight)
      : 1;
    const offsetRatio =
      anchorSlot && scrollEl
        ? Math.max(0, Math.min(1, (scrollEl.scrollTop - anchorSlot.el.offsetTop) / oldAnchorHeight))
        : 0;

    this.#zoomScale = snapped;
    if (scrollEl && this.#trackEl) {
      const cw = scrollEl.clientWidth || this.#container?.clientWidth || 360;
      const ch = scrollEl.clientHeight || this.#container?.clientHeight || 640;
      this.#trackEl.style.width = `${computeMangaScrollContentWidth(cw, ch, snapped)}px`;
      this.#handleContainerResize(cw, ch, true);
      if (anchorSlot) {
        const newAnchorHeight = Math.max(
          1,
          anchorSlot.el.getBoundingClientRect().height || anchorSlot.el.offsetHeight
        );
        scrollEl.scrollTop = Math.max(0, anchorSlot.el.offsetTop + offsetRatio * newAnchorHeight);
      }
    }

    this.#opts.onZoomChange?.(this.#zoomScale);
    return this.#zoomScale;
  }

  zoomBy(delta: number): number {
    return this.setZoomScale(this.#zoomScale + delta);
  }

  resetZoom(): number {
    return this.setZoomScale(1);
  }

  async mount(container: HTMLElement, book: FoliateBookLike, opts: MangaScrollMountOptions = {}): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#mountToken;

    this.#container = container;
    this.#book = book;
    this.#opts = opts;
    this.#bleed = Boolean(opts.bleed);
    const initZoom =
      typeof opts.initialZoom === 'number' && Number.isFinite(opts.initialZoom)
        ? Math.max(MIN_MANGA_SCROLL_ZOOM, Math.min(MAX_MANGA_SCROLL_ZOOM, opts.initialZoom))
        : 1;
    this.#zoomScale = Math.abs(initZoom - 1) < 0.03 ? 1 : initZoom;

    const abortController = new AbortController();
    this.#abortController = abortController;

    const scrollEl = document.createElement('div');
    scrollEl.className = 'yj-manga-scroll-container';
    scrollEl.style.position = 'relative';
    scrollEl.style.overflowAnchor = 'none';
    this.#scrollEl = scrollEl;

    const cw = container.clientWidth || 360;
    const ch = container.clientHeight || 640;
    const contentWidth = computeMangaScrollContentWidth(cw, ch, this.#zoomScale);
    const estHeight = Math.round(contentWidth * 1.42) || 520;
    this.#estimatedHeight = estHeight;
    this.#lastWidth = cw;
    this.#lastHeight = ch;
    this.#chapterTitles = buildChapterTitleMap(book);

    const trackEl = document.createElement('div');
    trackEl.className = 'yj-manga-scroll-track';
    trackEl.style.width = `${contentWidth}px`;
    this.#trackEl = trackEl;

    const sections = book.sections ?? [];
    const fragment = document.createDocumentFragment();
    this.#slots = sections.map((_, i) => {
      const slotEl = document.createElement('div');
      slotEl.className = 'yj-manga-page-slot';
      slotEl.dataset.index = String(i);
      slotEl.style.minHeight = `${estHeight}px`;
      slotEl.appendChild(createPlaceholder(i));
      fragment.appendChild(slotEl);
      return {
        index: i,
        el: slotEl,
        status: 'unloaded',
        generation: 0,
      };
    });

    trackEl.appendChild(fragment);
    scrollEl.appendChild(trackEl);
    container.replaceChildren(scrollEl);

    if (sections.length === 0) {
      this.#activeIndex = 0;
      this.#emitRelocate(0);
      return;
    }

    const initialIndex = Math.max(0, Math.min(sections.length - 1, Math.round(opts.initialIndex ?? 0)));
    this.#activeIndex = initialIndex;
    if (initialIndex > 0) {
      scrollEl.scrollTop = this.#slots[initialIndex].el.offsetTop;
    }

    this.#attachEventListeners(scrollEl, abortController.signal);
    this.#setupIntersectionObserver(scrollEl);
    this.#setupResizeObserver(scrollEl);

    this.#emitRelocate(initialIndex);

    await this.#mountSlot(initialIndex);
    if (this.#destroyed || token !== this.#mountToken) return;

    // Re-align scrollTop after the initial page settles in case container layout shifted.
    if (initialIndex > 0 && Math.abs(scrollEl.scrollTop - this.#slots[initialIndex].el.offsetTop) > 2) {
      const targetSlot = this.#slots[initialIndex];
      if (targetSlot && this.#lastEmittedIndex === initialIndex) {
        scrollEl.scrollTop = targetSlot.el.offsetTop;
      }
    }
  }

  goTo(index: number): void {
    if (this.#destroyed || !this.#scrollEl || this.#slots.length === 0) return;

    const target = Math.max(0, Math.min(this.#slots.length - 1, Math.round(index)));
    const slot = this.#slots[target];
    this.#activeIndex = target;
    this.#scrollEl.scrollTop = slot.el.offsetTop;
    this.#emitRelocate(target);
    this.#unloadDistantSlots(target);
    void this.#mountSlot(target);
  }

  goToFraction(frac: number): void {
    if (this.#destroyed || !this.#scrollEl || this.#slots.length === 0) return;

    const clamped = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
    const maxScroll = Math.max(0, this.#scrollEl.scrollHeight - this.#scrollEl.clientHeight);
    this.#scrollEl.scrollTop = clamped * maxScroll;
    this.#handleScrollFrame();
  }

  scrollNext(): void {
    if (this.#destroyed || !this.#scrollEl) return;
    const step = Math.max(120, Math.round(this.#scrollEl.clientHeight * 0.85));
    this.#scrollEl.scrollBy({ top: step, behavior: 'smooth' });
  }

  scrollPrev(): void {
    if (this.#destroyed || !this.#scrollEl) return;
    const step = Math.max(120, Math.round(this.#scrollEl.clientHeight * 0.85));
    this.#scrollEl.scrollBy({ top: -step, behavior: 'smooth' });
  }

  getCurrentIndex(): number {
    return this.#activeIndex;
  }

  setBleed(bleed: boolean): void {
    this.#bleed = bleed;
    if (this.#destroyed || !this.#scrollEl) return;

    const css = buildHtmlScrollCss(bleed);
    for (const slot of this.#slots) {
      if (slot.status !== 'loaded' || slot.kind !== 'html' || !slot.iframe) continue;
      const doc = slot.iframe.contentDocument;
      if (!doc) continue;
      const oldHeight = slot.el.getBoundingClientRect().height || slot.el.offsetHeight;
      injectOrUpdateStyle(doc, css);
      const measured = Math.max(
        120,
        Math.ceil(doc.documentElement?.scrollHeight || doc.body?.scrollHeight || this.#estimatedHeight)
      );
      slot.iframe.style.height = `${measured}px`;
      this.#setSlotHeightPreservingScroll(slot, oldHeight, measured);
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#mountToken += 1;

    if (this.#scrollRafId !== null) {
      cancelAnimationFrame(this.#scrollRafId);
      this.#scrollRafId = null;
    }
    if (this.#resizeRafId !== null) {
      cancelAnimationFrame(this.#resizeRafId);
      this.#resizeRafId = null;
    }

    this.#abortController?.abort();
    this.#abortController = null;

    this.#observer?.disconnect();
    this.#observer = null;

    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;

    for (const slot of this.#slots) {
      slot.generation += 1;
      if (slot.iframe) {
        slot.iframe.src = 'about:blank';
        slot.iframe = undefined;
      }
      if (slot.status === 'loaded') {
        try {
          this.#book?.sections[slot.index]?.unload?.();
        } catch {
          // Ignore unload errors on teardown.
        }
      }
      slot.status = 'unloaded';
      slot.el.replaceChildren();
    }

    this.#scrollEl?.remove();
    this.#scrollEl = null;
    this.#trackEl = null;
    this.#container = null;
    this.#book = null;
    this.#slots = [];
    this.#chapterTitles = [];
    this.#intersectingIndices.clear();
    this.#tapCandidate = null;
    this.#activeIndex = 0;
    this.#lastEmittedIndex = -1;
    this.#lastEmittedFraction = -1;
    this.#lastWidth = 0;
    this.#lastHeight = 0;
  }

  #attachEventListeners(scrollEl: HTMLDivElement, signal: AbortSignal): void {
    scrollEl.addEventListener(
      'scroll',
      () => {
        if (this.#destroyed || this.#scrollRafId !== null) return;
        this.#scrollRafId = requestAnimationFrame(() => {
          this.#scrollRafId = null;
          if (!this.#destroyed) {
            this.#handleScrollFrame();
          }
        });
      },
      { passive: true, signal }
    );

    scrollEl.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if (this.#tapCandidate !== null) {
          // Multi-touch gesture; cancel single-tap recognition.
          this.#tapCandidate = null;
          return;
        }
        this.#tapCandidate = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startTime: performance.now(),
        };
      },
      { passive: true, signal }
    );

    scrollEl.addEventListener(
      'pointerup',
      (e: PointerEvent) => {
        const candidate = this.#tapCandidate;
        this.#tapCandidate = null;
        if (!candidate || candidate.pointerId !== e.pointerId || e.defaultPrevented) return;

        const dist = Math.hypot(e.clientX - candidate.startX, e.clientY - candidate.startY);
        const duration = performance.now() - candidate.startTime;
        if (dist >= TAP_MAX_MOVE_PX || duration >= TAP_MAX_DURATION_MS) return;

        const rect = scrollEl.getBoundingClientRect();
        if (rect.height <= 0) return;
        const ratioY = (e.clientY - rect.top) / rect.height;

        if (ratioY < 0.22) {
          this.scrollPrev();
        } else if (ratioY > 0.78) {
          this.scrollNext();
        } else {
          this.#opts.onTapCenter?.();
        }
      },
      { passive: true, signal }
    );

    const cancelTap = (): void => {
      this.#tapCandidate = null;
    };
    scrollEl.addEventListener('pointercancel', cancelTap, { passive: true, signal });
  }

  #setupIntersectionObserver(scrollEl: HTMLDivElement): void {
    this.#observer = new IntersectionObserver(
      (entries) => {
        if (this.#destroyed) return;
        for (const entry of entries) {
          const idx = Number((entry.target as HTMLElement).dataset.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= this.#slots.length) continue;

          if (entry.isIntersecting) {
            this.#intersectingIndices.add(idx);
            void this.#mountSlot(idx);
          } else {
            this.#intersectingIndices.delete(idx);
          }
        }
      },
      {
        root: scrollEl,
        rootMargin: OBSERVER_ROOT_MARGIN,
        threshold: 0,
      }
    );

    for (const slot of this.#slots) {
      this.#observer.observe(slot.el);
    }
  }

  #setupResizeObserver(scrollEl: HTMLDivElement): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.#resizeObserver = new ResizeObserver(() => {
      if (this.#destroyed || this.#resizeRafId !== null) return;
      this.#resizeRafId = requestAnimationFrame(() => {
        this.#resizeRafId = null;
        if (this.#destroyed || !this.#scrollEl) return;
        const width = this.#scrollEl.clientWidth;
        const height = this.#scrollEl.clientHeight;
        if (
          width <= 0 ||
          (Math.abs(width - this.#lastWidth) <= 2 && Math.abs(height - this.#lastHeight) <= 2)
        ) {
          return;
        }
        this.#lastWidth = width;
        this.#lastHeight = height;
        this.#handleContainerResize(width, height);
      });
    });
    this.#resizeObserver.observe(scrollEl);
  }

  #handleContainerResize(width: number, height = this.#lastHeight, preserveViaAnchor = false): void {
    const contentWidth = computeMangaScrollContentWidth(width, height, this.#zoomScale);
    if (this.#trackEl) {
      this.#trackEl.style.width = `${contentWidth}px`;
    }
    const newEst = Math.round(contentWidth * 1.42) || 520;
    this.#estimatedHeight = newEst;

    for (const slot of this.#slots) {
      if (slot.status === 'unloaded') {
        slot.el.style.minHeight = `${newEst}px`;
        continue;
      }
      if (slot.status !== 'loaded') continue;

      if (slot.kind === 'image') {
        const oldH = slot.el.getBoundingClientRect().height || slot.el.offsetHeight;
        const ratio = slot.vw && slot.vh && slot.vw > 0 ? slot.vh / slot.vw : 1.42;
        const nextH = Math.max(1, Math.round(contentWidth * ratio));
        if (preserveViaAnchor) {
          slot.el.style.minHeight = `${nextH}px`;
        } else {
          this.#setSlotHeightPreservingScroll(slot, oldH, nextH);
        }
      } else if (slot.kind === 'svg' && slot.iframe && slot.vw && slot.vh) {
        const oldH = slot.el.getBoundingClientRect().height || slot.el.offsetHeight;
        const nextH = Math.max(1, Math.round(contentWidth * (slot.vh / slot.vw)));
        slot.iframe.style.height = `${nextH}px`;
        if (preserveViaAnchor) {
          slot.el.style.minHeight = `${nextH}px`;
        } else {
          this.#setSlotHeightPreservingScroll(slot, oldH, nextH);
        }
      } else if (slot.kind === 'pdf' && slot.iframe && slot.vw && slot.vh) {
        const oldH = slot.el.getBoundingClientRect().height || slot.el.offsetHeight;
        const scale = Math.max(0.2, contentWidth / slot.vw);
        const nextH = Math.max(1, Math.round(slot.vh * scale));
        slot.iframe.style.height = `${nextH}px`;
        if (preserveViaAnchor) {
          slot.el.style.minHeight = `${nextH}px`;
        } else {
          this.#setSlotHeightPreservingScroll(slot, oldH, nextH);
        }
        const doc = slot.iframe.contentDocument;
        if (doc && slot.onZoom) {
          void Promise.resolve(slot.onZoom({ doc, scale })).catch(() => {});
        }
      } else if (slot.kind === 'html' && slot.iframe?.contentDocument) {
        const doc = slot.iframe.contentDocument;
        const oldH = slot.el.getBoundingClientRect().height || slot.el.offsetHeight;
        const measured = Math.max(
          120,
          Math.ceil(doc.documentElement?.scrollHeight || doc.body?.scrollHeight || newEst)
        );
        slot.iframe.style.height = `${measured}px`;
        if (preserveViaAnchor) {
          slot.el.style.minHeight = `${measured}px`;
        } else {
          this.#setSlotHeightPreservingScroll(slot, oldH, measured);
        }
      }
    }
  }

  #findActiveIndexAtScroll(): number {
    const scrollEl = this.#scrollEl;
    const slots = this.#slots;
    if (!scrollEl || slots.length === 0) return 0;

    const targetY = scrollEl.scrollTop + scrollEl.clientHeight * 0.35;
    let lo = 0;
    let hi = slots.length - 1;
    let best = 0;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const el = slots[mid].el;
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;

      if (targetY < top) {
        hi = mid - 1;
      } else if (targetY >= bottom) {
        best = mid;
        lo = mid + 1;
      } else {
        return mid;
      }
    }

    return Math.max(0, Math.min(slots.length - 1, best));
  }

  #handleScrollFrame(): void {
    const scrollEl = this.#scrollEl;
    if (!scrollEl || this.#slots.length === 0) return;

    const index = this.#findActiveIndexAtScroll();
    const fraction = this.#computeFraction(index);

    const indexChanged = index !== this.#activeIndex;
    const fractionChanged = Math.abs(fraction - this.#lastEmittedFraction) >= 0.005;

    if (indexChanged) {
      this.#activeIndex = index;
      this.#unloadDistantSlots(index);
    }

    if (indexChanged || fractionChanged) {
      this.#emitRelocate(index, fraction);
    }
  }

  #computeFraction(index: number): number {
    const scrollEl = this.#scrollEl;
    const total = this.#slots.length;
    if (!scrollEl || total === 0) return 0;

    const maxScroll = scrollEl.scrollHeight - scrollEl.clientHeight;
    if (maxScroll > 0) {
      return Math.max(0, Math.min(1, scrollEl.scrollTop / maxScroll));
    }
    return total > 1 ? Math.max(0, Math.min(1, index / (total - 1))) : 0;
  }

  #emitRelocate(index: number, explicitFraction?: number): void {
    const total = this.#slots.length;
    const safeIndex = total > 0 ? Math.max(0, Math.min(total - 1, index)) : 0;
    const fraction = explicitFraction ?? this.#computeFraction(safeIndex);

    this.#lastEmittedIndex = safeIndex;
    this.#lastEmittedFraction = fraction;

    const pageLabel = total > 0 ? `${safeIndex + 1} / ${total}` : '0 / 0';
    const chapterTitle = this.#chapterTitles[safeIndex] ?? '';

    this.#opts.onRelocate?.({
      index: safeIndex,
      fraction,
      pageLabel,
      chapterTitle,
    });
  }

  #setSlotHeightPreservingScroll(slot: SlotRecord, oldHeight: number, newHeight: number): void {
    const rounded = Math.max(1, Math.round(newHeight));
    const scrollEl = this.#scrollEl;
    const prevTop = slot.el.offsetTop;
    const wasAboveViewport =
      scrollEl !== null && slot.index < this.#activeIndex && prevTop + oldHeight <= scrollEl.scrollTop + 4;

    slot.el.style.minHeight = `${rounded}px`;

    if (wasAboveViewport && scrollEl) {
      const actualNewHeight = slot.el.getBoundingClientRect().height || rounded;
      const delta = actualNewHeight - oldHeight;
      if (Math.abs(delta) > 0.5) {
        scrollEl.scrollTop += delta;
      }
    }
  }

  #unloadDistantSlots(centerIndex: number): void {
    const scrollEl = this.#scrollEl;
    const sections = this.#book?.sections;
    if (!scrollEl || !sections) return;

    const viewTop = scrollEl.scrollTop - 1400;
    const viewBottom = scrollEl.scrollTop + scrollEl.clientHeight + 1400;

    for (const slot of this.#slots) {
      if (Math.abs(slot.index - centerIndex) <= UNLOAD_DISTANCE_PAGES) continue;
      if (slot.status === 'unloaded') continue;

      const slotTop = slot.el.offsetTop;
      const slotBottom = slotTop + slot.el.offsetHeight;
      const nearMargin = slotBottom >= viewTop && slotTop <= viewBottom;
      if (nearMargin && this.#intersectingIndices.has(slot.index)) {
        continue;
      }

      const actualHeight = Math.round(slot.el.getBoundingClientRect().height || slot.el.offsetHeight || this.#estimatedHeight);
      slot.el.style.minHeight = `${actualHeight}px`;

      slot.generation += 1;
      if (slot.iframe) {
        slot.iframe.src = 'about:blank';
        slot.iframe = undefined;
      }
      slot.kind = undefined;
      slot.vw = undefined;
      slot.vh = undefined;
      slot.onZoom = undefined;

      if (slot.status === 'loaded') {
        try {
          sections[slot.index]?.unload?.();
        } catch {
          // Ignore section unload errors.
        }
      }

      slot.status = 'unloaded';
      slot.el.replaceChildren(createPlaceholder(slot.index));
    }
  }

  async #mountSlot(index: number): Promise<void> {
    const slot = this.#slots[index];
    const book = this.#book;
    const scrollEl = this.#scrollEl;
    const abortSignal = this.#abortController?.signal;
    if (!slot || !book || !scrollEl || !abortSignal || this.#destroyed) return;
    if (slot.status !== 'unloaded') return;

    const section = book.sections[index];
    if (!section) return;

    const mountToken = this.#mountToken;
    const gen = ++slot.generation;
    slot.status = 'loading';

    const isStale = (): boolean =>
      this.#destroyed || abortSignal.aborted || mountToken !== this.#mountToken || slot.generation !== gen;

    try {
      const loaded = await section.load();
      if (isStale()) return;

      if (typeof loaded === 'object' && loaded !== null && 'src' in loaded) {
        await this.#mountPdfSlot(slot, loaded, scrollEl, abortSignal, isStale);
      } else if (typeof loaded === 'string') {
        await this.#mountUrlSlot(slot, loaded, scrollEl, abortSignal, isStale);
      } else {
        slot.status = 'unloaded';
      }
    } catch {
      if (!isStale()) {
        if (slot.iframe) {
          slot.iframe.src = 'about:blank';
          slot.iframe = undefined;
        }
        slot.status = 'unloaded';
        slot.el.replaceChildren(createPlaceholder(slot.index, `第 ${slot.index + 1} 页加载失败`));
      }
    }
  }

  async #mountPdfSlot(
    slot: SlotRecord,
    loaded: { src: string; onZoom?: (opts: { doc: Document; scale: number }) => Promise<void> | void },
    scrollEl: HTMLDivElement,
    signal: AbortSignal,
    isStale: () => boolean
  ): Promise<void> {
    const iframe = createIframeElement();
    iframe.style.position = 'absolute';
    iframe.style.opacity = '0';
    iframe.style.height = '0px';
    slot.el.appendChild(iframe);
    slot.iframe = iframe;

    await waitForIframeLoad(iframe, loaded.src, signal);
    if (isStale()) {
      iframe.src = 'about:blank';
      iframe.remove();
      return;
    }

    const doc = iframe.contentDocument;
    if (!doc) {
      iframe.remove();
      slot.iframe = undefined;
      slot.status = 'unloaded';
      return;
    }

    const metaDims = parseViewportDimensions(doc);
    const contentWidth = this.#getContentWidth();
    const vw = metaDims?.vw ?? (doc.documentElement?.scrollWidth || contentWidth || 800);
    const vh = metaDims?.vh ?? (doc.documentElement?.scrollHeight || Math.round(vw * 1.42));

    const scale = Math.max(0.2, contentWidth / vw);
    const height = Math.max(1, Math.round(vh * scale));
    const oldHeight = slot.el.getBoundingClientRect().height || slot.el.offsetHeight || this.#estimatedHeight;

    iframe.style.position = '';
    iframe.style.opacity = '';
    iframe.style.height = `${height}px`;
    slot.el.querySelector('.yj-manga-page-placeholder')?.remove();
    this.#setSlotHeightPreservingScroll(slot, oldHeight, height);

    if (loaded.onZoom) {
      await loaded.onZoom({ doc, scale });
      if (isStale()) return;
    }

    slot.kind = 'pdf';
    slot.vw = vw;
    slot.vh = vh;
    slot.onZoom = loaded.onZoom;
    slot.status = 'loaded';
  }

  async #mountUrlSlot(
    slot: SlotRecord,
    url: string,
    scrollEl: HTMLDivElement,
    signal: AbortSignal,
    isStale: () => boolean
  ): Promise<void> {
    const iframe = createIframeElement();
    iframe.style.position = 'absolute';
    iframe.style.opacity = '0';
    iframe.style.height = '0px';
    slot.el.appendChild(iframe);
    slot.iframe = iframe;

    await waitForIframeLoad(iframe, url, signal);
    if (isStale()) {
      iframe.src = 'about:blank';
      iframe.remove();
      return;
    }

    const doc = iframe.contentDocument;
    if (!doc) {
      iframe.remove();
      slot.iframe = undefined;
      slot.status = 'unloaded';
      return;
    }

    const imgs = doc.querySelectorAll('img');
    const svgs = doc.querySelectorAll('svg');
    const textLen = doc.body?.textContent?.trim().length ?? 0;

    // Subcase 1: single-image manga page
    if (imgs.length === 1 && textLen < 30 && svgs.length === 0) {
      const sourceImg = imgs[0];
      const imgSrc = sourceImg.currentSrc || sourceImg.src;
      if (imgSrc) {
        const img = document.createElement('img');
        img.className = 'yj-manga-scroll-img';
        img.alt = `第 ${slot.index + 1} 页`;
        img.decoding = 'async';
        img.draggable = false;
        img.src = imgSrc;

        await waitForImageReady(img, signal);
        if (isStale()) return;

        const oldHeight = slot.el.getBoundingClientRect().height || slot.el.offsetHeight || this.#estimatedHeight;
        iframe.src = 'about:blank';
        slot.iframe = undefined;
        slot.el.replaceChildren(img);

        const contentWidth = this.#getContentWidth();
        const naturalRatio =
          img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalHeight / img.naturalWidth : 1.42;
        const measured = Math.max(
          1,
          Math.round(img.getBoundingClientRect().height || contentWidth * naturalRatio)
        );
        this.#setSlotHeightPreservingScroll(slot, oldHeight, measured);
        slot.kind = 'image';
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          slot.vw = img.naturalWidth;
          slot.vh = img.naturalHeight;
        }
        slot.status = 'loaded';
        return;
      }
    }

    // Subcase 2: SVG page (vector comic or demo manga)
    const firstSvg = svgs[0];
    if (firstSvg) {
      const { vw, vh } = parseSvgDimensions(firstSvg, doc);
      const contentWidth = this.#getContentWidth();
      const height = Math.max(1, Math.round(contentWidth * (vh / vw)));
      const oldHeight = slot.el.getBoundingClientRect().height || slot.el.offsetHeight || this.#estimatedHeight;

      firstSvg.removeAttribute('width');
      firstSvg.removeAttribute('height');
      injectOrUpdateStyle(doc, SVG_SCROLL_CSS);
      iframe.style.position = '';
      iframe.style.opacity = '';
      iframe.style.height = `${height}px`;
      slot.el.querySelector('.yj-manga-page-placeholder')?.remove();
      this.#setSlotHeightPreservingScroll(slot, oldHeight, height);

      slot.kind = 'svg';
      slot.vw = vw;
      slot.vh = vh;
      slot.status = 'loaded';
      return;
    }

    // Subcase 3: reflowable / multi-image / hybrid chapter
    injectOrUpdateStyle(doc, buildHtmlScrollCss(this.#bleed));
    await waitForDocImages(doc, SUBCASE3_IMG_WAIT_MS, signal);
    if (isStale()) return;

    const oldHeight = slot.el.getBoundingClientRect().height || slot.el.offsetHeight || this.#estimatedHeight;
    iframe.style.position = '';
    iframe.style.opacity = '';
    // Give the iframe the full width first so scrollHeight reflects actual wrapped layout.
    iframe.style.height = '1px';
    slot.el.querySelector('.yj-manga-page-placeholder')?.remove();

    const measuredHeight = Math.max(
      120,
      Math.ceil(doc.documentElement?.scrollHeight || doc.body?.scrollHeight || this.#estimatedHeight)
    );
    iframe.style.height = `${measuredHeight}px`;
    this.#setSlotHeightPreservingScroll(slot, oldHeight, measuredHeight);

    slot.kind = 'html';
    slot.status = 'loaded';
  }
}
