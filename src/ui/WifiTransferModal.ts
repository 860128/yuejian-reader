import QRCode from 'qrcode';
import { BookRecord, BookUploadedEvent, WifiServerInfo } from '../types/models';
import { copyTextToClipboard } from '../services/clipboard';
import {
  getLanLastSyncedAt,
  isLanClientActive,
  pullStateFromPhone,
  syncPhoneSnapshotToNative,
} from '../services/lanSync';
import {
  isIgnoringBatteryOptimizations,
  isNativeAndroid,
  openBatteryOptimizationSettings,
  setLanAutoConfig,
  setLanPairingConfig,
  startWifiServer,
  stopWifiServer,
} from '../services/nativeBridge';

export class WifiTransferModal {
  private container: HTMLElement;
  private backdrop: HTMLElement | null = null;
  private cardEl: HTMLElement | null = null;
  private receivedBooks: Array<{ event: BookUploadedEvent; record?: BookRecord }> = [];
  private onClose?: () => void;
  private onRescanUploads?: () => Promise<void> | void;
  private onOpenBook?: (book: BookRecord) => void;
  private onServerStateChanged?: (running: boolean) => void;
  private onSyncPulled?: () => Promise<void> | void;

  constructor(
    container: HTMLElement,
    opts: {
      onClose?: () => void;
      onRescanUploads?: () => Promise<void> | void;
      onOpenBook?: (book: BookRecord) => void;
      onServerStateChanged?: (running: boolean) => void;
      onSyncPulled?: () => Promise<void> | void;
    }
  ) {
    this.container = container;
    this.onClose = opts.onClose;
    this.onRescanUploads = opts.onRescanUploads;
    this.onOpenBook = opts.onOpenBook;
    this.onServerStateChanged = opts.onServerStateChanged;
    this.onSyncPulled = opts.onSyncPulled;
  }

