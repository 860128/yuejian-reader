import type { FoliateBookLike } from './MangaScrollView';

export interface MangaSpreadShowOptions {
  book: FoliateBookLike;
  currentIndex: number;
  defaultPair: 'prev' | 'next';
  isRtl: boolean;
  onClose?: () => void;
}

const SPREAD_SVG_CSS = `
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    width: 100% !important;
    height: 100% !important;
    overflow: hidden !important;
    background: transparent !important;
  }
  svg {
    width: 100% !important;
    height: 100% !important;
    display: block !important;
  }
`;

export class MangaSpreadModal {
  private container: HTMLElement;
  private backdropEl: HTMLDivElement | null = null;
  private stageEl: HTMLDivElement | null = null;
  private canvasEl: HTMLDivElement | null = null;
  private topBarEl: HTMLDivElement | null = null;
  private bottomBarEl: HTMLDivElement | null = null;
  private titleEl: HTMLDivElement | null = null;
  private zoomBadgeEl: HTMLButtonElement | null = null;

  private book: FoliateBookLike | null = null;
  private anchorIndex = 0;
  private pairMode: 'prev' | 'next' = 'next';
  private isRtl = false;
  private swapped = false;
  private rotated = false;
  private barsVisible = true;
  private onClose?: () => void;

  private scale = 1;
  private tx = 0;
  private ty = 0;
  private renderToken = 0;
  private abortController: AbortController | null = null;
  private blobUrls: string[] = [];

  constructor(container: HTMLElement) {
    this.container = container;
  }

  public async show(opts: MangaSpreadShowOptions): Promise<void> {
    this.hide();

    const total = opts.book.sections?.length ?? 0;
    if (total < 2) return;

    this.book = opts.book;
    this.anchorIndex = Math.max(0, Math.min(total - 1, opts.currentIndex));
    this.isRtl = opts.isRtl;
    this.swapped = false;
    this.rotated = false;
    this.barsVisible = true;
    this.onClose = opts.onClose;

    if (opts.defaultPair === 'prev' && this.anchorIndex > 0) {
      this.pairMode = 'prev';
    } else if (opts.defaultPair === 'next' && this.anchorIndex < total - 1) {
      this.pairMode = 'next';
    } else {
      this.pairMode = this.anchorIndex > 0 ? 'prev' : 'next';
    }

    this.abortController = new AbortController();
    this.buildDom();
    this.bindInteractions(this.abortController.signal);
    await this.renderPair();
  }

  private buildDom(): void {
    const backdrop = document.createElement('div');
    backdrop.className = 'yj-spread-backdrop';

    const topBar = document.createElement('div');
    topBar.className = 'yj-spread-topbar';
    topBar.innerHTML = `
      <div id="yj-sp-title" style="font-size:14px; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">📖 大跨页拼接</div>
      <div style="display:flex; gap:8px; align-items:center; flex-shrink:0;">
        <button id="yj-sp-zoom-reset" class="yj-small-btn" style="display:none; background:#27272a; color:#fbbf24; border-color:#52525b;">100%</button>
        <button id="yj-sp-close" class="yj-small-btn" style="background:#27272a; color:#fff; border-color:#52525b;">✕ 退出</button>
      </div>
    `;

    const stage = document.createElement('div');
    stage.className = 'yj-spread-stage';

    const canvas = document.createElement('div');
    canvas.className = 'yj-spread-canvas';
    stage.appendChild(canvas);

    const bottomBar = document.createElement('div');
    bottomBar.className = 'yj-spread-bottombar';
    bottomBar.innerHTML = `
      <button id="yj-sp-prev" class="yj-stepper-btn">← 拼上一页</button>
      <button id="yj-sp-next" class="yj-stepper-btn">拼下一页 →</button>
      <button id="yj-sp-swap" class="yj-stepper-btn">⇄ 左右互换</button>
      <button id="yj-sp-rotate" class="yj-stepper-btn">🔄 横屏全景</button>
    `;

    backdrop.appendChild(stage);
    backdrop.appendChild(topBar);
    backdrop.appendChild(bottomBar);
    this.container.appendChild(backdrop);

    this.backdropEl = backdrop;
    this.stageEl = stage;
    this.canvasEl = canvas;
    this.topBarEl = topBar;
    this.bottomBarEl = bottomBar;
    this.titleEl = topBar.querySelector('#yj-sp-title');
    this.zoomBadgeEl = topBar.querySelector('#yj-sp-zoom-reset');

    topBar.querySelector('#yj-sp-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hide();
    });

