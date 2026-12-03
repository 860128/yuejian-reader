export type CurlPaperTheme = 'light' | 'sepia' | 'mist' | 'dark' | 'bleed';

export interface CapturePageOptions {
  bg: string;
  fg: string;
  isFixedLayout: boolean;
  iframeOffset: { left: number; top: number; scaleX: number; scaleY: number };
  chapterTitle?: string;
  progressText?: string;
}

interface Point2D {
  x: number;
  y: number;
}

interface InteractiveCurlState {
  frontCanvas: HTMLCanvasElement;
  dir: 'next' | 'prev';
  x: number;
  y: number;
  smoothX: number;
  smoothY: number;
  paperTheme: CurlPaperTheme;
}

const PAPER_BACK_COLORS: Record<CurlPaperTheme, string> = {
  light: '#f8f7f3',
  sepia: '#ebe0c9',
  mist: '#d7e3db',
  dark: '#232328',
  bleed: '#1b1b20',
};

const DARK_THEMES = new Set<CurlPaperTheme>(['dark', 'bleed']);

const SKIP_TEXT_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'TEXTAREA',
  'HEAD',
  'TITLE',
]);

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * clamp(t, 0, 1)) - 1) / 2;
}

function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeWeReadTurn(t: number): number {
  return 0.65 * easeInOutSine(t) + 0.35 * easeInOutCubic(t);
}

function easeSoftOut(t: number): number {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 2.4);
}

function isTransparentColor(color: string): boolean {
  if (!color || color === 'transparent') return true;
  const match = color.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/i);
  if (match) {
    return parseFloat(match[1]) <= 0.01;
  }
  return false;
}

function isLowSurrogate(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}

function stepForward(text: string, index: number): number {
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index);
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      return index + 2;
    }
  }
  return index + 1;
}

function isSingleVisualLine(
  rects: DOMRectList,
  firstRect: DOMRect,
  fontSize: number
): boolean {
  if (rects.length === 0) return false;
  const tol = Math.max(4, firstRect.height * 0.5);
  const maxGap = Math.max(18, fontSize * 2);

  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (
      Math.abs(r.top - firstRect.top) > tol ||
      Math.abs(r.bottom - firstRect.bottom) > tol
    ) {
      return false;
    }
    if (i > 0) {
      const prev = rects[i - 1];
      const gap = Math.max(r.left - prev.right, prev.left - r.right);
      if (gap > maxGap) {
        return false;
      }
    }
  }
  return true;
}

function unionDomRects(rects: DOMRectList): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (r.width === 0 && r.height === 0) continue;
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }

  if (!Number.isFinite(left)) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function clipPolygonHalfPlane(
  poly: Point2D[],
  origin: Point2D,
  normal: Point2D,
  keepNonPositive: boolean
): Point2D[] {
  if (poly.length < 3) return [];

  const signedDist = (p: Point2D): number =>
    (p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y;

  const isInside = (d: number): boolean => (keepNonPositive ? d <= 0 : d >= 0);

  const output: Point2D[] = [];
  let prev = poly[poly.length - 1];
  let prevDist = signedDist(prev);
  let prevIn = isInside(prevDist);

  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i];
    const currDist = signedDist(curr);
    const currIn = isInside(currDist);

    if (currIn !== prevIn) {
      const denom = prevDist - currDist;
      const t = Math.abs(denom) > 1e-9 ? clamp(prevDist / denom, 0, 1) : 0;
      output.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      });
    }
    if (currIn) {
      output.push(curr);
    }

    prev = curr;
    prevDist = currDist;
    prevIn = currIn;
  }

  // Deduplicate adjacent near-identical vertices
  if (output.length < 3) return [];
  const cleaned: Point2D[] = [];
  for (let i = 0; i < output.length; i++) {
    const p = output[i];
    const last = cleaned[cleaned.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.05) {
      cleaned.push(p);
    }
  }
  if (
    cleaned.length > 1 &&
    Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].y - cleaned[cleaned.length - 1].y) <= 0.05
  ) {
    cleaned.pop();
  }
  return cleaned.length >= 3 ? cleaned : [];
}