  public async show(): Promise<void> {
    this.receivedBooks = [];
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'yj-modal-backdrop';

    const card = document.createElement('div');
    card.className = 'yj-modal-card';
    card.style.maxWidth = '460px';

    if (isLanClientActive()) {
      const lastTs = getLanLastSyncedAt();
      const lastText = lastTs > 0 ? new Date(lastTs).toLocaleTimeString() : '刚刚连接';
      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="font-size: 18px; font-weight: 700;">💻 已连接手机端</div>
          <button id="yj-wifi-close" style="background:none; border:none; font-size:20px; cursor:pointer; color:var(--yj-text-secondary);">✕</button>
        </div>
        <div style="background:rgba(16, 185, 129, 0.12); color:#059669; padding:10px 12px; border-radius:10px; font-size:13px; line-height:1.6;">
          <div><b>主机地址：</b>${window.location.origin}</div>
          <div><b>上次同步：</b><span id="yj-lan-last-ts">${lastText}</span></div>
        </div>
        <div style="font-size:13px; color:var(--yj-text-secondary); line-height:1.6;">
          电脑端阅读进度、划线、本章说想法、书单及阅读时长会自动实时回传到手机；你也可以点上方「⊕ 导入」或打开下方传书页把电脑里的书传到手机。
        </div>
        <div style="display:flex; flex-direction:column; gap:8px;">
          <button id="yj-lan-pull-now" class="yj-pill-btn-primary" style="width:100%; padding:11px; font-size:14px;">🔄 立即从手机同步</button>
          <a href="/upload" target="_blank" class="yj-pill-btn-outline" style="width:100%; padding:10px; font-size:13px; text-align:center; text-decoration:none; display:block;">📤 打开批量拖拽传书页 (/upload) ↗</a>
          <button id="yj-wifi-minimize" class="yj-small-btn" style="width:100%; padding:10px; font-size:13px;">关闭</button>
        </div>
      `;

      this.backdrop.appendChild(card);
      this.container.appendChild(this.backdrop);

      this.backdrop.addEventListener('click', (e) => {
        if (e.target === this.backdrop) this.minimize();
      });
      card.querySelector('#yj-wifi-close')?.addEventListener('click', () => this.minimize());
      card.querySelector('#yj-wifi-minimize')?.addEventListener('click', () => this.minimize());
      card.querySelector('#yj-lan-pull-now')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        btn.textContent = '⏳ 正在从手机同步...';
        const ok = await pullStateFromPhone();
        if (ok) {
          await this.onSyncPulled?.();
          const tsEl = card.querySelector('#yj-lan-last-ts');
          if (tsEl) tsEl.textContent = new Date().toLocaleTimeString();
          btn.textContent = '✅ 同步完成';
        } else {
          btn.textContent = '⚠️ 同步失败，请检查手机端服务';
        }
        setTimeout(() => {
          btn.disabled = false;
          btn.textContent = '🔄 立即从手机同步';
        }, 1200);
      });
      return;
    }

    let info: WifiServerInfo;
    let isPreviewMode = false;
    let errorMsg = '';
    let ignoringBattery = true;

    if (isNativeAndroid()) {
      try {
        await syncPhoneSnapshotToNative();
        info = await startWifiServer();
        ignoringBattery = await isIgnoringBatteryOptimizations();
        this.onServerStateChanged?.(Boolean(info.running));
      } catch (e) {
        errorMsg = (e as Error).message || '无法启动局域网电脑端服务';
        info = { running: false, url: '', ip: '', port: 8899, uploadedCount: 0 };
        this.onServerStateChanged?.(false);
      }
    } else {
      isPreviewMode = true;
      info = {
        running: true,
        url: `${window.location.origin}`,
        ip: window.location.hostname || '127.0.0.1',
        port: Number(window.location.port) || 4173,
        uploadedCount: 0,
        autoStartOnOpen: false,
        idleTimeoutMinutes: 120,
      };
    }

    const qrTarget = info.url || 'http://192.168.1.100:8899';
    const qrSvg = await QRCode.toString(qrTarget, { type: 'svg', margin: 1, width: 180 });
    const uploadUrl = info.url ? `${info.url.replace(/\/$/, '')}/upload` : '';
    const formatCode = (code?: string) => {
      const c = (code || '').trim();
      return c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c;
    };

    const currentIdle =
      typeof info.idleTimeoutMinutes === 'number' ? info.idleTimeoutMinutes : 120;
    const idleOptions: Array<{ value: number; label: string }> = [
      { value: 20, label: '20 分钟' },
      { value: 120, label: '2 小时' },
      { value: 360, label: '6 小时上限' },
      { value: 0, label: '不自动关' },
    ];

    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div style="font-size: 18px; font-weight: 700;">💻 电脑端阅读 &amp; WiFi 传书</div>
        <button id="yj-wifi-close" style="background:none; border:none; font-size:20px; cursor:pointer; color:var(--yj-text-secondary);">✕</button>
      </div>
      ${
        errorMsg
          ? `<div style="background:#FEF2F2; color:#DC2626; padding:10px 12px; border-radius:10px; font-size:13px;">${errorMsg}</div>`
          : `
          <div style="font-size:13px; color:var(--yj-text-secondary); line-height:1.6;">
            1. 确保电脑与手机连接同一 Wi-Fi<br/>
            2. 电脑浏览器打开下方地址即可<b>直接大屏看手机全部藏书</b>（进度、划线、本章说实时回传手机）<br/>
            3. 如需批量拖拽传书，可在电脑端点「⊕ 导入」或访问 <code style="font-size:12px;">${uploadUrl || '/upload'}</code>
          </div>
          ${
            isPreviewMode
              ? `<div style="background:var(--yj-badge-bg); color:var(--yj-badge-text); padding:8px 12px; border-radius:8px; font-size:12px;">当前为浏览器演示环境（Android APK 内将开启真实手机局域网主机端口）。<a href="/wifi-portal-preview.html" target="_blank" style="color:inherit;font-weight:700;text-decoration:underline;margin-left:4px;">预览拖拽上传页 ↗</a></div>`
              : ''
          }
          <div style="display:flex; justify-content:center; background:#fff; padding:12px; border-radius:12px; border:1px solid var(--yj-border);">
            ${qrSvg}
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; background:var(--yj-hover); padding:10px 12px; border-radius:10px;">
            <span style="font-family:monospace; font-size:14px; font-weight:700; color:var(--yj-primary); word-break:break-all;">${info.url}</span>
            <button id="yj-wifi-copy" class="yj-small-btn">复制</button>
          </div>
          <div id="yj-pair-box" style="background:var(--yj-hover); border:1px solid var(--yj-border); padding:10px 12px; border-radius:10px; display:flex; flex-direction:column; gap:8px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <div>
                <div style="font-size:13px; font-weight:600;">🔐 6 位配对码保护</div>
                <div id="yj-pair-desc" style="font-size:11px; color:var(--yj-text-secondary); margin-top:2px;">${
                  info.pairingEnabled ? '已开启 · 电脑输入网址后需核对配对码' : '已关闭 · 输网址直接访问（公共 WiFi 建议开启）'
                }</div>
              </div>
              <button id="yj-pair-toggle" type="button" class="yj-small-btn" style="${
                info.pairingEnabled ? 'background:var(--yj-primary); color:#fff; border:none;' : ''
              }">${info.pairingEnabled ? '已开启' : '未开启'}</button>
            </div>
            <div id="yj-pair-code-row" style="display:${info.pairingEnabled ? 'flex' : 'none'}; align-items:center; justify-content:space-between; gap:8px; padding:8px 10px; border-radius:8px; background:var(--yj-card-bg); border:1px dashed var(--yj-primary);">
              <span id="yj-pair-code-text" style="font-family:monospace; font-size:20px; font-weight:800; letter-spacing:3px; color:var(--yj-primary);">${formatCode(info.pairingCode)}</span>
              <button id="yj-pair-regen" type="button" class="yj-small-btn" style="font-size:12px;">换一个</button>
            </div>
          </div>
          <div id="yj-lan-auto-box" style="background:var(--yj-hover); border:1px solid var(--yj-border); padding:10px 12px; border-radius:10px; display:flex; flex-direction:column; gap:10px;">
            <div style="font-size:13px; font-weight:600;">⚡ 省心快捷设置</div>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <div>
                <div style="font-size:12px; font-weight:600;">打开阅见时自动开启电脑端</div>
                <div style="font-size:11px; color:var(--yj-text-secondary); margin-top:2px;">打开 App 即就绪，配合电脑快捷入口一键直连</div>
              </div>
              <button id="yj-autostart-toggle" type="button" class="yj-small-btn" style="${
                info.autoStartOnOpen ? 'background:var(--yj-primary); color:#fff; border:none;' : ''
              }">${info.autoStartOnOpen ? '已开启' : '未开启'}</button>
            </div>
            <div style="display:flex; flex-direction:column; gap:6px;">
              <div style="font-size:12px; color:var(--yj-text-secondary);">闲置自动关闭（按需唤醒省电）</div>
              <div id="yj-idle-pills" style="display:flex; flex-wrap:wrap; gap:6px;">
                ${idleOptions
                  .map(
                    (opt) =>
                      `<button type="button" class="yj-small-btn" data-idle="${opt.value}" style="font-size:12px; padding:4px 10px; ${
                        currentIdle === opt.value
                          ? 'background:var(--yj-primary); color:#fff; border-color:var(--yj-primary);'
                          : ''
                      }">${opt.label}</button>`
                  )
                  .join('')}
              </div>
            </div>
            ${
              isNativeAndroid()
                ? `<div style="font-size:11px; color:var(--yj-text-secondary); line-height:1.5;">💡 下拉手机控制中心 → 编辑快捷开关，添加「阅见电脑端」磁贴，免开 App 一键启停。</div>`
                : ''
            }
          </div>
          ${
            isNativeAndroid() && !ignoringBattery
              ? `<div id="yj-battery-tip" style="background:rgba(245, 158, 11, 0.12); border:1px solid rgba(245, 158, 11, 0.35); color:#b45309; padding:10px 12px; border-radius:10px; font-size:12px; line-height:1.5; display:flex; flex-direction:column; gap:8px;">
                  <div><b>提示（防息屏断连）：</b>小米/安卓系统息屏后会限制后台网络，建议将本应用设为「无限制省电」以保持电脑端息屏也能连上。</div>
                  <button id="yj-battery-opt-btn" type="button" class="yj-small-btn" style="align-self:flex-start; background:#f59e0b; color:#fff; border:none; padding:6px 10px;">⚡ 开启息屏保活（设为电池无限制）</button>
                </div>`
              : ''
          }
        `
      }
      <div style="border-top: 1px solid var(--yj-border); padding-top: 12px; display:flex; flex-direction:column; gap:8px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
          <div style="font-size: 13px; font-weight: 600;">本次已接收上传 (<span id="yj-wifi-count">0</span> 本)</div>
          ${
            isNativeAndroid()
              ? `<button id="yj-wifi-rescan" type="button" class="yj-small-btn" style="padding:3px 9px; font-size:12px;">🔄 扫描补录</button>`
              : ''
          }
        </div>
        <div id="yj-wifi-list" style="max-height: 120px; overflow-y:auto; display:flex; flex-direction:column; gap:6px;">
          <div style="font-size: 12px; color: var(--yj-text-secondary); text-align:center; padding:8px;">服务运行中 · 可点击下方「后台运行」继续在手机看书或锁屏备用</div>
        </div>
      </div>
      <div style="display:flex; flex-direction:column; gap:8px;">
        <button id="yj-wifi-minimize" class="yj-pill-btn-primary" style="width:100%; padding:11px; font-size:14px;">后台运行（保持电脑端连接）</button>
        <button id="yj-wifi-stop" class="yj-small-btn" style="width:100%; padding:10px; font-size:13px; color:#dc2626; border-color:#fecaca;">停止电脑端服务</button>
      </div>
    `;

