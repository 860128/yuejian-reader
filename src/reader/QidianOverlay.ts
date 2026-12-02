import type { AnnotationItem, HighlightColor, ReaderSettings } from '../types/models';
import type { FoliateEngine, FoliateViewElement, OverlayerLike } from './FoliateEngine';

export interface QidianOverlayCallbacks {
  onSelectAnnotation?: (annotation: AnnotationItem, rect: DOMRect) => void;
  onBadgeClick?: (annotation: AnnotationItem, rect: DOMRect) => void;
  onOpenParagraphComment?: (cfi: string, sectionIndex: number, text: string) => void;
}

const BADGE_STYLE_ID = 'yuejian-qidian-badge-style';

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

function ensureBadgeStyle(): void {
  if (document.getElementById(BADGE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = BADGE_STYLE_ID;
  style.textContent = `
    .qidian-overlay-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 20;
      overflow: hidden;
    }
    .qidian-badge {
      position: absolute;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      height: 20px;
      padding: 0 6px;
      border-radius: 10px;
      border: 1px solid rgba(217, 119, 6, 0.35);
      background: rgba(255, 251, 235, 0.94);
      color: #b45309;
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
      cursor: pointer;
      user-select: none;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.12s ease, background-color 0.15s ease;
    }
    .qidian-badge:active {
      transform: scale(0.92);
    }
    .qidian-overlay-layer[data-theme="dark"] .qidian-badge {
      background: rgba(39, 39, 42, 0.92);
      border-color: rgba(251, 191, 36, 0.35);
      color: #fbbf24;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
    }
  `;
  document.head.appendChild(style);
}

function resolveColor(color: HighlightColor, theme: ReaderSettings['theme']): string | null {
  if (color === 'none') return null;
  const palette = theme === 'dark' ? DARK_HIGHLIGHT_COLORS : LIGHT_HIGHLIGHT_COLORS;
  return palette[color] ?? palette.yellow;
}

export class QidianOverlay {
  #engine: FoliateEngine;
  #stageEl: HTMLElement | null = null;
  #overlayEl: HTMLDivElement | null = null;
  #callbacks: QidianOverlayCallbacks;
  #annotations: AnnotationItem[] = [];
  #byCfi = new Map<string, AnnotationItem>();
  #drawnCfis = new Set<string>();
  #theme: ReaderSettings['theme'] = 'light';
  #showQidianBadges = true;
  #tapParagraphToComment = false;
  #resizeObserver: ResizeObserver | null = null;
  #viewListeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];
  #rendererScrollTarget: EventTarget | null = null;
  #rendererScrollHandler: EventListener | null = null;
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
    ensureBadgeStyle();
    this.unmount();

    this.#stageEl = stageEl;
    const computedPos = getComputedStyle(stageEl).position;
    if (computedPos === 'static') {
      stageEl.style.position = 'relative';
    }

    const overlay = document.createElement('div');
    overlay.className = 'qidian-overlay-layer';
    overlay.dataset.theme = this.#theme;
    Object.assign(overlay.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '20',
      overflow: 'hidden',
    });
    stageEl.appendChild(overlay);
    this.#overlayEl = overlay;

    this.#resizeObserver = new ResizeObserver(() => {
      this.scheduleRenderBadges();
      setTimeout(() => this.scheduleRenderBadges(), 140);
    });
    this.#resizeObserver.observe(stageEl);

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
      const { index } = (e.detail ?? {}) as { index?: number };
      if (typeof index !== 'number') return;
      this.#bindRendererScroll(view);
      this.#syncSectionAnnotations(index);
      this.scheduleRenderBadges();
    }) as EventListener);

    add('load', () => {
      this.#bindRendererScroll(view);
      this.scheduleRenderBadges();
    });

    add('relocate', () => {
      this.scheduleRenderBadges();
    });
  }

  #bindRendererScroll(view: FoliateViewElement): void {
    const renderer = view.renderer;
    if (!renderer || renderer === this.#rendererScrollTarget) return;

    if (this.#rendererScrollTarget && this.#rendererScrollHandler) {
      this.#rendererScrollTarget.removeEventListener('scroll', this.#rendererScrollHandler);
    }

    const handler: EventListener = () => {
      this.scheduleRenderBadges();
    };
    renderer.addEventListener('scroll', handler);
    this.#rendererScrollTarget = renderer;
    this.#rendererScrollHandler = handler;
  }

  #detachViewListeners(): void {
    for (const { target, type, handler } of this.#viewListeners) {
      target.removeEventListener(type, handler);
    }
    this.#viewListeners = [];

    if (this.#rendererScrollTarget && this.#rendererScrollHandler) {
      this.#rendererScrollTarget.removeEventListener('scroll', this.#rendererScrollHandler);
    }
    this.#rendererScrollTarget = null;
    this.#rendererScrollHandler = null;
  }

  #handleTapInDoc(doc: Document, index: number, target: Element): boolean {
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
    if (this.#overlayEl) {
      this.#overlayEl.dataset.theme = theme;
    }
    this.#redrawActiveHighlights();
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

    // Remove stale annotations that were deleted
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
    const overlay = this.#overlayEl;
    const stage = this.#stageEl;
    const view = this.#engine.view;
    if (!overlay || !stage) return;

    overlay.replaceChildren();

    if (!this.#showQidianBadges || !view || this.#engine.isFixedLayout()) {
      return;
    }

    const contents = view.renderer?.getContents?.() ?? [];
    if (contents.length === 0) return;

    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    const badgeHeight = 20;
    const badgeMaxWidth = 48;

    for (const content of contents) {
      const { index, doc } = content;
      if (typeof index !== 'number' || !doc) continue;

      const sectionBadges = this.#annotations.filter(
        (ann) => ann.sectionIndex === index && ann.thoughts.length > 0 && !ann.isPageComment && ann.cfi
      );
      if (sectionBadges.length === 0) continue;

      const iframeOffset = this.#engine.getIframeOffset(doc, index);

      for (const ann of sectionBadges) {
        let target: Range | Element | null = null;
        try {
          const resolved = view.resolveCFI(ann.cfi);
          target = resolved?.anchor?.(doc) ?? null;
        } catch {
          target = null;
        }
        if (!target) continue;

        const clientRects = target.getClientRects();
        if (!clientRects || clientRects.length === 0) continue;

        let lastRect: DOMRect | null = null;
        for (let i = clientRects.length - 1; i >= 0; i--) {
          const r = clientRects[i];
          if (r.width > 0 && r.height > 0) {
            lastRect = r;
            break;
          }
        }
        if (!lastRect) {
          lastRect = clientRects[clientRects.length - 1];
        }

        const anchorCenterXInStage =
          iframeOffset.left - stageRect.left + (lastRect.left + lastRect.right) / 2;
        const anchorCenterYInStage =
          iframeOffset.top - stageRect.top + (lastRect.top + lastRect.bottom) / 2;

        // Skip badges located in off-screen columns or scrolled outside the viewport
        if (
          anchorCenterXInStage < -4 ||
          anchorCenterXInStage > stageRect.width + 4 ||
          anchorCenterYInStage < -4 ||
          anchorCenterYInStage > stageRect.height + 4
        ) {
          continue;
        }

        const rawLeft = iframeOffset.left - stageRect.left + lastRect.right + 4;
        const rawTop =
          iframeOffset.top -
          stageRect.top +
          lastRect.top +
          Math.max(0, (lastRect.height - badgeHeight) / 2);

        const left = Math.min(Math.max(4, rawLeft), Math.max(4, stageRect.width - badgeMaxWidth));
        const top = Math.min(Math.max(2, rawTop), Math.max(2, stageRect.height - badgeHeight - 2));

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'qidian-badge';
        btn.setAttribute('aria-label', `${ann.thoughts.length} 条想法`);
        btn.style.left = `${Math.round(left)}px`;
        btn.style.top = `${Math.round(top)}px`;
        btn.textContent = `💬 ${ann.thoughts.length}`;

        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          this.#callbacks.onBadgeClick?.(ann, btn.getBoundingClientRect());
        });

        overlay.appendChild(btn);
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
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    this.#overlayEl?.remove();
    this.#overlayEl = null;
    this.#stageEl = null;
  }

  destroy(): void {
    this.unmount();
    this.#annotations = [];
    this.#byCfi.clear();
    this.#drawnCfis.clear();
  }
}