    this.zoomBadgeEl?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.resetZoom();
    });

    bottomBar.querySelector('#yj-sp-prev')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.anchorIndex <= 0) return;
      if (this.pairMode !== 'prev') {
        this.pairMode = 'prev';
      } else if (this.anchorIndex > 1) {
        this.anchorIndex -= 1;
      }
      this.resetZoom();
      void this.renderPair();
    });

    bottomBar.querySelector('#yj-sp-next')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const total = this.book?.sections.length ?? 0;
      if (this.anchorIndex >= total - 1) return;
      if (this.pairMode !== 'next') {
        this.pairMode = 'next';
      } else if (this.anchorIndex < total - 2) {
        this.anchorIndex += 1;
      }
      this.resetZoom();
      void this.renderPair();
    });

    bottomBar.querySelector('#yj-sp-swap')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.swapped = !this.swapped;
      void this.renderPair();
    });

    bottomBar.querySelector('#yj-sp-rotate')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.rotated = !this.rotated;
      bottomBar.querySelector('#yj-sp-rotate')?.classList.toggle('primary', this.rotated);
      this.resetZoom();
      void this.renderPair();
    });
  }

  private getPairIndices(): { leftIdx: number; rightIdx: number; firstIdx: number; secondIdx: number } {
    const total = this.book?.sections.length ?? 2;
    let firstIdx: number;
    let secondIdx: number;

    if (this.pairMode === 'prev' && this.anchorIndex > 0) {
      firstIdx = this.anchorIndex - 1;
      secondIdx = this.anchorIndex;
    } else {
      firstIdx = Math.min(total - 2, this.anchorIndex);
      secondIdx = firstIdx + 1;
    }

    const rtlOrder = this.isRtl !== this.swapped;
    const leftIdx = rtlOrder ? secondIdx : firstIdx;
    const rightIdx = rtlOrder ? firstIdx : secondIdx;
    return { leftIdx, rightIdx, firstIdx, secondIdx };
  }

  private async renderPair(): Promise<void> {
    const book = this.book;
    const canvas = this.canvasEl;
    const stage = this.stageEl;
    if (!book || !canvas || !stage) return;

    const token = ++this.renderToken;
    const total = book.sections.length;
    const { leftIdx, rightIdx } = this.getPairIndices();

    if (this.titleEl) {
      this.titleEl.textContent = `📖 大跨页拼接 · 第 ${leftIdx + 1} 页 + 第 ${rightIdx + 1} 页`;
    }

    const prevBtn = this.bottomBarEl?.querySelector('#yj-sp-prev') as HTMLButtonElement | null;
    const nextBtn = this.bottomBarEl?.querySelector('#yj-sp-next') as HTMLButtonElement | null;
    if (prevBtn) prevBtn.disabled = this.anchorIndex <= 0 && this.pairMode === 'prev';
    if (nextBtn) nextBtn.disabled = this.anchorIndex >= total - 1 && this.pairMode === 'next';

    const stageW = stage.clientWidth || window.innerWidth;
    const stageH = stage.clientHeight || window.innerHeight;
    const availW = this.rotated ? stageH : stageW;
    const availH = this.rotated ? stageW : stageH;

    canvas.style.width = `${availW}px`;
    canvas.style.height = `${availH}px`;
    this.applyCanvasTransform();

    canvas.innerHTML = '';
    const leftHalf = document.createElement('div');
    leftHalf.className = 'yj-spread-half left';
    const rightHalf = document.createElement('div');
    rightHalf.className = 'yj-spread-half right';
    canvas.appendChild(leftHalf);
    canvas.appendChild(rightHalf);

    const halfW = Math.max(100, Math.floor(availW / 2));
    await Promise.all([
      this.renderHalf(leftHalf, leftIdx, halfW, availH, token),
      this.renderHalf(rightHalf, rightIdx, halfW, availH, token),
    ]);
  }

  private async renderHalf(
    halfEl: HTMLDivElement,
    sectionIndex: number,
    halfW: number,
    availH: number,
    token: number
  ): Promise<void> {
    const section = this.book?.sections?.[sectionIndex];
    if (!section) return;

    const loaded = await section.load();
    if (token !== this.renderToken || !this.backdropEl) return;

    const signal = this.abortController?.signal;

    if (typeof loaded === 'object' && loaded !== null && 'src' in loaded) {
      const iframe = this.createHalfIframe();
      halfEl.appendChild(iframe);
      await waitIframeLoad(iframe, loaded.src, signal);
      if (token !== this.renderToken) return;

      const doc = iframe.contentDocument;
      if (!doc) return;
      const dims = readViewportDims(doc);
      const scale = Math.min(halfW / dims.vw, availH / dims.vh);
      const w = Math.max(1, Math.round(dims.vw * scale));
      const h = Math.max(1, Math.round(dims.vh * scale));
      iframe.style.width = `${w}px`;
      iframe.style.height = `${h}px`;
      await loaded.onZoom?.({ doc, scale });
      return;
    }

    if (typeof loaded === 'string') {
      const iframe = this.createHalfIframe();
      iframe.style.width = `${halfW}px`;
      iframe.style.height = `${availH}px`;
      halfEl.appendChild(iframe);
      await waitIframeLoad(iframe, loaded, signal);
      if (token !== this.renderToken) return;

      const doc = iframe.contentDocument;
      if (!doc) return;

      const imgs = doc.querySelectorAll('img');
      const svgs = doc.querySelectorAll('svg');
      const textLen = doc.body?.textContent?.trim().length ?? 0;

      if (imgs.length === 1 && svgs.length === 0 && textLen < 30) {
        const src = imgs[0].currentSrc || imgs[0].src;
        if (src) {
          const img = document.createElement('img');
          img.src = src;
          img.alt = `第 ${sectionIndex + 1} 页`;
          img.draggable = false;
          img.style.cssText =
            'max-width:100%; max-height:100%; width:auto; height:auto; object-fit:contain; display:block;';
          iframe.src = 'about:blank';
          halfEl.replaceChildren(img);
          return;
        }
      }

      const firstSvg = svgs[0];
      if (firstSvg) {
        const cloned = firstSvg.cloneNode(true) as SVGSVGElement;
        if (!cloned.getAttribute('xmlns')) {
          cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        }
        const { vw, vh } = readSvgDims(firstSvg, doc);
        if (!cloned.getAttribute('viewBox')) {
          cloned.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
        }
        cloned.removeAttribute('width');
        cloned.removeAttribute('height');
        const svgBlob = new Blob([new XMLSerializer().serializeToString(cloned)], {
          type: 'image/svg+xml;charset=utf-8',
        });
        const svgUrl = URL.createObjectURL(svgBlob);
        this.blobUrls.push(svgUrl);
        const img = document.createElement('img');
        img.src = svgUrl;
        img.alt = `第 ${sectionIndex + 1} 页`;
        img.draggable = false;
        img.style.cssText =
          'max-width:100%; max-height:100%; width:100%; height:100%; object-fit:contain; display:block;';
        iframe.src = 'about:blank';
        halfEl.replaceChildren(img);
        return;
      }

      injectCss(
        doc,
        `html,body{margin:0!important;padding:4px!important;background:#111!important;color:#eee!important;} img{max-width:100%!important;height:auto!important;display:block!important;margin:0 auto!important;}`
      );
    }
  }

  private createHalfIframe(): HTMLIFrameElement {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts');
    iframe.setAttribute('scrolling', 'no');
    iframe.style.cssText = 'border:0; display:block; pointer-events:none; background:transparent;';
    return iframe;
  }

  private bindInteractions(signal: AbortSignal): void {
    const stage = this.stageEl;
    if (!stage) return;

    let mode: 'none' | 'pan' | 'pinch' = 'none';
    let startX = 0;
    let startY = 0;
    let startTx = 0;
    let startTy = 0;
    let startDist = 0;
    let startScale = 1;
    let tapStart: { x: number; y: number; t: number; moved: boolean } | null = null;
    let lastTap: { x: number; y: number; t: number } | null = null;

    stage.addEventListener(
      'touchstart',
      (e: TouchEvent) => {
        if (e.touches.length === 2) {
          mode = 'pinch';
          tapStart = null;
          startDist = Math.max(
            1,
            Math.hypot(
              e.touches[1].clientX - e.touches[0].clientX,
              e.touches[1].clientY - e.touches[0].clientY
            )
          );
          startScale = this.scale;
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (e.touches.length === 1) {
          const t = e.touches[0];
          tapStart = { x: t.clientX, y: t.clientY, t: Date.now(), moved: false };
          if (this.scale > 1.02) {
            mode = 'pan';
            startX = t.clientX;
            startY = t.clientY;
            startTx = this.tx;
            startTy = this.ty;
          } else {
            mode = 'none';
          }
        }
      },
      { passive: false, signal }
    );

    stage.addEventListener(
      'touchmove',
      (e: TouchEvent) => {
        if (mode === 'pinch' && e.touches.length >= 2) {
          if (e.cancelable) e.preventDefault();
          const dist = Math.hypot(
            e.touches[1].clientX - e.touches[0].clientX,
            e.touches[1].clientY - e.touches[0].clientY
          );
          this.scale = Math.max(1, Math.min(4, startScale * (dist / startDist)));
          this.applyCanvasTransform();
          return;
        }
        if (e.touches.length === 1) {
          const t = e.touches[0];
          if (tapStart && Math.hypot(t.clientX - tapStart.x, t.clientY - tapStart.y) > 10) {
            tapStart.moved = true;
          }
          if (mode === 'pan' && this.scale > 1.02) {
            if (e.cancelable) e.preventDefault();
            this.tx = startTx + (t.clientX - startX);
            this.ty = startTy + (t.clientY - startY);
            this.applyCanvasTransform();
          }
        }
      },
      { passive: false, signal }
    );

    stage.addEventListener(
      'touchend',
      (e: TouchEvent) => {
        if (mode === 'pinch') {
          if (e.touches.length === 0) mode = 'none';
          return;
        }
        mode = 'none';
        if (e.touches.length === 0 && tapStart && !tapStart.moved && Date.now() - tapStart.t < 280) {
          const now = Date.now();
          if (
            lastTap &&
            now - lastTap.t < 300 &&
            Math.hypot(tapStart.x - lastTap.x, tapStart.y - lastTap.y) < 28
          ) {
            lastTap = null;
            if (this.scale > 1.05) {
              this.resetZoom();
            } else {
              this.scale = 2.2;
              this.applyCanvasTransform();
            }
            return;
          }
          lastTap = { x: tapStart.x, y: tapStart.y, t: now };
        }
      },
      { passive: true, signal }
    );

    stage.addEventListener(
      'click',
      () => {
        this.barsVisible = !this.barsVisible;
        this.topBarEl?.classList.toggle('hidden', !this.barsVisible);
        this.bottomBarEl?.classList.toggle('hidden', !this.barsVisible);
      },
      { signal }
    );

    window.addEventListener(
      'resize',
      () => {
        void this.renderPair();
      },
      { signal }
    );
  }

  private resetZoom(): void {
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.applyCanvasTransform();
  }

  private applyCanvasTransform(): void {
    if (!this.canvasEl) return;
    const rot = this.rotated ? 'rotate(90deg) ' : '';
    this.canvasEl.style.transform = `translate3d(${this.tx.toFixed(1)}px, ${this.ty.toFixed(1)}px, 0) ${rot}scale(${this.scale.toFixed(3)})`;
    if (this.zoomBadgeEl) {
      if (this.scale > 1.05) {
        this.zoomBadgeEl.style.display = 'inline-block';
        this.zoomBadgeEl.textContent = `${Math.round(this.scale * 100)}% 还原`;
      } else {
        this.zoomBadgeEl.style.display = 'none';
      }
    }
  }

  public isOpen(): boolean {
    return this.backdropEl !== null;
  }

  public hide(): void {
    this.renderToken += 1;
    this.abortController?.abort();
    this.abortController = null;
    for (const u of this.blobUrls) URL.revokeObjectURL(u);
    this.blobUrls = [];
    this.backdropEl?.remove();
    this.backdropEl = null;
    this.stageEl = null;
    this.canvasEl = null;
    this.topBarEl = null;
    this.bottomBarEl = null;
    this.titleEl = null;
    this.zoomBadgeEl = null;
    this.book = null;
    this.onClose?.();
  }
}

