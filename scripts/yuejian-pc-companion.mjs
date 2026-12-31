import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_DIST_DIR = path.resolve(SCRIPT_DIR, '..', 'dist');
const SERVE_LOCAL_DIST = process.env.YUEJIAN_SERVE_LOCAL_DIST !== '0';

const DIST_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function hasLocalDist() {
  return SERVE_LOCAL_DIST && fs.existsSync(path.join(LOCAL_DIST_DIR, 'index.html'));
}

function tryServeLocalDist(req, res, pathname) {
  if (!hasLocalDist()) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (pathname.startsWith('/api/') || pathname.startsWith('/_companion/')) return false;

  let decodedPath = pathname === '/' ? '/index.html' : pathname;
  try {
    decodedPath = decodeURIComponent(decodedPath);
  } catch {
    return false;
  }

  const relPath = decodedPath.replace(/^[/\\]+/, '');
  const resolved = path.resolve(LOCAL_DIST_DIR, relPath);
  const rootPrefix = LOCAL_DIST_DIR.endsWith(path.sep)
    ? LOCAL_DIST_DIR
    : `${LOCAL_DIST_DIR}${path.sep}`;
  if (resolved !== LOCAL_DIST_DIR && !resolved.startsWith(rootPrefix)) {
    return false;
  }

  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(resolved).toLowerCase();
  const contentType = DIST_MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=300';

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(resolved).pipe(res);
  return true;
}

const PROXY_HOST = '127.0.0.1';
const PROXY_PORT = Number(process.env.YUEJIAN_PROXY_PORT || 18899);
const UDP_PORT = Number(process.env.YUEJIAN_UDP_PORT || 18898);
const DEFAULT_TARGET_PORT = Number(process.env.YUEJIAN_TARGET_PORT || 8899);
const DISABLE_SCAN = process.env.YUEJIAN_DISABLE_SCAN === '1';
const UDP_TARGET_OVERRIDE = (process.env.YUEJIAN_UDP_TARGET || '').trim();
const ALLOW_LOOPBACK_TARGET = process.env.YUEJIAN_ALLOW_LOOPBACK === '1';

const STATE_FILE =
  process.env.YUEJIAN_STATE_FILE ||
  path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'YueJianCompanion',
    'state.json'
  );

const VIRTUAL_IFACE_RE =
  /vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|tun|tap|clash|mihomo|sing-box|tailscale|zerotier|wireguard|openvpn|loopback|teredo|isatap|bluetooth/i;

const WRITE_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

let currentTarget = null; // { ip: string, port: number, lastOkAt: number, source: string, authRequired?: boolean }
let lastDiscoveryAt = 0;
let discoveryInFlight = null;
let lastKnownState = loadState();
let udpListener = null;

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (isValidIpv4(raw?.ip) && isValidPort(Number(raw?.port))) {
      return { ip: raw.ip, port: Number(raw.port), updatedAt: Number(raw.updatedAt || 0) };
    }
  } catch {
    // ignore corrupt state
  }
  return null;
}

function saveState(ip, port) {
  lastKnownState = { ip, port, updatedAt: Date.now() };
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(lastKnownState, null, 2), 'utf8');
  } catch {
    // non-fatal
  }
}

