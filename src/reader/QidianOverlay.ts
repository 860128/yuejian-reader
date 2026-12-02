import type { AnnotationItem, HighlightColor, ReaderSettings } from '../types/models';
import type { FoliateEngine, FoliateViewElement, OverlayerLike } from './FoliateEngine';

export interface QidianOverlayCallbacks {
  onSelectAnnotation?: (annotation: AnnotationItem, rect: DOMRect) => void;
  onBadgeClick?: (annotation: AnnotationItem, rect: DOMRect) => void;
  onOpenParagraphComment?: (cfi: string, sectionIndex: number, text: string) => void;
}

const INLINE_BADGE_STYLE_ID = 'yj-qidian-inline-style';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

function createDocEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K
): HTMLElementTagNameMap[K] {
  return (doc.documentElement?.namespaceURI === XHTML_NS
    ? doc.createElementNS(XHTML_NS, tag)
    : doc.createElement(tag)) as HTMLElementTagNameMap[K];
}

const LIGHT_HIGHLIGHT_COLORS: Record<Exclude<HighlightColor, 'none'>, string> = {
  yellow: 'rgba(250, 204, 21, 0.9)',
  green: 'rgba(74, 222, 128, 0.85)',
  blue: 'rgba(96, 165, 250, 0.85)',
  pink: 'rgba(244, 114, 182, 0.85)',
  purple: 'rgba(192, 132, 252, 0.85)',
};

const DARK_HIGHLIGHT_COLORS: Record<Exclude<HighlightColor, 'none'>, string> = {
  yellow: 'rgba(234, 179, 8, 0.78)',
  green: 'rgba(34, 197, 94, 0.75)',
  blue: 'rgba(59, 130, 246, 0.8)',
  pink: 'rgba(236, 72, 153, 0.78)',
  purple: 'rgba(168, 85, 247, 0.8)',
};

function buildInlineBadgeCss(theme: ReaderSettings['theme']): string {
  const isDark = theme === 'dark';
  const bg = isDark ? 'rgba(63, 63, 70, 0.88)' : 'rgba(255, 250, 235, 0.96)';
  const fg = isDark ? '#fbbf24' : '#b45309';
  const border = isDark ? 'rgba(251, 191, 36, 0.42)' : 'rgba(217, 119, 6, 0.42)';
  const shadow = isDark ? '0 1px 2px rgba(0, 0, 0, 0.4)' : '0 1px 2px rgba(0, 0, 0, 0.08)';

  return `
    .yj-qidian-badge {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      vertical-align: 1px !important;
      margin-left: 5px !important;
      margin-right: 1px !important;
      height: 17px !important;
      min-width: 19px !important;
      padding: 0 5px !important;
      border-radius: 9px 9px 9px 2px !important;
      border: 1px solid ${border} !important;
      background: ${bg} !important;
      color: ${fg} !important;
      font-size: 11px !important;
      font-weight: 600 !important;
      font-style: normal !important;
      line-height: 1 !important;
      text-indent: 0 !important;
      letter-spacing: 0 !important;
      white-space: nowrap !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif !important;
      box-shadow: ${shadow} !important;
      cursor: pointer !important;
      user-select: none !important;
      -webkit-user-select: none !important;
      -webkit-tap-highlight-color: transparent !important;
      box-sizing: border-box !important;
      text-decoration: none !important;
      transition: transform 0.12s ease !important;
    }
    .yj-qidian-badge::after {
      content: attr(data-count);
      display: block;
      text-indent: 0 !important;
      line-height: 1;
    }
    .yj-qidian-badge:active {
      transform: scale(0.92);
    }
    .yj-qidian-badge[data-color="blue"] {
      border-color: rgba(59, 130, 246, 0.45) !important;
      color: ${isDark ? '#93c5fd' : '#1d4ed8'} !important;
      background: ${isDark ? 'rgba(30, 58, 138, 0.45)' : 'rgba(239, 246, 255, 0.96)'} !important;
    }
    .yj-qidian-badge[data-color="green"] {
      border-color: rgba(34, 197, 94, 0.45) !important;
      color: ${isDark ? '#86efac' : '#15803d'} !important;
      background: ${isDark ? 'rgba(20, 83, 45, 0.45)' : 'rgba(240, 253, 244, 0.96)'} !important;
    }
    .yj-qidian-badge[data-color="pink"] {
      border-color: rgba(236, 72, 153, 0.45) !important;
      color: ${isDark ? '#f9a8d4' : '#be185d'} !important;
      background: ${isDark ? 'rgba(131, 24, 67, 0.45)' : 'rgba(253, 242, 248, 0.96)'} !important;
    }
    .yj-qidian-badge[data-color="purple"] {
      border-color: rgba(168, 85, 247, 0.45) !important;
      color: ${isDark ? '#d8b4fe' : '#7e22ce'} !important;
      background: ${isDark ? 'rgba(88, 28, 135, 0.45)' : 'rgba(250, 245, 255, 0.96)'} !important;
    }
  `;
}

