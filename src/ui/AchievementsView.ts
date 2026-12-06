import type { AchievementCategory, UserProfile } from '../types/models';
import { getUserProfile, saveUserProfile } from '../services/db';
import {
  ACHIEVEMENT_CATEGORIES,
  AchievementSummary,
  EvaluatedAchievement,
  RARITY_META,
  loadAchievementSummary,
  recordAchievementAction,
} from '../services/achievements';

export interface AchievementsCallbacks {
  onClose: () => void;
  onProfileUpdated?: () => void;
}

type StatusFilter = 'all' | 'unlocked' | 'locked';

const ACH_VIEW_STYLE_ID = 'yj-achievements-view-styles';

function ensureAchievementsStyles(): void {
  if (document.getElementById(ACH_VIEW_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = ACH_VIEW_STYLE_ID;
  style.textContent = `
    .yj-ach-shell {
      position: fixed;
      inset: 0;
      z-index: 440;
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .yj-ach-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: calc(10px + env(safe-area-inset-top)) 14px 10px;
      background: var(--yj-card-bg);
      border-bottom: 1px solid var(--yj-border);
      flex-shrink: 0;
    }
    .yj-ach-back-btn {
      min-width: 56px;
      height: 36px;
      padding: 0 8px;
      border-radius: 10px;
      border: none;
      background: transparent;
      color: var(--yj-text-primary);
      font-size: 15px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
    }
    .yj-ach-top-title {
      font-size: 17px;
      font-weight: 700;
      color: var(--yj-text-primary);
    }
    .yj-ach-pay-btn {
      height: 32px;
      padding: 0 11px;
      border-radius: 999px;
      border: 1px solid rgba(245, 158, 11, 0.5);
      background: linear-gradient(135deg, rgba(245, 158, 11, 0.16), rgba(234, 179, 8, 0.08));
      color: #d97706;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      flex-shrink: 0;
      white-space: nowrap;
    }
    body.app-dark .yj-ach-pay-btn {
      color: #fbbf24;
    }
    .yj-ach-pay-btn.done {
      border-color: rgba(16, 185, 129, 0.42);
      background: rgba(16, 185, 129, 0.12);
      color: #059669;
    }
    body.app-dark .yj-ach-pay-btn.done {
      color: #34d399;
    }
    .yj-ach-scroll {
      flex: 1;
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      padding: 14px 16px calc(32px + env(safe-area-inset-bottom));
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .yj-ach-scroll > * {
      flex-shrink: 0;
    }
    .yj-ach-hero {
      background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
      color: #f8fafc;
      border-radius: 18px;
      padding: 16px;
      border: 1px solid rgba(245, 158, 11, 0.35);
      box-shadow: 0 10px 24px rgba(15, 23, 42, 0.24);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .yj-ach-hero-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .yj-ach-shield {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .yj-ach-shield-badge {
      width: 54px;
      height: 54px;
      border-radius: 15px;
      background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%);
      color: #ffffff;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      box-shadow: 0 6px 16px rgba(245, 158, 11, 0.36);
      flex-shrink: 0;
    }
    .yj-ach-shield-pts {
      font-size: 18px;
      line-height: 1.05;
      font-variant-numeric: tabular-nums;
    }
    .yj-ach-shield-unit {
      font-size: 10px;
      opacity: 0.92;
    }
    .yj-ach-rank-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .yj-ach-rank-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(245, 158, 11, 0.2);
      border: 1px solid rgba(251, 191, 36, 0.42);
      color: #fde68a;
      font-size: 12px;
      font-weight: 700;
    }
    .yj-ach-rank-rep {
      font-size: 12px;
      color: #94a3b8;
    }
    .yj-ach-count-meta {
      font-size: 12px;
      color: #cbd5e1;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    .yj-ach-progress-track {
      width: 100%;
      height: 8px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.14);
      overflow: hidden;
    }
    .yj-ach-progress-fill {
      height: 100%;
      border-radius: 999px;
      background: linear-gradient(90deg, #fbbf24 0%, #f59e0b 100%);
      transition: width 0.25s ease;
    }
    .yj-ach-hero-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-top: 10px;
      border-top: 1px solid rgba(255, 255, 255, 0.12);
      flex-wrap: wrap;
    }
    .yj-ach-equipped-label {
      font-size: 13px;
      color: #e2e8f0;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .yj-ach-equipped-val {
      color: #fbbf24;
      font-weight: 700;
    }
    .yj-ach-title-btn {
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.24);
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .yj-ach-cat-row {
      display: flex;
      gap: 8px;
      overflow-x: auto;
      padding: 2px 0;
      scrollbar-width: none;
    }
    .yj-ach-cat-row::-webkit-scrollbar {
      display: none;
    }
    .yj-ach-cat-pill {
      flex-shrink: 0;
      border: 1px solid var(--yj-border);
      background: var(--yj-card-bg);
      color: var(--yj-text-secondary);
      border-radius: 999px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s ease;
    }
    .yj-ach-cat-pill.active {
      background: var(--yj-primary);
      border-color: var(--yj-primary);
      color: #ffffff;
    }
    .yj-ach-status-seg {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      background: var(--yj-hover);
      padding: 3px;
      border-radius: 999px;
      gap: 3px;
    }
    .yj-ach-status-btn {
      border: none;
      background: transparent;
      color: var(--yj-text-secondary);
      padding: 6px 8px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .yj-ach-status-btn.active {
      background: var(--yj-card-bg);
      color: var(--yj-primary);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
    }
    .yj-ach-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .yj-ach-card {
      background: var(--yj-card-bg);
      border: 1px solid var(--yj-border);
      border-left-width: 4px;
      border-radius: 14px;
      padding: 13px 14px;
      box-shadow: var(--yj-shadow);
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .yj-ach-card.locked {
      opacity: 0.78;
    }
    .yj-ach-card-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
    }
    .yj-ach-card-left {
      display: flex;
      align-items: flex-start;
      gap: 11px;
      min-width: 0;
      flex: 1;
    }
    .yj-ach-icon-box {
      width: 40px;
      height: 40px;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 21px;
      flex-shrink: 0;
    }
    .yj-ach-card.locked .yj-ach-icon-box {
      filter: grayscale(0.75);
    }
    .yj-ach-title-line {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .yj-ach-card-title {
      font-size: 15px;
      font-weight: 700;
      color: var(--yj-text-primary);
    }
    .yj-ach-rarity-tag {
      font-size: 10px;
      font-weight: 700;
      padding: 2px 6px;
      border-radius: 999px;
      line-height: 1.2;
    }
    .yj-ach-card-desc {
      font-size: 12.5px;
      color: var(--yj-text-secondary);
      line-height: 1.45;
      margin-top: 3px;
    }
    .yj-ach-pts-pill {
      padding: 4px 8px;
      border-radius: 10px;
      font-size: 12px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
      border: 1px solid var(--yj-border);
      background: var(--yj-bg);
      color: var(--yj-text-secondary);
    }
    .yj-ach-pts-pill.unlocked {
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.42);
      color: #d97706;
    }
    body.app-dark .yj-ach-pts-pill.unlocked {
      color: #fbbf24;
    }
    .yj-ach-card-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .yj-ach-mini-prog-wrap {
      flex: 1;
      min-width: 140px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .yj-ach-mini-track {
      flex: 1;
      height: 6px;
      border-radius: 999px;
      background: var(--yj-hover);
      overflow: hidden;
    }
    .yj-ach-mini-fill {
      height: 100%;
      border-radius: 999px;
      transition: width 0.2s ease;
    }
    .yj-ach-mini-text {
      font-size: 11px;
      color: var(--yj-text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .yj-ach-reward-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-left: auto;
    }
    .yj-ach-reward-tag {
      font-size: 11px;
      font-weight: 600;
      color: var(--yj-primary);
      background: rgba(32, 128, 240, 0.1);
      padding: 3px 8px;
      border-radius: 999px;
    }
    .yj-ach-equip-btn {
      border: 1px solid var(--yj-primary);
      background: transparent;
      color: var(--yj-primary);
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .yj-ach-equip-btn.equipped {
      background: var(--yj-primary);
      color: #ffffff;
    }
    .yj-ach-sheet-backdrop {
      position: fixed;
      inset: 0;
      z-index: 540;
      background: rgba(0, 0, 0, 0.45);
      display: flex;
      align-items: flex-end;
      justify-content: center;
      backdrop-filter: blur(2px);
    }
    .yj-ach-sheet {
      width: 100%;
      max-width: 540px;
      max-height: 75vh;
      overflow-y: auto;
      background: var(--yj-card-bg);
      color: var(--yj-text-primary);
      border-top-left-radius: 20px;
      border-top-right-radius: 20px;
      padding: 16px 16px calc(24px + env(safe-area-inset-bottom));
      display: flex;
      flex-direction: column;
      gap: 10px;
      box-shadow: 0 -8px 28px rgba(0, 0, 0, 0.25);
    }
    .yj-ach-sheet-title-item {
      width: 100%;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid var(--yj-border);
      background: var(--yj-bg);
      color: var(--yj-text-primary);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      text-align: left;
    }
    .yj-ach-sheet-title-item.active {
      border-color: var(--yj-primary);
      background: rgba(32, 128, 240, 0.1);
    }
    .yj-ach-inline-toast {
      position: fixed;
      bottom: calc(36px + env(safe-area-inset-bottom));
      left: 50%;
      transform: translateX(-50%);
      z-index: 2300;
      background: rgba(24, 24, 27, 0.94);
      color: #ffffff;
      padding: 9px 16px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
      pointer-events: none;
      max-width: min(92vw, 380px);
      text-align: center;
    }
  `;
  document.head.appendChild(style);
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatUnlockDate(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class AchievementsView {
  private host: HTMLElement;
  private callbacks: AchievementsCallbacks;
  private shellEl: HTMLDivElement | null = null;
  private sheetEl: HTMLDivElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  private summary: AchievementSummary | null = null;
  private profile: UserProfile | null = null;
  private activeCategory: 'all' | AchievementCategory = 'all';
  private statusFilter: StatusFilter = 'all';

  constructor(host: HTMLElement, callbacks: AchievementsCallbacks) {
    this.host = host;
    this.callbacks = callbacks;
  }

  public isOpen(): boolean {
    return this.shellEl !== null && this.shellEl.isConnected;
  }

  public async mount(): Promise<void> {
    ensureAchievementsStyles();
    if (!this.shellEl) {
      this.shellEl = document.createElement('div');
      this.shellEl.id = 'yj-achievements-shell';
      this.shellEl.className = 'yj-ach-shell';
      this.host.appendChild(this.shellEl);
    }
    await this.refreshAndRender();
  }

  public close(): void {
    if (this.sheetEl) {
      this.sheetEl.remove();
      this.sheetEl = null;
    }
    if (this.shellEl) {
      this.shellEl.remove();
      this.shellEl = null;
    }
    this.callbacks.onClose();
  }

  public async refreshAndRender(): Promise<void> {
    const [summary, profile] = await Promise.all([loadAchievementSummary(), getUserProfile()]);
    this.summary = summary;
    this.profile = profile;
    this.render();
  }

  private render(): void {
    if (!this.shellEl || !this.summary || !this.profile) return;
    const { summary, profile } = this;
    const totalPct =
      summary.totalCount > 0 ? Math.round((summary.unlockedCount / summary.totalCount) * 100) : 0;
    const nextHint = summary.rank.nextRank
      ? `距「${summary.rank.nextRank.title}」还差 ${Math.max(0, summary.rank.nextRank.minPoints - summary.earnedPoints)} 点`
      : '已达成最高声望境界';
    const payTested = summary.metrics.flags.triedToPayEasterEgg;
    const equippedTitle = profile.equippedTitle?.trim() || '';

    const catPillsHtml = [
      `<button type="button" class="yj-ach-cat-pill ${this.activeCategory === 'all' ? 'active' : ''}" data-cat="all">全部 (${summary.unlockedCount}/${summary.totalCount})</button>`,
      ...ACHIEVEMENT_CATEGORIES.map((cat) => {
        const st = summary.byCategory[cat.id];
        return `<button type="button" class="yj-ach-cat-pill ${this.activeCategory === cat.id ? 'active' : ''}" data-cat="${cat.id}">${cat.icon} ${escapeHtml(cat.label)} (${st.unlocked}/${st.total})</button>`;
      }),
    ].join('');

    const filteredItems = this.getFilteredItems(summary.items);
    const cardsHtml =
      filteredItems.length === 0
        ? `<div style="text-align:center; padding:34px 16px; font-size:13px; color:var(--yj-text-secondary);">该筛选条件下暂无成就</div>`
        : filteredItems.map((item) => this.renderAchievementCard(item, equippedTitle)).join('');

    this.shellEl.innerHTML = `
      <div class="yj-ach-topbar">
        <button type="button" class="yj-ach-back-btn" id="yj-ach-back">‹ 返回</button>
        <div class="yj-ach-top-title">🏆 成就与勋章</div>
        <button type="button" class="yj-ach-pay-btn ${payTested ? 'done' : ''}" id="yj-ach-pay-btn">
          ${payTested ? '👑 零氪认证' : '💎 试试充值'}
        </button>
      </div>

      <div class="yj-ach-scroll">
        <div class="yj-ach-hero">
          <div class="yj-ach-hero-top">
            <div class="yj-ach-shield">
              <div class="yj-ach-shield-badge">
                <div class="yj-ach-shield-pts" id="yj-ach-earned-pts">${summary.earnedPoints}</div>
                <div class="yj-ach-shield-unit">成就点</div>
              </div>
              <div style="min-width:0;">
                <div class="yj-ach-rank-row">
                  <span class="yj-ach-rank-pill">Lv.${summary.rank.level} · ${escapeHtml(summary.rank.title)}</span>
                  <span class="yj-ach-rank-rep">${escapeHtml(summary.rank.reputation)}</span>
                </div>
                <div class="yj-ach-count-meta" id="yj-ach-count-meta">
                  已解锁 ${summary.unlockedCount} / ${summary.totalCount} 枚 (${totalPct}%) · ${escapeHtml(nextHint)}
                </div>
              </div>
            </div>
          </div>

          <div class="yj-ach-progress-track">
            <div class="yj-ach-progress-fill" style="width:${totalPct}%;"></div>
          </div>

          <div class="yj-ach-hero-footer">
            <div class="yj-ach-equipped-label">
              <span>当前称号：</span>
              <span class="yj-ach-equipped-val" id="yj-ach-equipped-val">${equippedTitle ? `〈${escapeHtml(equippedTitle)}〉` : '暂未佩戴'}</span>
            </div>
            <button type="button" class="yj-ach-title-btn" id="yj-ach-title-picker-btn">更换称号 (${summary.unlockedTitles.length})</button>
          </div>
        </div>

        <div class="yj-ach-cat-row">${catPillsHtml}</div>

        <div class="yj-ach-status-seg">
          <button type="button" class="yj-ach-status-btn ${this.statusFilter === 'all' ? 'active' : ''}" data-status="all">全部 (${summary.totalCount})</button>
          <button type="button" class="yj-ach-status-btn ${this.statusFilter === 'unlocked' ? 'active' : ''}" data-status="unlocked">已达成 (${summary.unlockedCount})</button>
          <button type="button" class="yj-ach-status-btn ${this.statusFilter === 'locked' ? 'active' : ''}" data-status="locked">未达成 (${summary.totalCount - summary.unlockedCount})</button>
        </div>

        <div class="yj-ach-list">${cardsHtml}</div>
      </div>
    `;

    this.shellEl.querySelector('#yj-ach-back')?.addEventListener('click', () => this.close());
    this.shellEl.querySelector('#yj-ach-pay-btn')?.addEventListener('click', () => {
      void this.handlePayEasterEgg();
    });
    this.shellEl.querySelector('#yj-ach-title-picker-btn')?.addEventListener('click', () => {
      this.openTitlePickerSheet();
    });

    this.shellEl.querySelectorAll<HTMLElement>('.yj-ach-cat-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.dataset.cat as 'all' | AchievementCategory;
        if (!cat) return;
        this.activeCategory = cat;
        this.render();
      });
    });

    this.shellEl.querySelectorAll<HTMLElement>('.yj-ach-status-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.status as StatusFilter;
        if (!st) return;
        this.statusFilter = st;
        this.render();
      });
    });

    this.shellEl.querySelectorAll<HTMLElement>('.yj-ach-equip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const title = btn.dataset.title || '';
        if (!title) return;
        const nextTitle = this.profile?.equippedTitle === title ? undefined : title;
        void this.equipTitle(nextTitle);
      });
    });
  }

  private getFilteredItems(items: EvaluatedAchievement[]): EvaluatedAchievement[] {
    return items
      .filter((item) => {
        if (this.activeCategory !== 'all' && item.category !== this.activeCategory) return false;
        if (this.statusFilter === 'unlocked' && !item.unlocked) return false;
        if (this.statusFilter === 'locked' && item.unlocked) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
        return 0;
      });
  }

  private renderAchievementCard(item: EvaluatedAchievement, equippedTitle: string): string {
    const rarity = RARITY_META[item.rarity];
    const pct = item.target > 0 ? Math.min(100, Math.round((item.current / item.target) * 100)) : 0;
    const descText =
      !item.unlocked && item.category === 'feats' && item.secretHint ? item.secretHint : item.desc;
    const isEquipped = Boolean(item.rewardTitle && equippedTitle === item.rewardTitle);
    const unlockDate = item.unlocked ? formatUnlockDate(item.unlockedAt) : '';

    let rewardHtml = '';
    if (item.rewardTitle) {
      const equipBtnHtml = item.unlocked
        ? `<button type="button" class="yj-ach-equip-btn ${isEquipped ? 'equipped' : ''}" data-title="${escapeHtml(item.rewardTitle)}">${isEquipped ? '已佩戴 ✓' : '佩戴称号'}</button>`
        : '';
      rewardHtml = `
        <div class="yj-ach-reward-row">
          <span class="yj-ach-reward-tag">🎁 称号：${escapeHtml(item.rewardTitle)}</span>
          ${equipBtnHtml}
        </div>
      `;
    }

    return `
      <div class="yj-ach-card ${item.unlocked ? 'unlocked' : 'locked'}" style="border-left-color:${item.unlocked ? rarity.color : 'var(--yj-border)'};">
        <div class="yj-ach-card-top">
          <div class="yj-ach-card-left">
            <div class="yj-ach-icon-box" style="background:${rarity.bg}; border:1px solid ${rarity.border};">
              ${item.icon}
            </div>
            <div style="min-width:0; flex:1;">
              <div class="yj-ach-title-line">
                <span class="yj-ach-card-title">${escapeHtml(item.title)}</span>
                <span class="yj-ach-rarity-tag" style="color:${rarity.color}; background:${rarity.bg}; border:1px solid ${rarity.border};">${rarity.label}</span>
              </div>
              <div class="yj-ach-card-desc">${escapeHtml(descText)}</div>
            </div>
          </div>
          <div class="yj-ach-pts-pill ${item.unlocked ? 'unlocked' : ''}">+${item.points}</div>
        </div>

        <div class="yj-ach-card-foot">
          <div class="yj-ach-mini-prog-wrap">
            <div class="yj-ach-mini-track">
              <div class="yj-ach-mini-fill" style="width:${pct}%; background:${item.unlocked ? rarity.color : 'var(--yj-text-tertiary)'};"></div>
            </div>
            <span class="yj-ach-mini-text">${item.unlocked && unlockDate ? `${unlockDate} · ` : ''}${Math.min(item.current, item.target)}/${item.target} ${escapeHtml(item.unit)}</span>
          </div>
          ${rewardHtml}
        </div>
      </div>
    `;
  }

  private async handlePayEasterEgg(): Promise<void> {
    const alreadyTried = Boolean(this.summary?.metrics.flags.triedToPayEasterEgg);
    await recordAchievementAction('triedToPayEasterEgg');
    await this.refreshAndRender();
    this.showToast(
      alreadyTried
        ? '真的不能充钱，再点也不会出 648 礼包的！👑'
        : '想充钱？门都没有！本地离线免费玩到老！'
    );
  }

  private async equipTitle(nextTitle?: string): Promise<void> {
    const current = this.profile || (await getUserProfile());
    const updated: UserProfile = {
      ...current,
      equippedTitle: nextTitle,
    };
    await saveUserProfile(updated);
    this.profile = updated;
    this.render();
    this.callbacks.onProfileUpdated?.();
    this.showToast(nextTitle ? `已佩戴称号〈${nextTitle}〉` : '已卸下当前称号');
  }

  private openTitlePickerSheet(): void {
    if (!this.summary || !this.profile) return;
    if (this.sheetEl) {
      this.sheetEl.remove();
      this.sheetEl = null;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'yj-ach-sheet-backdrop';
    const sheet = document.createElement('div');
    sheet.className = 'yj-ach-sheet';

    const equipped = this.profile.equippedTitle || '';
    const titles = this.summary.unlockedTitles;

    const listHtml =
      titles.length === 0
        ? `<div style="text-align:center; padding:18px; font-size:13px; color:var(--yj-text-secondary);">解锁带称号奖励的成就后即可在此佩戴</div>`
        : titles
            .map((t) => {
              const active = equipped === t.title;
              return `
                <button type="button" class="yj-ach-sheet-title-item ${active ? 'active' : ''}" data-pick-title="${escapeHtml(t.title)}">
                  <span>${t.icon} 〈${escapeHtml(t.title)}〉</span>
                  <span style="font-size:12px; color:var(--yj-primary);">${active ? '佩戴中 ✓' : '点击佩戴'}</span>
                </button>
              `;
            })
            .join('');

    sheet.innerHTML = `
      <div style="font-size:16px; font-weight:700; text-align:center; padding-bottom:8px; border-bottom:1px solid var(--yj-border);">更换个人称号（已解锁 ${titles.length} 个）</div>
      ${listHtml}
      ${
        equipped
          ? `<button type="button" class="yj-ach-sheet-title-item" id="yj-ach-clear-title" style="justify-content:center; color:var(--yj-text-secondary);">卸下当前称号</button>`
          : ''
      }
    `;

    sheet.querySelectorAll<HTMLElement>('[data-pick-title]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const title = btn.dataset.pickTitle;
        if (!title) return;
        backdrop.remove();
        this.sheetEl = null;
        void this.equipTitle(title);
      });
    });

    sheet.querySelector('#yj-ach-clear-title')?.addEventListener('click', () => {
      backdrop.remove();
      this.sheetEl = null;
      void this.equipTitle(undefined);
    });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        backdrop.remove();
        this.sheetEl = null;
      }
    });

    backdrop.appendChild(sheet);
    document.body.appendChild(backdrop);
    this.sheetEl = backdrop;
  }

  private showToast(msg: string): void {
    document.querySelectorAll('.yj-ach-inline-toast').forEach((el) => el.remove());
    const toast = document.createElement('div');
    toast.className = 'yj-ach-inline-toast';
    toast.textContent = msg;
    document.body.appendChild(toast);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toast.remove();
      this.toastTimer = null;
    }, 2400);
  }
}