function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isValidIpv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function isPrivateIpv4(ip) {
  if (!isValidIpv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isAllowedTargetIp(ip) {
  if (!isValidIpv4(ip)) return false;
  if (ALLOW_LOOPBACK_TARGET && ip === '127.0.0.1') return true;
  return isPrivateIpv4(ip);
}

function isAllowedCompanionHost(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const h = hostHeader.trim().toLowerCase();
  return h === `localhost:${PROXY_PORT}` || h === `127.0.0.1:${PROXY_PORT}`;
}

function extractAuthority(urlStr) {
  if (typeof urlStr !== 'string') return null;
  const sep = urlStr.indexOf('://');
  if (sep <= 0) return null;
  const rest = urlStr.slice(sep + 3);
  const end = rest.search(/[/?#]/);
  return (end >= 0 ? rest.slice(0, end) : rest).trim().toLowerCase() || null;
}

function isLocalhostOriginUrl(urlStr) {
  const auth = extractAuthority(urlStr);
  return auth === `localhost:${PROXY_PORT}` || auth === `127.0.0.1:${PROXY_PORT}`;
}

function checkSameOriginWrite(req) {
  if (!WRITE_METHODS.has((req.method || '').toUpperCase())) return true;
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) {
    if (origin.trim().toLowerCase() === 'null') return false;
    return isLocalhostOriginUrl(origin.trim());
  }
  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.trim()) {
    return isLocalhostOriginUrl(referer.trim());
  }
  return true;
}

function getLocalPhysicalIpv4s() {
  const results = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!Array.isArray(addrs) || VIRTUAL_IFACE_RE.test(name)) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (!isPrivateIpv4(addr.address)) continue;
      results.push({ name, address: addr.address, netmask: addr.netmask || '255.255.255.0' });
    }
  }
  return results;
}

function computeBroadcastAddress(ip, netmask) {
  try {
    const ipParts = ip.split('.').map(Number);
    const maskParts = netmask.split('.').map(Number);
    if (ipParts.length !== 4 || maskParts.length !== 4) return null;
    const bcast = ipParts.map((oct, i) => (oct | (~maskParts[i] & 0xff)) & 0xff);
    return bcast.join('.');
  } catch {
    return null;
  }
}

function probePhone(ip, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    if (!isAllowedTargetIp(ip) || !isValidPort(port)) {
      resolve(null);
      return;
    }
    const req = http.request(
      {
        hostname: ip,
        port,
        path: '/api/ping',
        method: 'GET',
        headers: { Host: `${ip}:${port}`, Accept: 'application/json' },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 4096) {
            req.destroy();
          }
        });
        res.on('end', () => {
          try {
            const data = JSON.parse(raw);
            if (data?.ok === true && data?.app === 'YueJian' && data?.mode === 'lan-host') {
              resolve({
                ip,
                port,
                authRequired: Boolean(data.authRequired),
                version: String(data.version || ''),
              });
              return;
            }
          } catch {
            // invalid json
          }
          resolve(null);
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

function setActiveTarget(info, source) {
  currentTarget = {
    ip: info.ip,
    port: info.port,
    authRequired: Boolean(info.authRequired),
    version: info.version || '',
    source,
    lastOkAt: Date.now(),
  };
  saveState(info.ip, info.port);
  return currentTarget;
}

function handleIncomingUdpAnnouncement(msgBuf, rinfo) {
  const remoteIp = rinfo?.address || '';
  if (!isAllowedTargetIp(remoteIp)) return;
  let data;
  try {
    data = JSON.parse(msgBuf.toString('utf8').trim());
  } catch {
    return;
  }
  if (data?.app !== 'YueJian') return;
  const targetPort = Number(data?.port || DEFAULT_TARGET_PORT);
  if (!isValidPort(targetPort)) return;
  void probePhone(remoteIp, targetPort, 500).then((hit) => {
    if (hit) {
      const eventSource = data?.event === 'online' ? 'udp-online' : 'udp-discover';
      setActiveTarget(hit, eventSource);
    }
  });
}

function startAlwaysOnUdpListener() {
  try {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => {
      // Non-fatal if UDP port is already used
    });
    sock.on('message', (msg, rinfo) => {
      handleIncomingUdpAnnouncement(msg, rinfo);
    });
    sock.bind(UDP_PORT, '0.0.0.0', () => {
      try {
        sock.setBroadcast(true);
      } catch {
        // ignore
      }
    });
    udpListener = sock;
  } catch {
    // Non-fatal
  }
}

function udpDiscoverQuery(timeoutMs = 450) {
  return new Promise((resolve) => {
    let settled = false;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => done(null), timeoutMs);
    sock.on('error', () => done(null));
    sock.on('message', async (msg, rinfo) => {
      const remoteIp = rinfo?.address || '';
      if (!isAllowedTargetIp(remoteIp)) return;
      let data;
      try {
        data = JSON.parse(msg.toString('utf8').trim());
      } catch {
        return;
      }
      if (data?.app !== 'YueJian') return;
      const targetPort = Number(data?.port || DEFAULT_TARGET_PORT);
      if (!isValidPort(targetPort)) return;
      const hit = await probePhone(remoteIp, targetPort, 400);
      if (hit) {
        done(hit);
      }
    });

    sock.bind(0, () => {
      try {
        sock.setBroadcast(true);
      } catch {
        // ignore
      }
      const queryBuf = Buffer.from('YUEJIAN_DISCOVER', 'utf8');
      const targets = new Set();
      if (UDP_TARGET_OVERRIDE) {
        targets.add(UDP_TARGET_OVERRIDE);
      } else {
        targets.add('255.255.255.255');
        for (const iface of getLocalPhysicalIpv4s()) {
          const bcast = computeBroadcastAddress(iface.address, iface.netmask);
          if (bcast) targets.add(bcast);
        }
      }
      for (const addr of targets) {
        try {
          sock.send(queryBuf, UDP_PORT, addr);
        } catch {
          // ignore
        }
      }
    });
  });
}