function tracePolygon(ctx: CanvasRenderingContext2D, poly: Point2D[]): void {
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) {
    ctx.lineTo(poly[i].x, poly[i].y);
  }
  ctx.closePath();
}

function findPrimarySvg(doc: Document): Element | null {
  if (doc.documentElement?.localName?.toLowerCase() === 'svg') {
    return doc.documentElement;
  }
  const svgs = doc.querySelectorAll('svg');
  if (svgs.length === 0) return null;
  if (svgs.length === 1) return svgs[0];

  let best: Element = svgs[0];
  let bestArea = -1;
  for (let i = 0; i < svgs.length; i++) {
    const r = svgs[i].getBoundingClientRect();
    const area = r.width * r.height;
    if (area > bestArea) {
      bestArea = area;
      best = svgs[i];
    }
  }
  return best;
}

export class PageCurlEngine {
  #stageEl: HTMLElement | null = null;
  #overlayCanvas: HTMLCanvasElement | null = null;
  #svgCache = new WeakMap<Document, HTMLImageElement>();
  #blobUrls = new Set<string>();
  #rafId: number | null = null;
  #fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  #activeResolve: (() => void) | null = null;
  #interactiveState: InteractiveCurlState | null = null;

  isActive(): boolean {
    return Boolean(
      this.#rafId !== null ||
        this.#interactiveState !== null ||
        (this.#overlayCanvas && this.#overlayCanvas.style.display !== 'none')
    );
  }

  #clearTimers(): void {
    if (this.#rafId !== null) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
    if (this.#fallbackTimer !== null) {
      clearTimeout(this.#fallbackTimer);
      this.#fallbackTimer = null;
    }
  }

  mount(stageEl: HTMLElement): void {
    if (this.#overlayCanvas && this.#stageEl === stageEl) {
      return;
    }

    this.cancel();
    if (this.#overlayCanvas) {
      this.#overlayCanvas.remove();
      this.#overlayCanvas = null;
    }

    this.#stageEl = stageEl;
    if (window.getComputedStyle(stageEl).position === 'static') {
      stageEl.style.position = 'relative';
    }

    const canvas = document.createElement('canvas');
    canvas.className = 'yj-page-curl-canvas';
    Object.assign(canvas.style, {
      display: 'none',
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      zIndex: '20',
    });

    stageEl.appendChild(canvas);
    this.#overlayCanvas = canvas;
  }

  precacheDocumentSvg(doc: Document): void {
    if (this.#svgCache.has(doc)) return;

    const svgEl = findPrimarySvg(doc);
    if (!svgEl) return;

    try {
      let svgStr = new XMLSerializer().serializeToString(svgEl);
      if (!svgStr) return;

      if (!/\sxmlns\s*=/.test(svgStr)) {
        svgStr = svgStr.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
      }

      // Ensure explicit width/height if SVG relies purely on viewBox so naturalWidth resolves reliably
      const hasWidth = /\swidth\s*=/.test(svgStr.slice(0, svgStr.indexOf('>') + 1));
      const hasHeight = /\sheight\s*=/.test(svgStr.slice(0, svgStr.indexOf('>') + 1));
      if (!hasWidth || !hasHeight) {
        const vb = svgEl.getAttribute('viewBox');
        const rect = svgEl.getBoundingClientRect();
        let w = rect.width;
        let h = rect.height;
        if (vb) {
          const parts = vb.trim().split(/[\s,]+/).map(Number);
          if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
            w = parts[2];
            h = parts[3];
          }
        }
        if (w > 0 && h > 0) {
          svgStr = svgStr.replace(
            /<svg\b/,
            `<svg${hasWidth ? '' : ` width="${w}"`}${hasHeight ? '' : ` height="${h}"`}`
          );
        }
      }

      const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      this.#blobUrls.add(url);

      const img = new Image();
      img.decoding = 'sync';
      img.onload = () => {
        if (typeof img.decode === 'function') {
          void img.decode().catch(() => {});
        }
      };
      img.src = url;
      this.#svgCache.set(doc, img);
    } catch {
      // Ignore malformed SVG serialization errors
    }
  }

  captureCurrentPage(
    doc: Document | null,
    stageEl: HTMLElement,
    opts: CapturePageOptions
  ): HTMLCanvasElement {
    const stageRect = stageEl.getBoundingClientRect();
    const W = stageRect.width > 0 ? stageRect.width : stageEl.clientWidth || 1;
    const H = stageRect.height > 0 ? stageRect.height : stageEl.clientHeight || 1;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const frontCanvas = document.createElement('canvas');
    frontCanvas.width = Math.max(1, Math.round(W * dpr));
    frontCanvas.height = Math.max(1, Math.round(H * dpr));

    const ctx = frontCanvas.getContext('2d');
    if (!ctx) return frontCanvas;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = opts.bg;
    ctx.fillRect(0, 0, W, H);

    if (doc) {
      const { iframeOffset } = opts;
      const scaleX = iframeOffset.scaleX || 1;
      const scaleY = iframeOffset.scaleY || 1;

      const mapRect = (r: { left: number; top: number; width: number; height: number }) => ({
        x: iframeOffset.left + r.left * scaleX - stageRect.left,
        y: iframeOffset.top + r.top * scaleY - stageRect.top,
        w: r.width * scaleX,
        h: r.height * scaleY,
      });

      const intersectsStage = (x: number, y: number, w: number, h: number): boolean =>
        w > 0 && h > 0 && x + w > 0 && x < W && y + h > 0 && y < H;

      // 1. Draw any <canvas> elements (e.g., PDF.js pages)
      const canvases = doc.querySelectorAll('canvas');
      for (let i = 0; i < canvases.length; i++) {
        const cvs = canvases[i];
        if (cvs.width <= 0 || cvs.height <= 0) continue;
        const m = mapRect(cvs.getBoundingClientRect());
        if (!intersectsStage(m.x, m.y, m.w, m.h)) continue;
        try {
          ctx.drawImage(cvs, m.x, m.y, m.w, m.h);
        } catch {
          // Ignore tainted canvas
        }
      }

      // 2. Draw any visible <img> elements
      const imgs = doc.querySelectorAll('img');
      for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i];
        if (!img.complete || img.naturalWidth <= 0) continue;
        const imgStyle = doc.defaultView?.getComputedStyle(img);
        if (
          imgStyle &&
          (imgStyle.display === 'none' ||
            imgStyle.visibility === 'hidden' ||
            parseFloat(imgStyle.opacity) <= 0.01)
        ) {
          continue;
        }
        const m = mapRect(img.getBoundingClientRect());
        if (!intersectsStage(m.x, m.y, m.w, m.h)) continue;
        try {
          ctx.drawImage(img, m.x, m.y, m.w, m.h);
        } catch {
          // Ignore cross-origin / broken image
        }
      }

      // 3. Draw precached SVG image if available
      const cachedSvgImg = this.#svgCache.get(doc);
      if (cachedSvgImg && cachedSvgImg.complete && cachedSvgImg.naturalWidth > 0) {
        const svgEl = findPrimarySvg(doc);
        let rawRect = svgEl ? svgEl.getBoundingClientRect() : null;
        if (!rawRect || rawRect.width <= 0 || rawRect.height <= 0) {
          const fallbackW = doc.documentElement?.clientWidth || W / scaleX;
          const fallbackH = doc.documentElement?.clientHeight || H / scaleY;
          rawRect = new DOMRect(0, 0, fallbackW, fallbackH);
        }
        const m = mapRect(rawRect);
        if (intersectsStage(m.x, m.y, m.w, m.h)) {
          try {
            ctx.drawImage(cachedSvgImg, m.x, m.y, m.w, m.h);
          } catch {
            // Ignore SVG draw error
          }
        }
      }

      // 4. Draw reflowable/visible text nodes matching real DOM line rects
      if (doc.body) {
        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        const range = doc.createRange();
        const hasCachedSvg = Boolean(cachedSvgImg);

        const drawTextLine = (
          lineStr: string,
          rx: number,
          ry: number,
          rh: number
        ): void => {
          const cleaned = lineStr.replace(/[\r\n\t]+/g, ' ');
          if (!cleaned.trim()) return;
          if (Math.abs(scaleX - scaleY) > 0.02 && scaleY > 0) {
            ctx.save();
            ctx.translate(rx, ry + rh * 0.52);
            ctx.scale(scaleX / scaleY, 1);
            ctx.fillText(cleaned, 0, 0);
            ctx.restore();
          } else {
            ctx.fillText(cleaned, rx, ry + rh * 0.52);
          }
        };

        let currentNode: Node | null;
        while ((currentNode = walker.nextNode()) !== null) {
          const textNode = currentNode as Text;
          const text = textNode.nodeValue;
          if (!text || !text.trim()) continue;

          const parent = textNode.parentElement;
          if (!parent || SKIP_TEXT_TAGS.has(parent.tagName)) continue;
          if (hasCachedSvg && parent.closest('svg')) continue;

          const style = doc.defaultView?.getComputedStyle(parent) ?? window.getComputedStyle(parent);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const opacity = parseFloat(style.opacity);
          if (Number.isFinite(opacity) && opacity <= 0.01) continue;
          if (isTransparentColor(style.color)) continue;

          if (style.display !== 'contents') {
            const pm = mapRect(parent.getBoundingClientRect());
            if (!intersectsStage(pm.x, pm.y, pm.w, pm.h)) continue;
          }

          range.selectNodeContents(textNode);
          const fullRects = range.getClientRects();
          if (fullRects.length === 0) continue;

          // Quick visibility check across all rects before binary searching
          let anyVisible = false;
          for (let i = 0; i < fullRects.length; i++) {
            const rm = mapRect(fullRects[i]);
            if (intersectsStage(rm.x, rm.y, rm.w, rm.h)) {
              anyVisible = true;
              break;
            }
          }
          if (!anyVisible) continue;

          const rawFontSize = parseFloat(style.fontSize) || 16;
          const scaledFontSize = Math.max(1, rawFontSize * scaleY);
          const fontStyle = style.fontStyle || 'normal';
          const fontWeight = style.fontWeight || 'normal';
          const fontFamily = style.fontFamily || 'sans-serif';

          ctx.font = `${fontStyle} ${fontWeight} ${scaledFontSize}px ${fontFamily}`;
          ctx.fillStyle = style.color || opts.fg;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';

          if (fullRects.length === 1) {
            const rm = mapRect(fullRects[0]);
            if (intersectsStage(rm.x, rm.y, rm.w, rm.h)) {
              drawTextLine(text, rm.x, rm.y, rm.h);
            }
            continue;
          }

          // Multi-line text node: binary search each line's exact character span
          const len = text.length;
          let pos = 0;
          while (pos < len) {
            const nextPos = stepForward(text, pos);
            range.setStart(textNode, pos);
            range.setEnd(textNode, nextPos);
            const charRects = range.getClientRects();

            if (
              charRects.length === 0 ||
              (charRects[0].width === 0 && charRects[0].height === 0)
            ) {
              pos = nextPos;
              continue;
            }

            const firstRect = charRects[0];
            let lo = nextPos;
            let hi = len;
            let best = nextPos;
            let bestRects: DOMRectList = charRects;

            while (lo <= hi) {
              let mid = (lo + hi) >> 1;
              if (isLowSurrogate(text, mid)) {
                mid = mid + 1 <= hi ? mid + 1 : mid - 1;
              }
              if (mid < lo) break;

              range.setStart(textNode, pos);
              range.setEnd(textNode, mid);
              const subRects = range.getClientRects();
              if (isSingleVisualLine(subRects, firstRect, rawFontSize)) {
                best = mid;
                bestRects = subRects;
                lo = mid + 1;
              } else {
                hi = mid - 1;
              }
            }

            const lineBox = unionDomRects(bestRects);
            const lm = mapRect(lineBox);
            if (intersectsStage(lm.x, lm.y, lm.w, lm.h)) {
              drawTextLine(text.slice(pos, best), lm.x, lm.y, lm.h);
            }

            pos = best;
          }
        }
      }
    }

    // 5. Subtle footer (chapterTitle left, progressText right)
    if (opts.chapterTitle || opts.progressText) {
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = opts.fg;
      ctx.font =
        '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif';
      ctx.textBaseline = 'bottom';

      const padX = 20;
      const footerY = H - 10;
      let progressWidth = 0;

      if (opts.progressText) {
        ctx.textAlign = 'right';
        ctx.fillText(opts.progressText, W - padX, footerY);
        progressWidth = ctx.measureText(opts.progressText).width;
      }

      if (opts.chapterTitle) {
        ctx.textAlign = 'left';
        const maxTitleWidth = Math.max(
          0,
          W - padX * 2 - (opts.progressText ? progressWidth + 16 : 0)
        );
        if (maxTitleWidth > 20) {
          let title = opts.chapterTitle;
          if (ctx.measureText(title).width > maxTitleWidth) {
            while (title.length > 1 && ctx.measureText(`${title}…`).width > maxTitleWidth) {
              title = title.slice(0, -1);
            }
            title = `${title}…`;
          }
          ctx.fillText(title, padX, footerY);
        }
      }

      ctx.restore();
    }

    return frontCanvas;
  }

