const XHTML_NS = 'http://www.w3.org/1999/xhtml';

export type OverscrollDirection = 'next' | 'prev';
export type OverscrollAction = 'ignore' | 'arm' | 'trigger';

export interface ScrolledChapterNavOptions {
  enabled: boolean;
  hasPrevSection: boolean;
  hasNextSection: boolean;
  prevTitle: string;
  nextTitle: string;
  isFinished: boolean;
  onPrevSection: () => void;
  onNextSection: () => void;
  onFinishBook: () => void;
}

/**
 * Guards wheel overscroll auto-advance at chapter boundaries in `flow: 'scrolled'` mode.
 * Requires a deliberate second push after reaching the edge and enforces a post-turn
 * cooldown so momentum inertia does not skip multiple chapters at once.
 */
export class ScrolledOverscrollGuard {
  private lastSectionChangeAt = 0;
  private lastNormalScrollAt = 0;
  private lastEdgeAt = 0;
  private armedAt = 0;
  private pendingDir: OverscrollDirection | null = null;
  private hits = 0;
  private accumDelta = 0;

  markSectionChanged(now = Date.now()): void {
    this.lastSectionChangeAt = now;
    this.resetPending();
  }

  noteNormalScroll(now = Date.now()): void {
    this.lastNormalScrollAt = now;
    this.resetPending();
  }

  resetPending(): void {
    this.pendingDir = null;
    this.hits = 0;
    this.accumDelta = 0;
    this.armedAt = 0;
    this.lastEdgeAt = 0;
  }

  onWheelAtEdge(dir: OverscrollDirection, absDeltaY: number, now = Date.now()): OverscrollAction {
    if (now - this.lastSectionChangeAt < 900) {
      return 'ignore';
    }
    if (absDeltaY < 10) {
      return 'ignore';
    }

    if (this.pendingDir !== dir || now - this.lastEdgeAt > 1600) {
      this.pendingDir = dir;
      this.hits = 1;
      this.accumDelta = absDeltaY;
      this.armedAt = now;
      this.lastEdgeAt = now;
      return 'arm';
    }

    // First edge event right after active chapter scrolling arms without turning immediately,
    // so slamming into the end of a chapter prompts the user instead of jumping abruptly.
    if (now - this.lastNormalScrollAt < 280) {
      this.hits = 1;
      this.accumDelta = absDeltaY;
      this.armedAt = now;
      this.lastEdgeAt = now;
      return 'arm';
    }

    this.hits += 1;
    this.accumDelta += absDeltaY;
    this.lastEdgeAt = now;

    if (
      (this.hits >= 2 && this.accumDelta >= 120) ||
      (now - this.armedAt >= 260 && this.accumDelta >= 80)
    ) {
      this.markSectionChanged(now);
      return 'trigger';
    }

    return 'arm';
  }
}

function createHtmlEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K
): HTMLElementTagNameMap[K] {
  return doc.createElementNS(XHTML_NS, tag) as unknown as HTMLElementTagNameMap[K];
}

function bindNavButton(btn: HTMLButtonElement, handler: () => void): void {
  const stopOnly = (e: Event) => {
    e.stopPropagation();
  };
  btn.addEventListener('pointerdown', stopOnly);
  btn.addEventListener('pointerup', stopOnly);
  btn.addEventListener('touchstart', stopOnly, { passive: true });
  btn.addEventListener('touchend', stopOnly, { passive: true });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handler();
  });
}

/**
 * Injects or cleans up inline chapter-start / chapter-end navigation cards in a scrolled
 * section document. Uses XHTML-namespace elements and avoids `<p>` tags so QidianOverlay
 * paragraph badges never attach to navigation UI.
 */