async function scanSubnetsFast() {
  if (DISABLE_SCAN) return null;
  const ifaces = getLocalPhysicalIpv4s();
  const candidates = [];
  const seen = new Set();
  for (const iface of ifaces) {
    const parts = iface.address.split('.');
    if (parts.length !== 4) continue;
    const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
    for (let i = 1; i <= 254; i++) {
      const ip = `${prefix}.${i}`;
      if (ip === iface.address || seen.has(ip)) continue;
      seen.add(ip);
      candidates.push(ip);
    }
  }
  if (candidates.length === 0) return null;

  let index = 0;
  let found = null;
  const concurrency = Math.min(48, candidates.length);
  const worker = async () => {
    while (!found) {
      const idx = index++;
      if (idx >= candidates.length) break;
      const hit = await probePhone(candidates[idx], DEFAULT_TARGET_PORT, 450);
      if (hit && !found) {
        found = hit;
        break;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return found;
}

async function discoverPhone(force = false) {
  if (discoveryInFlight) return discoveryInFlight;
  if (!force && currentTarget && Date.now() - currentTarget.lastOkAt < 4000) {
    return currentTarget;
  }

  discoveryInFlight = (async () => {
    lastDiscoveryAt = Date.now();

    // 1. Current active target
    if (currentTarget) {
      const hit = await probePhone(currentTarget.ip, currentTarget.port, 350);
      if (hit) return setActiveTarget(hit, 'cached');
    }

    // 2. Last persisted IP
    if (
      lastKnownState &&
      (!currentTarget ||
        lastKnownState.ip !== currentTarget.ip ||
        lastKnownState.port !== currentTarget.port)
    ) {
      const hit = await probePhone(lastKnownState.ip, lastKnownState.port, 350);
      if (hit) return setActiveTarget(hit, 'saved-state');
    }

    // 3. Default gateway candidates (.1 of active physical subnets — hotspot 1-shot hit)
    const gatewayHits = await Promise.all(
      getLocalPhysicalIpv4s().map((iface) => {
        const parts = iface.address.split('.');
        const gw = `${parts[0]}.${parts[1]}.${parts[2]}.1`;
        return gw === iface.address ? Promise.resolve(null) : probePhone(gw, DEFAULT_TARGET_PORT, 400);
      })
    );
    const gwHit = gatewayHits.find(Boolean);
    if (gwHit) return setActiveTarget(gwHit, 'gateway');

    // 4. Active UDP query fallback
    const udpHit = await udpDiscoverQuery(450);
    if (udpHit) return setActiveTarget(udpHit, 'udp-query');

    // 5. Fast parallel /24 scan fallback
    const scanHit = await scanSubnetsFast();
    if (scanHit) return setActiveTarget(scanHit, 'lan-scan');

    currentTarget = null;
    return null;
  })().finally(() => {
    discoveryInFlight = null;
  });

  return discoveryInFlight;
}

function checkSingletonAlreadyRunning() {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: PROXY_HOST,
        port: PROXY_PORT,
        path: '/_companion/status',
        method: 'GET',
        headers: { Host: `127.0.0.1:${PROXY_PORT}` },
        timeout: 300,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            const d = JSON.parse(raw);
            resolve(d?.app === 'YueJianCompanion');
          } catch {
            resolve(false);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function sendJson(res, statusCode, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readSmallJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function buildWaitingHtml() {
  const lastIp = lastKnownState ? `${lastKnownState.ip}:${lastKnownState.port}` : '暂未记录';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>阅见 · 等待手机端上线</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #f4f6f9;
      color: #1c222b;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #fff;
      border: 1px solid #e5e9f0;
      border-radius: 18px;
      padding: 28px 24px;
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 11px;
      border-radius: 999px;
      background: rgba(245, 158, 11, 0.12);
      color: #b45309;
      font-size: 12px;
      font-weight: 600;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #f59e0b;
      animation: pulse 1.6s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.85); }
    }
    h1 { margin: 16px 0 8px; font-size: 21px; }
    p { margin: 0 0 14px; font-size: 14px; line-height: 1.65; color: #526071; }
    .steps {
      background: #f8fafc;
      border: 1px solid #e5e9f0;
      border-radius: 12px;
      padding: 12px 14px;
      font-size: 13px;
      line-height: 1.75;
      color: #334155;
      margin-bottom: 16px;
    }
    .row { display: flex; gap: 8px; }
    button {
      border: none;
      border-radius: 10px;
      padding: 10px 14px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: #1b88ee; color: #fff; flex: 1; }
    .btn-primary:disabled { opacity: 0.65; cursor: wait; }
    .btn-ghost { background: #eef2f6; color: #334155; }
    details { margin-top: 14px; font-size: 13px; color: #64748b; }
    summary { cursor: pointer; user-select: none; }
    .manual { display: flex; gap: 8px; margin-top: 10px; }
    input {
      flex: 1;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 8px 10px;
      font-size: 13px;
      font-family: ui-monospace, monospace;
    }
    .msg { margin-top: 8px; font-size: 12px; min-height: 18px; color: #64748b; }
    .meta { margin-top: 14px; font-size: 11px; color: #94a3b8; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge"><span class="dot"></span>等待手机端上线</div>
    <h1>阅见 · 正在寻找你的手机</h1>
    <p>本页面地址固定为 <b>localhost:${PROXY_PORT}</b>，以后永远不用再记 IP。手机开服后这里会自动刷新进入书架。</p>
    <div class="steps">
      1. 确认手机和电脑连接在<b>同一 Wi-Fi</b>（或手机热点）<br/>
      2. <b>下拉手机通知栏</b>，点一下「<b>阅见电脑端</b>」磁贴即可开服<br/>
      （也可以打开阅见 App →「电脑端」开启）
    </div>
    <div class="row">
      <button id="retry" class="btn-primary">立即重新搜索</button>
    </div>
    <div id="msg" class="msg">每 2 秒自动检测一次…</div>
    <details>
      <summary>高级：手动填写手机 IP</summary>
      <div class="manual">
        <input id="ip" placeholder="例如 192.168.31.180:8899" />
        <button id="bind" class="btn-ghost">连接</button>
      </div>
    </details>
    <div class="meta">上次连接：${lastIp}</div>
  </div>
  <script>
    const msg = document.getElementById('msg');
    const retryBtn = document.getElementById('retry');
    const checkStatus = async () => {
      try {
        const res = await fetch('/_companion/status', { cache: 'no-store' });
        const data = await res.json();
        if (data && data.connected) {
          msg.textContent = '已找到手机 ' + data.target + '，正在进入书架…';
          window.location.reload();
        }
      } catch {}
    };
    const triggerRescan = async () => {
      retryBtn.disabled = true;
      retryBtn.textContent = '正在搜索局域网…';
      msg.textContent = '正在探测上次 IP、热点网关与局域网设备…';
      try {
        const res = await fetch('/_companion/rescan', { method: 'POST' });
        const data = await res.json();
        if (data && data.connected) {
          msg.textContent = '已连接 ' + data.target + '，正在跳转…';
          window.location.reload();
          return;
        }
        msg.textContent = '暂未发现手机端，请确认已点开「阅见电脑端」开关';
      } catch {
        msg.textContent = '检测失败，请稍后重试';
      } finally {
        retryBtn.disabled = false;
        retryBtn.textContent = '立即重新搜索';
      }
    };
    retryBtn.addEventListener('click', triggerRescan);
    document.getElementById('bind').addEventListener('click', async () => {
      const raw = document.getElementById('ip').value.trim();
      const parts = raw.split(':');
      const ip = parts[0].trim();
      const port = Number(parts[1] || ${DEFAULT_TARGET_PORT});
      msg.textContent = '正在连接 ' + ip + ':' + port + ' …';
      try {
        const res = await fetch('/_companion/set-target', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ip, port }),
        });
        const data = await res.json();
        if (data && data.ok && data.connected) {
          window.location.reload();
        } else {
          msg.textContent = data.error || '连接失败，请核对手机 IP 与端口';
        }
      } catch {
        msg.textContent = '请求失败，请检查输入格式';
      }
    });
    setInterval(checkStatus, 2000);
    setTimeout(triggerRescan, 200);
  </script>
</body>
</html>`;
}

function sendWaitingOrOffline(req, res) {
  const accept = String(req.headers.accept || '');
  const isHtmlNav =
    req.method === 'GET' &&
    (req.url === '/' || req.url?.startsWith('/?') || accept.includes('text/html'));
  if (isHtmlNav) {
    const html = Buffer.from(buildWaitingHtml(), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
      'Cache-Control': 'no-store',
    });
    res.end(html);
    return;
  }
  sendJson(res, 503, {
    ok: false,
    error: '手机端暂未连接',
    companionOffline: true,
  });
}

function buildForwardHeaders(req, target) {
  const out = {};
  const targetAuthority = `${target.ip}:${target.port}`;
  const targetOrigin = `http://${targetAuthority}`;

  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    const key = k.toLowerCase();
    if (key === 'connection' || key === 'keep-alive' || key === 'proxy-connection' || key === 'te' || key === 'upgrade') {
      continue;
    }
    if (key === 'host') {
      out.host = targetAuthority;
      continue;
    }
    if (key === 'origin') {
      const originStr = String(v).trim();
      out.origin = isLocalhostOriginUrl(originStr) ? targetOrigin : originStr;
      continue;
    }
    if (key === 'referer') {
      const refStr = String(v).trim();
      if (isLocalhostOriginUrl(refStr)) {
        try {
          const parsed = new URL(refStr);
          out.referer = `${targetOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
        } catch {
          out.referer = refStr;
        }
      } else {
        out.referer = refStr;
      }
      continue;
    }
    out[key] = v;
  }
  out.host = targetAuthority;
  out.connection = 'close';
  return out;
}

function proxyToPhone(req, res, target) {
  const urlPath = req.url || '/';
  const isStreamingRoute = urlPath.startsWith('/api/book-file') || urlPath.startsWith('/api/upload');
  const upstreamHeaders = buildForwardHeaders(req, target);

  const upstreamReq = http.request(
    {
      hostname: target.ip,
      port: target.port,
      path: urlPath,
      method: req.method,
      headers: upstreamHeaders,
      timeout: isStreamingRoute ? 0 : 15_000,
    },
    (upstreamRes) => {
      if (currentTarget && currentTarget.ip === target.ip && currentTarget.port === target.port) {
        currentTarget.lastOkAt = Date.now();
      }
      // Disable idle socket timeout once headers arrive for large Range streams
      if (isStreamingRoute) {
        upstreamRes.setTimeout?.(0);
      }
      const resHeaders = { ...upstreamRes.headers };
      delete resHeaders.connection;
      delete resHeaders['transfer-encoding'];
      res.writeHead(upstreamRes.statusCode || 502, resHeaders);
      upstreamRes.pipe(res);
    }
  );

  upstreamReq.on('timeout', () => {
    upstreamReq.destroy(new Error('Upstream timeout'));
  });

  upstreamReq.on('error', () => {
    if (currentTarget && currentTarget.ip === target.ip && currentTarget.port === target.port) {
      currentTarget = null;
    }
    void discoverPhone(true);
    if (!res.headersSent) {
      sendWaitingOrOffline(req, res);
    } else {
      res.destroy();
    }
  });

  req.on('aborted', () => upstreamReq.destroy());
  res.on('close', () => {
    if (!res.writableEnded) {
      upstreamReq.destroy();
    }
  });

  req.pipe(upstreamReq);
}

async function handleRequest(req, res) {
  // Security guard: block DNS Rebinding and cross-site writes right at companion entry
  if (!isAllowedCompanionHost(req.headers.host)) {
    sendJson(res, 403, { ok: false, error: 'Invalid Host header' });
    return;
  }
  if (!checkSameOriginWrite(req)) {
    sendJson(res, 403, { ok: false, error: 'Cross-site request blocked' });
    return;
  }

  const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${PROXY_PORT}`);
  const pathname = parsedUrl.pathname;

  if (pathname === '/_companion/status' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      app: 'YueJianCompanion',
      version: '2.3.6',
      proxyUrl: `http://localhost:${PROXY_PORT}`,
      connected: Boolean(currentTarget),
      target: currentTarget ? `${currentTarget.ip}:${currentTarget.port}` : null,
      source: currentTarget?.source || null,
      localDistEnabled: hasLocalDist(),
      lastDiscoveryAt,
    });
    return;
  }

  if (pathname === '/_companion/rescan' && req.method === 'POST') {
    const found = await discoverPhone(true);
    sendJson(res, 200, {
      ok: true,
      connected: Boolean(found),
      target: found ? `${found.ip}:${found.port}` : null,
      source: found?.source || null,
    });
    return;
  }

  if (pathname === '/_companion/set-target' && req.method === 'POST') {
    try {
      const body = await readSmallJsonBody(req);
      const ip = String(body?.ip || '').trim();
      const port = Number(body?.port || DEFAULT_TARGET_PORT);
      if (!isAllowedTargetIp(ip) || !isValidPort(port)) {
        sendJson(res, 400, { ok: false, error: '请输入有效的局域网 IPv4 地址与端口' });
        return;
      }
      const hit = await probePhone(ip, port, 1200);
      if (!hit) {
        sendJson(res, 502, { ok: false, error: `无法连接到 ${ip}:${port}（请确认手机服务已开启）` });
        return;
      }
      const target = setActiveTarget(hit, 'manual');
      sendJson(res, 200, {
        ok: true,
        connected: true,
        target: `${target.ip}:${target.port}`,
      });
    } catch {
      sendJson(res, 400, { ok: false, error: '请求参数无效' });
    }
    return;
  }

  let target = currentTarget;
  if (!target) {
    const accept = String(req.headers.accept || '');
    const isHtmlNav =
      req.method === 'GET' && (pathname === '/' || accept.includes('text/html'));
    if (isHtmlNav) {
      target = await Promise.race([
        discoverPhone(false),
        new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
    }
  }

  if (!target) {
    void discoverPhone(false);
    sendWaitingOrOffline(req, res);
    return;
  }

  if (tryServeLocalDist(req, res, pathname)) {
    return;
  }

  proxyToPhone(req, res, target);
}

async function main() {
  const alreadyRunning = await checkSingletonAlreadyRunning();
  if (alreadyRunning) {
    process.exit(0);
  }

  startAlwaysOnUdpListener();

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'Internal companion error' });
      }
    });
  });

  server.listen(PROXY_PORT, PROXY_HOST, () => {
    console.log(`YueJianCompanion listening on http://${PROXY_HOST}:${PROXY_PORT}`);
    void discoverPhone(false);
  });

  const shutdown = () => {
    try {
      udpListener?.close();
    } catch {
      // ignore
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
