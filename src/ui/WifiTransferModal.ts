import QRCode from 'qrcode';
import { BookRecord, BookUploadedEvent, WifiServerInfo } from '../types/models';
import {
  isNativeAndroid,
  startWifiServer,
  stopWifiServer,
  onBookUploaded,
} from '../services/nativeBridge';

export class WifiTransferModal {
  private container: HTMLElement;
  private backdrop: HTMLElement | null = null;
  private unlistenUpload: (() => void) | null = null;
  private receivedBooks: Array<{ event: BookUploadedEvent; record?: BookRecord }> = [];
  private onClose?: () => void;
  private onFileReceived: (ev: BookUploadedEvent) => Promise<BookRecord | undefined>;
  private onOpenBook?: (book: BookRecord) => void;

  constructor(
    container: HTMLElement,
    opts: {
      onClose?: () => void;
      onFileReceived: (ev: BookUploadedEvent) => Promise<BookRecord | undefined>;
      onOpenBook?: (book: BookRecord) => void;
    }
  ) {
    this.container = container;
    this.onClose = opts.onClose;
    this.onFileReceived = opts.onFileReceived;
    this.onOpenBook = opts.onOpenBook;
  }

  public async show(): Promise<void> {
    this.receivedBooks = [];
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'yj-modal-backdrop';

    const card = document.createElement('div');
    card.className = 'yj-modal-card';
    card.style.maxWidth = '460px';

    let info: WifiServerInfo;
    let isPreviewMode = false;
    let errorMsg = '';

    if (isNativeAndroid()) {
      try {
        info = await startWifiServer();
      } catch (e) {
        errorMsg = (e as Error).message || '无法启动局域网传书服务';
        info = { running: false, url: '', ip: '', port: 8899, uploadedCount: 0 };
      }
    } else {
      isPreviewMode = true;
      info = {
        running: true,
        url: `${window.location.origin}/wifi-portal-preview.html`,
        ip: window.location.hostname || '127.0.0.1',
        port: Number(window.location.port) || 4173,
        uploadedCount: 0,
      };
    }

    const qrTarget = info.url || 'http://192.168.1.100:8899';
    const qrSvg = await QRCode.toString(qrTarget, { type: 'svg', margin: 1, width: 180 });

    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div style="font-size: 18px; font-weight: 700;">📡 局域网 WiFi 传书</div>
        <button id="yj-wifi-close" style="background:none; border:none; font-size:20px; cursor:pointer; color:var(--yj-text-secondary);">✕</button>
      </div>
      ${
        errorMsg
          ? `<div style="background:#FEF2F2; color:#DC2626; padding:10px 12px; border-radius:10px; font-size:13px;">${errorMsg}</div>`
          : `
          <div style="font-size:13px; color:var(--yj-text-secondary); line-height:1.6;">
            1. 确保电脑与手机连接同一 Wi-Fi<br/>
            2. 在电脑浏览器打开下方地址，直接拖入 EPUB / PDF / 漫画 / TXT 等任意多本书籍
          </div>
          ${
            isPreviewMode
              ? `<div style="background:var(--yj-badge-bg); color:var(--yj-badge-text); padding:8px 12px; border-radius:8px; font-size:12px;">当前为浏览器演示环境（Android APK 内将开启真实手机局域网端口）。<a href="/wifi-portal-preview.html" target="_blank" style="color:inherit;font-weight:700;text-decoration:underline;margin-left:4px;">点此预览电脑端上传页 ↗</a></div>`
              : ''
          }
          <div style="display:flex; justify-content:center; background:#fff; padding:12px; border-radius:12px; border:1px solid var(--yj-border);">
            ${qrSvg}
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; background:var(--yj-hover); padding:10px 12px; border-radius:10px;">
            <span style="font-family:monospace; font-size:14px; font-weight:700; color:var(--yj-primary); word-break:break-all;">${info.url}</span>
            <button id="yj-wifi-copy" class="yj-small-btn">复制</button>
          </div>
        `
      }
      <div style="border-top: 1px solid var(--yj-border); padding-top: 12px; display:flex; flex-direction:column; gap:8px;">
        <div style="font-size: 13px; font-weight: 600;">本次已接收 (<span id="yj-wifi-count">0</span> 本)</div>
        <div id="yj-wifi-list" style="max-height: 150px; overflow-y:auto; display:flex; flex-direction:column; gap:6px;">
          <div style="font-size: 12px; color: var(--yj-text-secondary); text-align:center; padding:10px;">等待电脑端拖拽上传...（保持此页面开启）</div>
        </div>
      </div>
      <button id="yj-wifi-done" class="yj-pill-btn-primary" style="width:100%; padding:11px; font-size:14px;">停止传书并返回书架</button>
    `;

    this.backdrop.appendChild(card);
    this.container.appendChild(this.backdrop);

    card.querySelector('#yj-wifi-close')?.addEventListener('click', () => void this.hide());
    card.querySelector('#yj-wifi-done')?.addEventListener('click', () => void this.hide());
    card.querySelector('#yj-wifi-copy')?.addEventListener('click', async (e) => {
      try {
        await navigator.clipboard.writeText(info.url);
        (e.target as HTMLElement).textContent = '已复制';
      } catch {
        // ignore clipboard failure
      }
    });

    this.unlistenUpload = await onBookUploaded(async (ev) => {
      const record = await this.onFileReceived(ev);
      this.receivedBooks.unshift({ event: ev, record });
      this.renderReceivedList(card);
    });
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
      row.innerHTML = `
        <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">✅ ${item.event.fileName}</span>
        ${item.record ? `<button class="yj-small-btn">立即阅读</button>` : ''}
      `;
      if (item.record) {
        const rec = item.record;
        row.querySelector('button')?.addEventListener('click', async () => {
          await this.hide();
          this.onOpenBook?.(rec);
        });
      }
      listEl.appendChild(row);
    }
  }

  public async hide(): Promise<void> {
    if (this.unlistenUpload) {
      this.unlistenUpload();
      this.unlistenUpload = null;
    }
    if (isNativeAndroid()) {
      await stopWifiServer().catch(() => {});
    }
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
    }
    this.onClose?.();
  }
}