  renderCurlFrame(
    frontCanvas: HTMLCanvasElement,
    dir: 'next' | 'prev',
    touchX: number,
    touchY: number,
    paperTheme: CurlPaperTheme
  ): void {
    this.#renderCurlInternal(frontCanvas, dir, touchX, touchY, paperTheme, false);
  }

  #getStageMetrics(frontCanvas: HTMLCanvasElement): { W: number; H: number; dpr: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.#stageEl) {
      const rect = this.#stageEl.getBoundingClientRect();
      const W = rect.width > 0 ? rect.width : this.#stageEl.clientWidth || frontCanvas.width / dpr;
      const H = rect.height > 0 ? rect.height : this.#stageEl.clientHeight || frontCanvas.height / dpr;
      if (W > 0 && H > 0) {
        return { W, H, dpr };
      }
    }
    return {
      W: Math.max(1, frontCanvas.width / dpr),
      H: Math.max(1, frontCanvas.height / dpr),
      dpr,
    };
  }

  #computeCornerY(touchY: number, H: number): number {
    const ny = clamp(touchY / Math.max(1, H), 0, 1);
    if (ny < 0.45) {
      const t = smoothstep(0.45, 0.15, ny);
      return touchY * (1 - t);
    }
    const t = smoothstep(0.45, 0.75, ny);
    return touchY * (1 - t) + H * t;
  }

  #renderCurlInternal(
    frontCanvas: HTMLCanvasElement,
    dir: 'next' | 'prev',
    touchX: number,
    touchY: number,
    paperTheme: CurlPaperTheme,
    allowFullExit: boolean
  ): void {
    const canvas = this.#overlayCanvas;
    if (!canvas) return;

    const { W, H, dpr } = this.#getStageMetrics(frontCanvas);
    const targetW = Math.max(1, Math.round(W * dpr));
    const targetH = Math.max(1, Math.round(H * dpr));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    if (canvas.style.display !== 'block') {
      canvas.style.display = 'block';
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Corner anchor C and clamped drag point A
    const cx = dir === 'next' ? W : 0;
    const ay = clamp(touchY, 0, H);
    const cy = this.#computeCornerY(ay, H);

    let ax: number;
    if (allowFullExit) {
      ax = dir === 'next'
        ? clamp(touchX, -W * 1.18, W)
        : clamp(touchX, 0, W * 2.18);
    } else {
      ax = dir === 'next'
        ? clamp(touchX, -W * 0.85, W * 0.99)
        : clamp(touchX, W * 0.01, W * 1.85);
    }

    const vx = cx - ax;
    const vy = cy - ay;
    const dist = Math.hypot(vx, vy);

    if (dist < 0.5) {
      ctx.drawImage(frontCanvas, 0, 0, W, H);
      return;
    }

    const normal: Point2D = { x: vx / dist, y: vy / dist };
    const midpoint: Point2D = { x: (ax + cx) * 0.5, y: (ay + cy) * 0.5 };

    const pageRect: Point2D[] = [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H },
      { x: 0, y: H },
    ];

    const unpeeledPoly = clipPolygonHalfPlane(pageRect, midpoint, normal, true);
    const peeledPoly = clipPolygonHalfPlane(pageRect, midpoint, normal, false);

    // Layer 1: Unpeeled front page (half-plane dot(P - M, n) <= 0)
    if (unpeeledPoly.length >= 3) {
      ctx.save();
      tracePolygon(ctx, unpeeledPoly);
      ctx.clip();
      ctx.drawImage(frontCanvas, 0, 0, W, H);
      ctx.restore();
    }

    // Layer 2: Cast shadow on revealed live page underneath (half-plane dot(P - M, n) > 0)
    if (peeledPoly.length >= 3) {
      const shadowWidth = Math.max(4, Math.min(64, dist * 0.35));
      ctx.save();
      tracePolygon(ctx, peeledPoly);
      ctx.clip();
      const grad = ctx.createLinearGradient(
        midpoint.x,
        midpoint.y,
        midpoint.x + normal.x * shadowWidth,
        midpoint.y + normal.y * shadowWidth
      );
      grad.addColorStop(0, 'rgba(0, 0, 0, 0.34)');
      grad.addColorStop(0.38, 'rgba(0, 0, 0, 0.14)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // Layer 3: Curled paper back flap
    if (peeledPoly.length >= 3) {
      let maxFlapDepth = 0;
      const reflectedPoly: Point2D[] = peeledPoly.map((p) => {
        const d = (p.x - midpoint.x) * normal.x + (p.y - midpoint.y) * normal.y;
        if (d > maxFlapDepth) maxFlapDepth = d;
        return {
          x: p.x - 2 * d * normal.x,
          y: p.y - 2 * d * normal.y,
        };
      });

      const backColor = PAPER_BACK_COLORS[paperTheme] ?? PAPER_BACK_COLORS.light;
      const isDark = DARK_THEMES.has(paperTheme);

      // Soft outer drop shadow from the curled flap onto Layer 1
      if (unpeeledPoly.length >= 3) {
        ctx.save();
        tracePolygon(ctx, unpeeledPoly);
        ctx.clip();
        ctx.shadowColor = isDark ? 'rgba(0, 0, 0, 0.42)' : 'rgba(0, 0, 0, 0.28)';
        ctx.shadowBlur = Math.min(22, Math.max(6, dist * 0.06));
        ctx.shadowOffsetX = -normal.x * 4;
        ctx.shadowOffsetY = -normal.y * 4;
        ctx.fillStyle = backColor;
        tracePolygon(ctx, reflectedPoly);
        ctx.fill();
        ctx.restore();
      }

      // Flap surface: paper back + translucent reverse-print + cylindrical lighting
      ctx.save();
      tracePolygon(ctx, reflectedPoly);
      ctx.clip();

      // Solid paper-back base
      ctx.fillStyle = backColor;
      ctx.fill();

      // Reflected frontCanvas at 0.14 alpha (subtle reverse-print)
      const k = midpoint.x * normal.x + midpoint.y * normal.y;
      const a = 1 - 2 * normal.x * normal.x;
      const b = -2 * normal.x * normal.y;
      const c = b;
      const d = 1 - 2 * normal.y * normal.y;
      const e = 2 * k * normal.x;
      const f = 2 * k * normal.y;

      ctx.save();
      ctx.transform(a, b, c, d, e, f);
      ctx.globalAlpha = 0.14;
      ctx.drawImage(frontCanvas, 0, 0, W, H);
      ctx.restore();

      // Cylindrical crease-to-ridge-to-edge lighting gradient perpendicular to L
      const depth = Math.max(4, maxFlapDepth);
      const cylGrad = ctx.createLinearGradient(
        midpoint.x,
        midpoint.y,
        midpoint.x - normal.x * depth,
        midpoint.y - normal.y * depth
      );
      if (isDark) {
        cylGrad.addColorStop(0, 'rgba(0, 0, 0, 0.30)');
        cylGrad.addColorStop(0.22, 'rgba(255, 255, 255, 0.08)');
        cylGrad.addColorStop(0.65, 'rgba(0, 0, 0, 0)');
        cylGrad.addColorStop(1, 'rgba(0, 0, 0, 0.14)');
      } else {
        cylGrad.addColorStop(0, 'rgba(0, 0, 0, 0.18)');
        cylGrad.addColorStop(0.22, 'rgba(255, 255, 255, 0.30)');
        cylGrad.addColorStop(0.65, 'rgba(0, 0, 0, 0)');
        cylGrad.addColorStop(1, 'rgba(0, 0, 0, 0.08)');
      }
      ctx.fillStyle = cylGrad;
      tracePolygon(ctx, reflectedPoly);
      ctx.fill();

      ctx.restore();
    }
  }

  playAutoTurn(
    frontCanvas: HTMLCanvasElement,
    dir: 'next' | 'prev',
    paperTheme: CurlPaperTheme,
    durationMs = 480
  ): Promise<void> {
    this.cancel();

    const { W, H } = this.#getStageMetrics(frontCanvas);
    if (durationMs <= 0) {
      this.#hideOverlay();
      return Promise.resolve();
    }

    const startX = dir === 'next' ? W * 0.985 : W * 0.015;
    const endX = dir === 'next' ? -W * 1.12 : W * 2.12;
    const startY = H * 0.72;
    const endY = H * 0.66;

    return new Promise<void>((resolve) => {
      this.#activeResolve = resolve;
      const startTime = performance.now();
      let finished = false;

      const complete = () => {
        if (finished) return;
        finished = true;
        this.#clearTimers();
        this.#activeResolve = null;
        this.#hideOverlay();
        resolve();
      };

      // Paint first frame synchronously so canvas is immediately visible
      try {
        this.#renderCurlInternal(frontCanvas, dir, startX, startY, paperTheme, true);
      } catch {
        complete();
        return;
      }

      this.#fallbackTimer = setTimeout(complete, durationMs + 160);

      const step = (now: number) => {
        if (finished) return;
        const rawT = clamp((now - startTime) / durationMs, 0, 1);
        const eased = easeWeReadTurn(rawT);

        const x = startX + (endX - startX) * eased;
        const arcLift = Math.sin(eased * Math.PI) * (-H * 0.045);
        const y = startY + (endY - startY) * eased + arcLift;

        try {
          this.#renderCurlInternal(frontCanvas, dir, x, y, paperTheme, true);
        } catch {
          complete();
          return;
        }

        if (rawT < 1) {
          this.#rafId = requestAnimationFrame(step);
        } else {
          complete();
        }
      };

      this.#rafId = requestAnimationFrame(step);
    });
  }

  beginInteractiveTurn(
    frontCanvas: HTMLCanvasElement,
    dir: 'next' | 'prev',
    startX: number,
    startY: number,
    paperTheme: CurlPaperTheme
  ): void {
    this.cancel();
    this.#interactiveState = {
      frontCanvas,
      dir,
      x: startX,
      y: startY,
      smoothX: startX,
      smoothY: startY,
      paperTheme,
    };
    this.renderCurlFrame(frontCanvas, dir, startX, startY, paperTheme);
  }

  updateInteractiveTurn(x: number, y: number): void {
    const state = this.#interactiveState;
    if (!state) return;
    state.smoothX += (x - state.smoothX) * 0.55;
    state.smoothY += (y - state.smoothY) * 0.45;
    state.x = state.smoothX;
    state.y = state.smoothY;
    this.renderCurlFrame(state.frontCanvas, state.dir, state.smoothX, state.smoothY, state.paperTheme);
  }

  finishInteractiveTurn(commit: boolean, releaseVelocity = 0): Promise<void> {
    const state = this.#interactiveState;
    this.#interactiveState = null;

    if (!state) {
      this.#hideOverlay();
      return Promise.resolve();
    }

    const { frontCanvas, dir, smoothX: startX, smoothY: startY, paperTheme } = state;
    const { W, H } = this.#getStageMetrics(frontCanvas);

    const clampedStartX =
      dir === 'next'
        ? clamp(startX, -W * 0.85, W * 0.99)
        : clamp(startX, W * 0.01, W * 1.85);
    const clampedStartY = clamp(startY, 0, H);

    let endX: number;
    let endY: number;
    let durationMs: number;

    if (commit) {
      endX = dir === 'next' ? -W * 1.12 : W * 2.12;
      endY = clamp(clampedStartY, H * 0.15, H * 0.85);
      const remaining = Math.abs(endX - clampedStartX) / Math.max(1, W * 2.12);
      const velocityFactor = clamp(1 - Math.max(0, releaseVelocity) * 0.22, 0.68, 1.0);
      durationMs = Math.round(clamp(remaining * 520 * velocityFactor, 260, 480));
    } else {
      endX = dir === 'next' ? W : 0;
      endY = this.#computeCornerY(clampedStartY, H);
      const returnDist = Math.abs(endX - clampedStartX) / Math.max(1, W);
      durationMs = Math.round(clamp(returnDist * 380, 200, 340));
    }

    return new Promise<void>((resolve) => {
      this.#activeResolve = resolve;
      const startTime = performance.now();
      let finished = false;

      const complete = () => {
        if (finished) return;
        finished = true;
        this.#clearTimers();
        this.#activeResolve = null;
        this.#hideOverlay();
        resolve();
      };

      this.#fallbackTimer = setTimeout(complete, durationMs + 160);

      const step = (now: number) => {
        if (finished) return;
        const rawT = clamp((now - startTime) / durationMs, 0, 1);
        const eased = easeSoftOut(rawT);

        const x = clampedStartX + (endX - clampedStartX) * eased;
        const y = clampedStartY + (endY - clampedStartY) * eased;

        try {
          this.#renderCurlInternal(frontCanvas, dir, x, y, paperTheme, true);
        } catch {
          complete();
          return;
        }

        if (rawT < 1) {
          this.#rafId = requestAnimationFrame(step);
        } else {
          complete();
        }
      };

      this.#rafId = requestAnimationFrame(step);
    });
  }

  cancel(): void {
    this.#clearTimers();
    this.#interactiveState = null;
    if (this.#activeResolve) {
      const resolve = this.#activeResolve;
      this.#activeResolve = null;
      resolve();
    }
    this.#hideOverlay();
  }

  destroy(): void {
    this.cancel();
    for (const url of this.#blobUrls) {
      URL.revokeObjectURL(url);
    }
    this.#blobUrls.clear();
    if (this.#overlayCanvas) {
      this.#overlayCanvas.remove();
      this.#overlayCanvas = null;
    }
    this.#stageEl = null;
  }

  #hideOverlay(): void {
    if (this.#overlayCanvas && this.#overlayCanvas.style.display !== 'none') {
      this.#overlayCanvas.style.display = 'none';
    }
  }
}