function ensureDocBadgeStyle(doc: Document, theme: ReaderSettings['theme']): void {
  const head = doc.head ?? doc.documentElement;
  if (!head) return;
  let style = doc.getElementById(INLINE_BADGE_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = createDocEl(doc, 'style');
    style.id = INLINE_BADGE_STYLE_ID;
    head.appendChild(style);
  }
  const nextCss = buildInlineBadgeCss(theme);
  if (style.textContent !== nextCss) {
    style.textContent = nextCss;
  }
}

function resolveColor(color: HighlightColor, theme: ReaderSettings['theme']): string | null {
  if (color === 'none') return null;
  const palette = theme === 'dark' ? DARK_HIGHLIGHT_COLORS : LIGHT_HIGHLIGHT_COLORS;
  return palette[color] ?? palette.yellow;
}

export class QidianOverlay {
  #engine: FoliateEngine;
  #callbacks: QidianOverlayCallbacks;
  #annotations: AnnotationItem[] = [];
  #byCfi = new Map<string, AnnotationItem>();
  #drawnCfis = new Set<string>();
  #docBadgeSignature = new WeakMap<Document, string>();
  #theme: ReaderSettings['theme'] = 'light';
  #showQidianBadges = true;
  #tapParagraphToComment = false;
  #viewListeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];
  #unregisterTapConsumer: (() => void) | null = null;
  #badgeRafId: number | null = null;

  constructor(engine: FoliateEngine, callbacks: QidianOverlayCallbacks = {}) {
    this.#engine = engine;
    this.#callbacks = callbacks;
  }

  setCallbacks(callbacks: QidianOverlayCallbacks): void {
    this.#callbacks = { ...this.#callbacks, ...callbacks };
  }

  mount(stageEl: HTMLElement): void {
    this.unmount();

    const computedPos = getComputedStyle(stageEl).position;
    if (computedPos === 'static') {
      stageEl.style.position = 'relative';
    }

    const view = this.#engine.view;
    if (view) {
      this.#attachViewListeners(view);
    }

    this.#unregisterTapConsumer = this.#engine.registerTapConsumer(
      (doc, index, target) => this.#handleTapInDoc(doc, index, target)
    );