export function syncScrolledChapterNavInDoc(doc: Document, opts: ScrolledChapterNavOptions): void {
  doc.querySelectorAll('[data-yj-scrolled-nav]').forEach((el) => el.remove());

  if (!opts.enabled || !doc.body) {
    return;
  }

  if (opts.hasPrevSection) {
    const topNav = createHtmlEl(doc, 'div');
    topNav.className = 'yj-scrolled-chapter-nav yj-scrolled-chapter-top';
    topNav.setAttribute('data-yj-scrolled-nav', 'top');
    topNav.setAttribute('data-yj-ui', 'true');

    const prevBtn = createHtmlEl(doc, 'button');
    prevBtn.type = 'button';
    prevBtn.className = 'yj-scrolled-prev-btn';
    prevBtn.textContent = opts.prevTitle ? `↑ 上一章 · ${opts.prevTitle}` : '↑ 上一章';
    bindNavButton(prevBtn, opts.onPrevSection);

    const topHint = createHtmlEl(doc, 'span');
    topHint.className = 'yj-scrolled-hint';
    topHint.setAttribute('data-default-hint', '');
    topHint.textContent = '';

    topNav.appendChild(prevBtn);
    topNav.appendChild(topHint);
    doc.body.insertBefore(topNav, doc.body.firstChild);
  }

  const bottomNav = createHtmlEl(doc, 'div');
  bottomNav.className = 'yj-scrolled-chapter-nav yj-scrolled-chapter-footer';
  bottomNav.setAttribute('data-yj-scrolled-nav', 'bottom');
  bottomNav.setAttribute('data-yj-ui', 'true');

  const divider = createHtmlEl(doc, 'div');
  divider.className = 'yj-scrolled-divider';
  const dividerLabel = createHtmlEl(doc, 'span');
  dividerLabel.textContent = opts.hasNextSection ? '本章已读完' : '🎉 已读至全书末尾';
  divider.appendChild(dividerLabel);
  bottomNav.appendChild(divider);

  if (opts.hasNextSection) {
    const nextBtn = createHtmlEl(doc, 'button');
    nextBtn.type = 'button';
    nextBtn.className = 'yj-scrolled-next-btn';
    nextBtn.textContent = opts.nextTitle ? `下一章 · ${opts.nextTitle} →` : '下一章 →';
    bindNavButton(nextBtn, opts.onNextSection);
    bottomNav.appendChild(nextBtn);

    const hint = createHtmlEl(doc, 'span');
    hint.className = 'yj-scrolled-hint';
    const defaultHint = '继续向下滚动也可自动进入下一章';
    hint.setAttribute('data-default-hint', defaultHint);
    hint.textContent = defaultHint;
    bottomNav.appendChild(hint);
  } else {
    const finishBtn = createHtmlEl(doc, 'button');
    finishBtn.type = 'button';
    finishBtn.className = 'yj-scrolled-next-btn is-finish';
    finishBtn.textContent = opts.isFinished ? '✓ 已标记读完' : '标记为已读完';
    bindNavButton(finishBtn, opts.onFinishBook);
    bottomNav.appendChild(finishBtn);
  }

  doc.body.appendChild(bottomNav);
}

/**
 * Updates the armed/pull visual hint on top or bottom scrolled navigation cards.
 */
export function setScrolledNavArmed(
  doc: Document | null | undefined,
  dir: OverscrollDirection | null,
  customText?: string
): void {
  if (!doc) return;
  const topNav = doc.querySelector('[data-yj-scrolled-nav="top"]');
  const bottomNav = doc.querySelector('[data-yj-scrolled-nav="bottom"]');

  if (topNav) {
    const armed = dir === 'prev';
    topNav.classList.toggle('is-armed', armed);
    const hint = topNav.querySelector('.yj-scrolled-hint');
    if (hint) {
      hint.textContent = armed
        ? customText ?? '再向上滚一下，返回上一章 ↑'
        : hint.getAttribute('data-default-hint') ?? '';
    }
  }

  if (bottomNav) {
    const armed = dir === 'next';
    bottomNav.classList.toggle('is-armed', armed);
    const hint = bottomNav.querySelector('.yj-scrolled-hint');
    if (hint) {
      hint.textContent = armed
        ? customText ?? '再向下滚一下，立即进入下一章 ↓'
        : hint.getAttribute('data-default-hint') ?? '';
    }
  }
}