function waitIframeLoad(iframe: HTMLIFrameElement, src: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    iframe.addEventListener('load', finish, { once: true });
    iframe.addEventListener('error', finish, { once: true });
    signal?.addEventListener('abort', finish, { once: true });
    iframe.src = src;
  });
}

function readViewportDims(doc: Document): { vw: number; vh: number } {
  const content = doc.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '';
  const wMatch = content.match(/width\s*=\s*([\d.]+)/i);
  const hMatch = content.match(/height\s*=\s*([\d.]+)/i);
  return {
    vw: wMatch ? parseFloat(wMatch[1]) || 800 : 800,
    vh: hMatch ? parseFloat(hMatch[1]) || 1200 : 1200,
  };
}

function readSvgDims(svg: SVGSVGElement, doc: Document): { vw: number; vh: number } {
  const vb = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/);
  if (vb && vb.length >= 4) {
    const w = parseFloat(vb[2]);
    const h = parseFloat(vb[3]);
    if (w > 0 && h > 0) return { vw: w, vh: h };
  }
  return readViewportDims(doc);
}

function injectCss(doc: Document, css: string): void {
  const head = doc.head ?? doc.documentElement;
  if (!head) return;
  let style = doc.getElementById('yj-spread-style') as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = 'yj-spread-style';
    head.appendChild(style);
  }
  style.textContent = css;
}