    this.renderBadges();
  }

  reconnectView(): void {
    this.#detachViewListeners();
    const view = this.#engine.view;
    if (view) {
      this.#attachViewListeners(view);
    }
  }

  #attachViewListeners(view: FoliateViewElement): void {
    const add = (type: string, handler: EventListener) => {
      view.addEventListener(type, handler);
      this.#viewListeners.push({ target: view, type, handler });
    };

    add('draw-annotation', ((e: CustomEvent) => {
      const { draw, annotation } = (e.detail ?? {}) as {
        draw?: (
          fn: (rects: DOMRectList | DOMRect[], opts?: Record<string, unknown>) => SVGElement,
          opts?: Record<string, unknown>
        ) => void;
        annotation?: { value?: string };
      };
      if (!draw || !annotation?.value) return;

      const item = this.#byCfi.get(annotation.value);
      if (!item) return;

      const Overlayer = this.#engine.Overlayer;
      if (!Overlayer) return;

      const color = resolveColor(item.color, this.#theme);
      if (!color || item.style === 'thought-only') return;

      if (item.style === 'underline') {
        draw(Overlayer.underline, { color, width: 2 });
      } else if (item.style === 'squiggly') {
        draw(Overlayer.squiggly, { color, width: 2 });
      } else {
        draw(Overlayer.highlight, { color });
      }
    }) as EventListener);

    add('show-annotation', ((e: CustomEvent) => {
      const { value, index, range } = (e.detail ?? {}) as {
        value?: string;
        index?: number;
        range?: Range;
      };
      if (!value) return;

      const item = this.#byCfi.get(value);
      if (!item) return;

      let rect = new DOMRect(0, 0, 0, 0);
      if (range && typeof index === 'number') {
        const doc = range.startContainer?.ownerDocument;
        if (doc) {
          rect = this.#engine.toHostRect(doc, range.getBoundingClientRect(), index);
        }
      }
      this.#callbacks.onSelectAnnotation?.(item, rect);
    }) as EventListener);

    add('create-overlay', ((e: CustomEvent) => {
      const { doc, index } = (e.detail ?? {}) as { doc?: Document; index?: number };
      if (typeof index !== 'number') return;
      this.#syncSectionAnnotations(index);
      if (doc) {
        this.#syncDocInlineBadges(doc, index);
      } else {
        this.scheduleRenderBadges();
      }
    }) as EventListener);

    add('load', ((e: CustomEvent) => {
      const { doc, index } = (e.detail ?? {}) as { doc?: Document; index?: number };
      if (doc && typeof index === 'number') {
        this.#syncDocInlineBadges(doc, index);
      } else {
        this.scheduleRenderBadges();
      }
    }) as EventListener);
  }

  #detachViewListeners(): void {
    for (const { target, type, handler } of this.#viewListeners) {
      target.removeEventListener(type, handler);
    }
    this.#viewListeners = [];
  }

  #handleTapInDoc(doc: Document, index: number, target: Element): boolean {
    const badgeEl = target.closest('.yj-qidian-badge') as HTMLElement | null;
    if (badgeEl) {
      const annId = badgeEl.dataset.annId;
      const ann = this.#annotations.find((a) => a.id === annId);
      if (ann) {
        this.#callbacks.onBadgeClick?.(
          ann,
          this.#engine.toHostRect(doc, badgeEl.getBoundingClientRect(), index)
        );
        return true;
      }
    }

    if (!this.#tapParagraphToComment || this.#engine.isFixedLayout()) {
      return false;
    }

    const view = this.#engine.view;
    if (!view) return false;

    const para = target.closest('p');
    if (!para) return false;

    const text = para.textContent?.trim() ?? '';
    if (!text) return false;

    try {
      const range = doc.createRange();
      range.selectNodeContents(para);
      const cfi = view.getCFI(index, range);
      if (!cfi) return false;
      this.#callbacks.onOpenParagraphComment?.(cfi, index, text);
      return true;
    } catch {
      return false;
    }
  }

  setTheme(theme: ReaderSettings['theme']): void {
    if (this.#theme === theme) return;
    this.#theme = theme;
    this.#redrawActiveHighlights();
    this.renderBadges();
  }

  setShowBadges(show: boolean): void {
    this.#showQidianBadges = show;
    this.renderBadges();
  }

  setTapParagraphToComment(enabled: boolean): void {
    this.#tapParagraphToComment = enabled;
  }

  setAnnotations(annotations: AnnotationItem[]): void {
    this.#annotations = annotations;
    this.#byCfi.clear();
    for (const ann of annotations) {
      if (ann.cfi) {
        this.#byCfi.set(ann.cfi, ann);
      }
    }

    this.#syncAllActiveSections();
    this.renderBadges();
  }

  #redrawActiveHighlights(): void {
    const view = this.#engine.view;
    if (!view?.renderer) return;
    const contents = view.renderer.getContents?.() ?? [];
    for (const item of contents) {
      if (typeof item.index === 'number') {
        this.#syncSectionAnnotations(item.index, item.overlayer);
      }
    }
  }

  #syncAllActiveSections(): void {
    const view = this.#engine.view;
    if (!view?.renderer) return;

    for (const cfi of Array.from(this.#drawnCfis)) {
      if (!this.#byCfi.has(cfi)) {
        this.#drawnCfis.delete(cfi);
        void view.deleteAnnotation({ value: cfi }).catch(() => {});
      }
    }

    const contents = view.renderer.getContents?.() ?? [];
    for (const item of contents) {
      if (typeof item.index === 'number') {
        this.#syncSectionAnnotations(item.index, item.overlayer);
      }
    }
  }

  #syncSectionAnnotations(sectionIndex: number, overlayer?: OverlayerLike): void {
    const view = this.#engine.view;
    if (!view || this.#engine.isFixedLayout()) return;

    const sectionItems = this.#annotations.filter(
      (a) => a.sectionIndex === sectionIndex && !a.isPageComment && Boolean(a.cfi)
    );

    for (const item of sectionItems) {
      if (item.style === 'thought-only' || item.color === 'none') {
        overlayer?.remove(item.cfi);
        this.#drawnCfis.delete(item.cfi);
        continue;
      }
      this.#drawnCfis.add(item.cfi);
      void view
        .addAnnotation({
          value: item.cfi,
          color: item.color,
          style: item.style,
          id: item.id,
        })
        .catch(() => {});
    }
  }

  scheduleRenderBadges(): void {
    if (this.#badgeRafId !== null) {
      cancelAnimationFrame(this.#badgeRafId);
    }
    this.#badgeRafId = requestAnimationFrame(() => {
      this.#badgeRafId = null;
      this.renderBadges();
    });
  }

  renderBadges(): void {
    const view = this.#engine.view;
    if (!view?.renderer) return;
    const contents = view.renderer.getContents?.() ?? [];
    for (const content of contents) {
      if (typeof content.index === 'number' && content.doc) {
        this.#syncDocInlineBadges(content.doc, content.index);
      }
    }
  }

  #syncDocInlineBadges(doc: Document, sectionIndex: number): void {
    const view = this.#engine.view;
    if (!view) return;

    ensureDocBadgeStyle(doc, this.#theme);

    const sectionBadges =
      !this.#showQidianBadges || this.#engine.isFixedLayout()
        ? []
        : this.#annotations.filter(
            (ann) => ann.sectionIndex === sectionIndex && ann.thoughts.length > 0 && !ann.isPageComment && ann.cfi
          );

    const sig = `${this.#showQidianBadges ? '1' : '0'}|${this.#theme}|${sectionBadges
      .map((a) => `${a.id}:${a.thoughts.length}:${a.color}`)
      .join(',')}`;

    if (this.#docBadgeSignature.get(doc) === sig) {
      return;
    }
    this.#docBadgeSignature.set(doc, sig);

    doc.querySelectorAll('.yj-qidian-badge').forEach((el) => el.remove());

    for (const ann of sectionBadges) {
      let target: Range | Element | null = null;
      try {
        const resolved = view.resolveCFI(ann.cfi);
        target = resolved?.anchor?.(doc) ?? null;
      } catch {
        target = null;
      }
      if (!target) continue;

      const endNode =
        target && typeof target === 'object' && 'endContainer' in target
          ? (target as Range).endContainer
          : (target as Node);
      const endEl = endNode.nodeType === 1 ? (endNode as Element) : endNode.parentElement;
      const block = endEl?.closest('p, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6');
      const para =
        block && block !== doc.body && block !== doc.documentElement
          ? block
          : endEl && endEl !== doc.body && endEl !== doc.documentElement
            ? endEl
            : null;
      if (!para) continue;

      const badge = createDocEl(doc, 'span');
      badge.className = 'yj-qidian-badge';
      badge.setAttribute('role', 'button');
      badge.setAttribute('tabindex', '-1');
      badge.setAttribute('aria-label', `${ann.thoughts.length} 条想法`);
      badge.setAttribute('contenteditable', 'false');
      badge.dataset.annId = ann.id;
      badge.dataset.color = ann.color;
      badge.dataset.count = ann.thoughts.length > 99 ? '99+' : String(ann.thoughts.length);

      para.appendChild(badge);
    }
  }

  #clearActiveDocBadges(): void {
    const contents = this.#engine.view?.renderer?.getContents?.() ?? [];
    for (const content of contents) {
      if (content.doc) {
        content.doc.querySelectorAll('.yj-qidian-badge').forEach((el) => el.remove());
        this.#docBadgeSignature.delete(content.doc);
      }
    }
  }

  getFixedPageComments(sectionIndex: number): number {
    let total = 0;
    for (const ann of this.#annotations) {
      if (ann.sectionIndex === sectionIndex) {
        total += ann.thoughts.length;
      }
    }
    return total;
  }

  unmount(): void {
    if (this.#badgeRafId !== null) {
      cancelAnimationFrame(this.#badgeRafId);
      this.#badgeRafId = null;
    }
    this.#unregisterTapConsumer?.();
    this.#unregisterTapConsumer = null;
    this.#detachViewListeners();
    this.#clearActiveDocBadges();
  }

  destroy(): void {
    this.unmount();
    this.#annotations = [];
    this.#byCfi.clear();
    this.#drawnCfis.clear();
  }
}
