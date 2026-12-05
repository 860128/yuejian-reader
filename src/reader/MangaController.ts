import type { FoliateViewElement } from './FoliateEngine';

export interface MangaConfig {
  isMangaMode?: boolean;
  mangaRtl?: boolean;
  mangaBleed?: boolean;
}

const BLEED_STYLE_ID = 'yuejian-manga-bleed';
const MIN_SCALE = 0.4;
const MAX_SCALE = 4.0;
const DOUBLE_TAP_SCALE = 2.2;
const ZOOM_THRESHOLD = 1.02;

export class MangaController {
  #isMangaMode = false;
  #mangaRtl = false;
  #mangaBleed = false;
  #isFixedLayout = false;

  #stageEl: HTMLElement | null = null;
  #targetEl: HTMLElement | null = null;
  #view: FoliateViewElement | null = null;
  #onZoomChange: ((scale: number) => void) | undefined;

  #scale = 1;
  #tx = 0;
  #ty = 0;

  #stageAbort: AbortController | null = null;
  #docAborts = new Map<Document, AbortController>();
  #transitionTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: MangaConfig = {}) {
    this.#isMangaMode = Boolean(config.isMangaMode);
    this.#mangaRtl = Boolean(config.mangaRtl);
    this.#mangaBleed = Boolean(config.mangaBleed);
  }

  get isMangaMode(): boolean {
    return this.#isMangaMode;
  }

  set isMangaMode(val: boolean) {
    this.#isMangaMode = val;
    if (!val && this.isZoomed()) {
      this.resetZoom(false);
    }
  }

  get mangaRtl(): boolean {
    return this.#mangaRtl;
  }

  set mangaRtl(val: boolean) {
    this.setRtl(val);
  }

  get mangaBleed(): boolean {
    return this.#mangaBleed;
  }

  set mangaBleed(val: boolean) {
    this.#mangaBleed = val;
    this.applyBleedToActiveDocs();
  }

  setView(view: FoliateViewElement | null): void {
    this.#view = view;
    if (view && this.#isMangaMode) {
      this.setRtl(this.#mangaRtl, view);
    }
  }

  setConfig(config: MangaConfig): void {
    if (config.isMangaMode !== undefined) {
      this.#isMangaMode = config.isMangaMode;
    }
    if (config.mangaRtl !== undefined) {
      this.setRtl(config.mangaRtl);
    }
    if (config.mangaBleed !== undefined) {
      this.#mangaBleed = config.mangaBleed;
      this.applyBleedToActiveDocs();
    }
  }

  setRtl(rtl: boolean, viewOverride?: FoliateViewElement | null): void {
    this.#mangaRtl = rtl;
    const view = viewOverride ?? this.#view;
    if (!view) return;

    const dir = rtl ? 'rtl' : 'ltr';
    if (view.book) {
      view.book.dir = dir;
    }
    if (view.renderer) {
      view.renderer.rtl = rtl;
      view.renderer.setAttribute('dir', dir);
    }
  }

  setFixedLayout(fixed: boolean): void {
    this.#isFixedLayout = fixed;
    this.applyBleedToActiveDocs();
  }

  applyBleedToActiveDocs(): void {
    const contents = this.#view?.renderer?.getContents?.() ?? [];
    for (const item of contents) {
      if (item.doc) {
        this.applyBleedCss(item.doc, this.#isFixedLayout);
      }
    }
  }

  applyBleedCss(doc: Document, isFixedLayout = this.#isFixedLayout): void {
    const existing = doc.getElementById(BLEED_STYLE_ID);

    if (!this.#mangaBleed) {
      existing?.remove();
      return;
    }

    const container = doc.head ?? doc.documentElement;
    if (!container) return;

    const styleEl =
      (existing as HTMLStyleElement | null) ??
      (doc.createElementNS('http://www.w3.org/1999/xhtml', 'style') as unknown as HTMLStyleElement);
    styleEl.id = BLEED_STYLE_ID;
    styleEl.textContent = isFixedLayout
      ? `
        html, body {
          margin: 0 !important;
          padding: 0 !important;
          background: #0d0d0f !important;
          width: 100% !important;
          height: 100% !important;
          overflow: hidden !important;
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
        }
        img, svg, image {
          max-width: 100% !important;
          max-height: 100% !important;
          object-fit: contain !important;
          display: block !important;
          margin: 0 auto !important;
        }
      `
      : `
        html, body {
          background-color: #0d0d0f !important;
          color: #e4e4e7 !important;
        }
        body {
          padding-left: 0 !important;
          padding-right: 0 !important;
        }
        p, div, figure {
          margin-top: 0 !important;
          margin-bottom: 0 !important;
        }
        img, svg {
          max-width: 100% !important;
          height: auto !important;
          object-fit: contain !important;
          display: block !important;
          margin: 0 auto !important;
        }
      `;
    if (!existing) {
      container.appendChild(styleEl);
    }
  }

  isZoomed(): boolean {
    return this.#scale > ZOOM_THRESHOLD;
  }

  getScale(): number {
    return this.#scale;
  }

  resetZoom(animated = true): void {
    this.#applyTransform(1, 0, 0, animated);
  }

  setScale(nextScale: number, animated = false): number {
    const clamped = clamp(Number.isFinite(nextScale) ? nextScale : 1, MIN_SCALE, MAX_SCALE);
    const targetScale = Math.abs(clamped - 1) < 0.03 ? 1 : clamped;
    const stage = this.#stageEl;
    if (!stage) {
      return this.#scale;
    }
    const stageRect = stage.getBoundingClientRect();
    const cx = stageRect.width / 2;
    const cy = stageRect.height / 2;
    const anchorX = (cx - this.#tx) / Math.max(0.01, this.#scale);
    const anchorY = (cy - this.#ty) / Math.max(0.01, this.#scale);
    const nextTx = cx - anchorX * targetScale;
    const nextTy = cy - anchorY * targetScale;
    this.#applyTransform(targetScale, nextTx, nextTy, animated);
    return this.#scale;
  }

  zoomBy(delta: number, animated = false): number {
    return this.setScale(this.#scale + delta, animated);
  }

  attachTouchZoom(
    stageEl: HTMLElement,
    transformTargetEl: HTMLElement,
    onZoomChange?: (scale: number) => void
  ): () => void {
    this.#detachStageListeners();

    this.#stageEl = stageEl;
    this.#targetEl = transformTargetEl;
    this.#onZoomChange = onZoomChange;

    transformTargetEl.style.transformOrigin = '0 0';
    transformTargetEl.style.willChange = 'transform';

    const controller = new AbortController();
    this.#stageAbort = controller;
    this.#bindTouchTarget(stageEl, null, controller.signal);

    return () => {
      if (this.#stageAbort === controller) {
        this.#detachStageListeners();
      }
    };
  }

  attachDocument(doc: Document): () => void {
    const prev = this.#docAborts.get(doc);
    prev?.abort();

    const controller = new AbortController();
    this.#docAborts.set(doc, controller);
    this.#bindTouchTarget(doc, doc, controller.signal);

    return () => {
      controller.abort();
      if (this.#docAborts.get(doc) === controller) {
        this.#docAborts.delete(doc);
      }
    };
  }

  #bindTouchTarget(
    target: EventTarget,
    iframeDoc: Document | null,
    signal: AbortSignal
  ): void {
    type GestureMode = 'none' | 'pan' | 'pinch';

    let mode: GestureMode = 'none';
    let panStartScreenX = 0;
    let panStartScreenY = 0;
    let panStartTx = 0;
    let panStartTy = 0;

    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let pinchAnchorCx = 0;
    let pinchAnchorCy = 0;
    let pinchStartMidScreenX = 0;
    let pinchStartMidScreenY = 0;
    let pinchAnchorStageX = 0;
    let pinchAnchorStageY = 0;

    let tapCandidate: {
      screenX: number;
      screenY: number;
      stageX: number;
      stageY: number;
      t: number;
      moved: boolean;
    } | null = null;
    let lastTap: { screenX: number; screenY: number; t: number } | null = null;

    const toStagePoint = (touch: Touch): { x: number; y: number } => {
      const stage = this.#stageEl;
      if (!stage) return { x: 0, y: 0 };
      const stageRect = stage.getBoundingClientRect();

      if (!iframeDoc) {
        return {
          x: touch.clientX - stageRect.left,
          y: touch.clientY - stageRect.top,
        };
      }

      const frameEl = iframeDoc.defaultView?.frameElement as HTMLElement | null;
      if (frameEl) {
        const frameRect = frameEl.getBoundingClientRect();
        const docW = Math.max(1, iframeDoc.documentElement?.clientWidth || frameRect.width);
        const docH = Math.max(1, iframeDoc.documentElement?.clientHeight || frameRect.height);
        return {
          x: frameRect.left - stageRect.left + (touch.clientX / docW) * frameRect.width,
          y: frameRect.top - stageRect.top + (touch.clientY / docH) * frameRect.height,
        };
      }

      const docW = Math.max(1, iframeDoc.documentElement?.clientWidth || stageRect.width);
      const docH = Math.max(1, iframeDoc.documentElement?.clientHeight || stageRect.height);
      const unscaledX = (touch.clientX / docW) * stageRect.width;
      const unscaledY = (touch.clientY / docH) * stageRect.height;
      return {
        x: this.#tx + unscaledX * this.#scale,
        y: this.#ty + unscaledY * this.#scale,
      };
    };

    const getScreenDistance = (a: Touch, b: Touch): number =>
      Math.hypot(b.screenX - a.screenX, b.screenY - a.screenY);

    const onTouchStart = (rawEvent: Event) => {
      const e = rawEvent as TouchEvent;
      if (!this.#stageEl || !this.#targetEl) return;

      this.#clearTransition();

      if (e.touches.length === 2) {
        if (e.cancelable) e.preventDefault();
        if (iframeDoc) e.stopPropagation();

        const [t0, t1] = [e.touches[0], e.touches[1]];
        mode = 'pinch';
        tapCandidate = null;
        pinchStartDist = Math.max(1, getScreenDistance(t0, t1));
        pinchStartScale = this.#scale;

        const p0 = toStagePoint(t0);
        const p1 = toStagePoint(t1);
        pinchAnchorStageX = (p0.x + p1.x) / 2;
        pinchAnchorStageY = (p0.y + p1.y) / 2;
        pinchAnchorCx = (pinchAnchorStageX - this.#tx) / this.#scale;
        pinchAnchorCy = (pinchAnchorStageY - this.#ty) / this.#scale;
        pinchStartMidScreenX = (t0.screenX + t1.screenX) / 2;
        pinchStartMidScreenY = (t0.screenY + t1.screenY) / 2;
        return;
      }

      if (e.touches.length === 1) {
        const touch = e.touches[0];
        const stagePt = toStagePoint(touch);
        tapCandidate = {
          screenX: touch.screenX,
          screenY: touch.screenY,
          stageX: stagePt.x,
          stageY: stagePt.y,
          t: e.timeStamp,
          moved: false,
        };

        if (this.isZoomed()) {
          if (e.cancelable) e.preventDefault();
          if (iframeDoc) e.stopPropagation();
          mode = 'pan';
          panStartScreenX = touch.screenX;
          panStartScreenY = touch.screenY;
          panStartTx = this.#tx;
          panStartTy = this.#ty;
        } else {
          mode = 'none';
        }
      }
    };

    const onTouchMove = (rawEvent: Event) => {
      const e = rawEvent as TouchEvent;
      if (!this.#stageEl || !this.#targetEl) return;

      if (mode === 'pinch' && e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        if (iframeDoc) e.stopPropagation();

        const [t0, t1] = [e.touches[0], e.touches[1]];
        const dist = getScreenDistance(t0, t1);
        const nextScale = clamp(
          pinchStartScale * (dist / pinchStartDist),
          MIN_SCALE,
          MAX_SCALE
        );

        const midScreenX = (t0.screenX + t1.screenX) / 2;
        const midScreenY = (t0.screenY + t1.screenY) / 2;
        const currentStageMidX = pinchAnchorStageX + (midScreenX - pinchStartMidScreenX);
        const currentStageMidY = pinchAnchorStageY + (midScreenY - pinchStartMidScreenY);

        const nextTx = currentStageMidX - pinchAnchorCx * nextScale;
        const nextTy = currentStageMidY - pinchAnchorCy * nextScale;
        this.#applyTransform(nextScale, nextTx, nextTy, false);
        return;
      }

      if (e.touches.length === 1) {
        const touch = e.touches[0];
        if (
          tapCandidate &&
          Math.hypot(
            touch.screenX - tapCandidate.screenX,
            touch.screenY - tapCandidate.screenY
          ) > 10
        ) {
          tapCandidate.moved = true;
        }

        if (mode === 'pan' && this.isZoomed()) {
          if (e.cancelable) e.preventDefault();
          if (iframeDoc) e.stopPropagation();

          const dx = touch.screenX - panStartScreenX;
          const dy = touch.screenY - panStartScreenY;
          this.#applyTransform(this.#scale, panStartTx + dx, panStartTy + dy, false);
        }
      }
    };

    const onTouchEnd = (rawEvent: Event) => {
      const e = rawEvent as TouchEvent;
      if (!this.#stageEl || !this.#targetEl) return;

      if (mode === 'pinch') {
        if (iframeDoc) e.stopPropagation();
        if (e.touches.length === 1 && this.isZoomed()) {
          const touch = e.touches[0];
          mode = 'pan';
          panStartScreenX = touch.screenX;
          panStartScreenY = touch.screenY;
          panStartTx = this.#tx;
          panStartTy = this.#ty;
          return;
        }
        if (e.touches.length === 0) {
          mode = 'none';
          if (this.#scale >= 0.94 && this.#scale <= ZOOM_THRESHOLD) {
            this.resetZoom(true);
          }
        }
        return;
      }

      if (mode === 'pan') {
        if (iframeDoc) e.stopPropagation();
        if (e.touches.length === 0) {
          mode = 'none';
        }
      }

      if (e.touches.length === 0 && tapCandidate) {
        const candidate = tapCandidate;
        tapCandidate = null;
        const dt = e.timeStamp - candidate.t;

        if (!candidate.moved && dt < 280) {
          if (
            lastTap &&
            e.timeStamp - lastTap.t < 300 &&
            Math.hypot(
              candidate.screenX - lastTap.screenX,
              candidate.screenY - lastTap.screenY
            ) < 28
          ) {
            // Double-tap detected
            lastTap = null;
            if (e.cancelable) e.preventDefault();
            if (iframeDoc) e.stopPropagation();

            if (this.isZoomed()) {
              this.resetZoom(true);
            } else {
              const cx = (candidate.stageX - this.#tx) / this.#scale;
              const cy = (candidate.stageY - this.#ty) / this.#scale;
              const targetScale = DOUBLE_TAP_SCALE;
              const nextTx = candidate.stageX - cx * targetScale;
              const nextTy = candidate.stageY - cy * targetScale;
              this.#applyTransform(targetScale, nextTx, nextTy, true);
            }
            return;
          }

          lastTap = {
            screenX: candidate.screenX,
            screenY: candidate.screenY,
            t: e.timeStamp,
          };
        }
      }
    };

    const captureOpts: AddEventListenerOptions = { passive: false, capture: true, signal };
    target.addEventListener('touchstart', onTouchStart, captureOpts);
    target.addEventListener('touchmove', onTouchMove, captureOpts);
    target.addEventListener('touchend', onTouchEnd, captureOpts);
    target.addEventListener('touchcancel', onTouchEnd, captureOpts);
  }

  #clearTransition(): void {
    if (this.#transitionTimer !== null) {
      clearTimeout(this.#transitionTimer);
      this.#transitionTimer = null;
    }
    if (this.#targetEl) {
      this.#targetEl.style.transition = 'none';
    }
  }

  #applyTransform(
    nextScale: number,
    rawTx: number,
    rawTy: number,
    animated: boolean
  ): void {
    const stage = this.#stageEl;
    const target = this.#targetEl;
    if (!stage || !target) return;

    const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    const stageRect = stage.getBoundingClientRect();

    let tx = 0;
    let ty = 0;
    if (scale > 1) {
      const minTx = Math.min(0, stageRect.width * (1 - scale));
      const minTy = Math.min(0, stageRect.height * (1 - scale));
      tx = clamp(rawTx, minTx, 0);
      ty = clamp(rawTy, minTy, 0);
    } else if (scale < 1) {
      tx = (stageRect.width * (1 - scale)) / 2;
      ty = (stageRect.height * (1 - scale)) / 2;
    }

    const prevScale = this.#scale;
    this.#scale = scale;
    this.#tx = tx;
    this.#ty = ty;

    this.#clearTransition();
    if (animated) {
      target.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      this.#transitionTimer = setTimeout(() => {
        this.#transitionTimer = null;
        if (this.#targetEl) {
          this.#targetEl.style.transition = 'none';
        }
      }, 240);
    }

    target.style.transformOrigin = '0 0';
    target.style.transform =
      scale === 1 && tx === 0 && ty === 0
        ? 'translate3d(0, 0, 0) scale(1)'
        : `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;

    if (Math.abs(scale - prevScale) > 0.001) {
      this.#onZoomChange?.(scale);
    }
  }

  #detachStageListeners(): void {
    this.#stageAbort?.abort();
    this.#stageAbort = null;
  }

  destroy(): void {
    this.#clearTransition();
    this.#detachStageListeners();
    for (const controller of this.#docAborts.values()) {
      controller.abort();
    }
    this.#docAborts.clear();
    this.#stageEl = null;
    this.#targetEl = null;
    this.#view = null;
    this.#onZoomChange = undefined;
  }
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}