    this.cardEl = card;
    this.backdrop.appendChild(card);
    this.container.appendChild(this.backdrop);

    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.minimize();
    });
    card.querySelector('#yj-wifi-close')?.addEventListener('click', () => this.minimize());
    card.querySelector('#yj-wifi-minimize')?.addEventListener('click', () => this.minimize());
    card.querySelector('#yj-wifi-stop')?.addEventListener('click', () => void this.hide());
    card.querySelector('#yj-wifi-rescan')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = '⏳ 扫描中...';
      try {
        await this.onRescanUploads?.();
      } finally {
        btn.disabled = false;
        btn.textContent = '🔄 扫描补录';
      }
    });
    card.querySelector('#yj-wifi-copy')?.addEventListener('click', async (e) => {
      const ok = await copyTextToClipboard(info.url);
      if (ok) {
        (e.target as HTMLElement).textContent = '已复制';
      }
    });

    const syncPairingUi = (next: WifiServerInfo) => {
      info = next;
      const enabled = Boolean(next.pairingEnabled);
      const toggleBtn = card.querySelector<HTMLButtonElement>('#yj-pair-toggle');
      const descEl = card.querySelector<HTMLElement>('#yj-pair-desc');
      const codeRow = card.querySelector<HTMLElement>('#yj-pair-code-row');
      const codeText = card.querySelector<HTMLElement>('#yj-pair-code-text');
      if (toggleBtn) {
        toggleBtn.textContent = enabled ? '已开启' : '未开启';
        toggleBtn.style.background = enabled ? 'var(--yj-primary)' : '';
        toggleBtn.style.color = enabled ? '#fff' : '';
        toggleBtn.style.border = enabled ? 'none' : '';
      }
      if (descEl) {
        descEl.textContent = enabled
          ? '已开启 · 电脑输入网址后需核对配对码'
          : '已关闭 · 输网址直接访问（公共 WiFi 建议开启）';
      }
      if (codeRow) codeRow.style.display = enabled ? 'flex' : 'none';
      if (codeText) codeText.textContent = formatCode(next.pairingCode);
    };

    card.querySelector('#yj-pair-toggle')?.addEventListener('click', async () => {
      const nextEnabled = !info.pairingEnabled;
      const updated = await setLanPairingConfig({ enabled: nextEnabled });
      syncPairingUi(updated);
    });
    card.querySelector('#yj-pair-regen')?.addEventListener('click', async () => {
      const updated = await setLanPairingConfig({ enabled: true, regenerate: true });
      syncPairingUi(updated);
    });

    const syncAutoUi = (next: WifiServerInfo) => {
      info = next;
      const autoOn = Boolean(next.autoStartOnOpen);
      const autoBtn = card.querySelector<HTMLButtonElement>('#yj-autostart-toggle');
      if (autoBtn) {
        autoBtn.textContent = autoOn ? '已开启' : '未开启';
        autoBtn.style.background = autoOn ? 'var(--yj-primary)' : '';
        autoBtn.style.color = autoOn ? '#fff' : '';
        autoBtn.style.border = autoOn ? 'none' : '';
      }
      const nextIdle = typeof next.idleTimeoutMinutes === 'number' ? next.idleTimeoutMinutes : 120;
      card.querySelectorAll<HTMLButtonElement>('#yj-idle-pills [data-idle]').forEach((btn) => {
        const val = Number(btn.dataset.idle);
        const active = val === nextIdle;
        btn.style.background = active ? 'var(--yj-primary)' : '';
        btn.style.color = active ? '#fff' : '';
        btn.style.borderColor = active ? 'var(--yj-primary)' : '';
      });
    };

    card.querySelector('#yj-autostart-toggle')?.addEventListener('click', async () => {
      const nextAuto = !info.autoStartOnOpen;
      const updated = await setLanAutoConfig({ autoStartOnOpen: nextAuto });
      syncAutoUi(updated);
    });
    card.querySelectorAll<HTMLButtonElement>('#yj-idle-pills [data-idle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idleVal = Number(btn.dataset.idle);
        const updated = await setLanAutoConfig({ idleTimeoutMinutes: idleVal });
        syncAutoUi(updated);
      });
    });
    card.querySelector('#yj-battery-opt-btn')?.addEventListener('click', async () => {
      await openBatteryOptimizationSettings();
      setTimeout(async () => {
        const nowIgnoring = await isIgnoringBatteryOptimizations();
        if (nowIgnoring) {
          card.querySelector('#yj-battery-tip')?.remove();
        }
      }, 1500);
    });
  }

  public notifyBookReceived(ev: BookUploadedEvent, record?: BookRecord): void {
    const idx = this.receivedBooks.findIndex((item) => item.event.nativePath === ev.nativePath);
    if (idx >= 0) {
      this.receivedBooks[idx] = { event: ev, record };
    } else {
      this.receivedBooks.unshift({ event: ev, record });
    }
    if (this.cardEl) {
      this.renderReceivedList(this.cardEl);
    }
  }

  private renderReceivedList(card: HTMLElement): void {
    const countEl = card.querySelector('#yj-wifi-count');
    const listEl = card.querySelector('#yj-wifi-list');
    if (countEl) countEl.textContent = String(this.receivedBooks.length);
    if (!listEl) return;

    listEl.innerHTML = '';
    for (const item of this.receivedBooks) {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 10px; background:var(--yj-hover); border-radius:8px; font-size:13px;';
      const nameSpan = document.createElement('span');
      nameSpan.style.cssText = 'overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';
      nameSpan.textContent = `✅ ${item.event.fileName}`;
      row.appendChild(nameSpan);
      if (item.record) {
        const rec = item.record;
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'yj-small-btn';
        openBtn.textContent = '立即阅读';
        openBtn.addEventListener('click', () => {
          this.minimize();
          this.onOpenBook?.(rec);
        });
        row.appendChild(openBtn);
      }
      listEl.appendChild(row);
    }
  }

  /** Closes the modal UI while keeping the LAN host server running in the background. */
  public minimize(): void {
    this.cardEl = null;
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
    }
    this.onClose?.();
  }

  /** Stops the LAN host server and closes the modal UI. */
  public async hide(): Promise<void> {
    this.cardEl = null;
    if (isNativeAndroid()) {
      await stopWifiServer().catch(() => {});
      this.onServerStateChanged?.(false);
    }
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
    }
    this.onClose?.();
  }
}
