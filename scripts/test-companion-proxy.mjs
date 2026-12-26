import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const PROXY_PORT = 28899;
const UDP_PORT = 28898;
const MOCK_PHONE_PORT = 28901;
const TMP_STATE = path.join(os.tmpdir(), `yuejian_companion_test_${Date.now()}.json`);
const SAMPLE_BOOK_BYTES = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
const EXPECTED_COOKIE = 'yj_pair=testtoken123';

function httpReq({ port, host = '127.0.0.1', method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: host, port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function waitForCompanion(timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await httpReq({
        port: PROXY_PORT,
        reqPath: '/_companion/status',
        headers: { Host: `127.0.0.1:${PROXY_PORT}` },
      });
      if (res.statusCode === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Companion did not start in time');
}

function createMockPhoneServer() {
  return http.createServer((req, res) => {
    const expectedHost = `127.0.0.1:${MOCK_PHONE_PORT}`;
    if (req.headers.host !== expectedHost) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Bad Host' }));
      return;
    }

    if (req.method === 'POST') {
      const origin = String(req.headers.origin || '');
      if (origin && origin !== `http://${expectedHost}`) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Cross-site blocked' }));
        return;
      }
    }

    if (req.url === '/api/ping') {
      const cookie = String(req.headers.cookie || '');
      const authenticated = cookie.includes(EXPECTED_COOKIE);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          app: 'YueJian',
          mode: 'lan-host',
          version: '2.3.1',
          authRequired: true,
          authenticated,
        })
      );
      return;
    }

    if (req.url === '/api/auth/pair' && req.method === 'POST') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `${EXPECTED_COOKIE}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
      });
      res.end(JSON.stringify({ ok: true, authRequired: true, authenticated: true }));
      return;
    }

    if (req.url?.startsWith('/api/book-file')) {
      const range = String(req.headers.range || '');
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (m) {
        const start = Number(m[1]);
        const end = Number(m[2]);
        const slice = SAMPLE_BOOK_BYTES.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Type': 'application/pdf',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${SAMPLE_BOOK_BYTES.length}`,
          'Content-Length': slice.length,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Accept-Ranges': 'bytes',
        'Content-Length': SAMPLE_BOOK_BYTES.length,
      });
      res.end(SAMPLE_BOOK_BYTES);
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });
}

async function run() {
  let companionProc = null;
  let mockPhone = null;
  let mockUdp = null;

  try {
    const scriptPath = path.resolve(process.cwd(), 'scripts', 'yuejian-pc-companion.mjs');
    companionProc = spawn(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        YUEJIAN_PROXY_PORT: String(PROXY_PORT),
        YUEJIAN_UDP_PORT: String(UDP_PORT),
        YUEJIAN_TARGET_PORT: String(MOCK_PHONE_PORT),
        YUEJIAN_STATE_FILE: TMP_STATE,
        YUEJIAN_DISABLE_SCAN: '1',
        YUEJIAN_UDP_TARGET: '127.0.0.1',
        YUEJIAN_ALLOW_LOOPBACK: '1',
      },
      stdio: 'pipe',
    });

    await waitForCompanion();

    // 1. Companion Host header DNS Rebinding check
    const badHostRes = await httpReq({
      port: PROXY_PORT,
      reqPath: '/_companion/status',
      headers: { Host: `evil.com:${PROXY_PORT}` },
    });
    assert.equal(badHostRes.statusCode, 403, 'Companion must block invalid Host header');

    // 2. Companion CSRF check on write endpoint
    const badOriginRes = await httpReq({
      port: PROXY_PORT,
      method: 'POST',
      reqPath: '/_companion/rescan',
      headers: {
        Host: `localhost:${PROXY_PORT}`,
        Origin: 'http://evil.example',
      },
    });
    assert.equal(badOriginRes.statusCode, 403, 'Companion must block cross-site POST');

    // 3. Offline waiting page returns friendly Chinese HTML
    const offlineRes = await httpReq({
      port: PROXY_PORT,
      reqPath: '/',
      headers: { Host: `localhost:${PROXY_PORT}`, Accept: 'text/html' },
    });
    assert.equal(offlineRes.statusCode, 200, 'Offline HTML waiting page should return 200');
    assert.ok(offlineRes.body.toString('utf8').includes('阅见'), 'Waiting page must mention 阅见');

    // Start mock phone + UDP responder
    mockPhone = createMockPhoneServer();
    await new Promise((resolve) => mockPhone.listen(MOCK_PHONE_PORT, '127.0.0.1', resolve));

    // 4. Phone-pushed UDP online broadcast automatically registers target
    const announceSock = dgram.createSocket('udp4');
    const onlineMsg = Buffer.from(
      JSON.stringify({ app: 'YueJian', event: 'online', port: MOCK_PHONE_PORT, authRequired: true })
    );
    await new Promise((resolve) => announceSock.send(onlineMsg, UDP_PORT, '127.0.0.1', resolve));
    announceSock.close();

    let autoConnected = false;
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const st = await httpReq({
        port: PROXY_PORT,
        reqPath: '/_companion/status',
        headers: { Host: `localhost:${PROXY_PORT}` },
      });
      const json = JSON.parse(st.body.toString('utf8'));
      if (json.connected && json.target === `127.0.0.1:${MOCK_PHONE_PORT}`) {
        autoConnected = true;
        break;
      }
    }
    assert.ok(autoConnected, 'Phone-pushed UDP online broadcast should auto-connect companion');

    // 5. PC-queried UDP fallback works via /_companion/rescan
    mockUdp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    mockUdp.on('message', (msg, rinfo) => {
      if (msg.toString('utf8').trim().startsWith('YUEJIAN_DISCOVER')) {
        const reply = Buffer.from(
          JSON.stringify({ app: 'YueJian', event: 'discover', port: MOCK_PHONE_PORT, authRequired: true })
        );
        mockUdp.send(reply, rinfo.port, rinfo.address);
      }
    });
    await new Promise((resolve) => mockUdp.bind(UDP_PORT, '127.0.0.1', resolve));

    const rescanRes = await httpReq({
      port: PROXY_PORT,
      method: 'POST',
      reqPath: '/_companion/rescan',
      headers: {
        Host: `localhost:${PROXY_PORT}`,
        Origin: `http://localhost:${PROXY_PORT}`,
      },
    });
    const rescanJson = JSON.parse(rescanRes.body.toString('utf8'));
    assert.equal(rescanJson.connected, true, 'Rescan should discover mock phone');

    // 6. Range 206 byte streaming preserved
    const rangeRes = await httpReq({
      port: PROXY_PORT,
      reqPath: '/api/book-file?path=sample.pdf',
      headers: {
        Host: `localhost:${PROXY_PORT}`,
        Range: 'bytes=10-29',
      },
    });
    assert.equal(rangeRes.statusCode, 206, 'Range request must return 206');
    assert.equal(
      rangeRes.headers['content-range'],
      `bytes 10-29/${SAMPLE_BOOK_BYTES.length}`,
      'Content-Range header must match'
    );
    assert.deepEqual(rangeRes.body, SAMPLE_BOOK_BYTES.subarray(10, 30), 'Range bytes must match exactly');

    // 7. Same-origin POST pairing forwards Set-Cookie
    const pairOkRes = await httpReq({
      port: PROXY_PORT,
      method: 'POST',
      reqPath: '/api/auth/pair',
      headers: {
        Host: `localhost:${PROXY_PORT}`,
        Origin: `http://localhost:${PROXY_PORT}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: '123456' }),
    });
    assert.equal(pairOkRes.statusCode, 200, 'Same-origin pairing POST must succeed');
    const setCookie = (pairOkRes.headers['set-cookie'] || []).join(';');
    assert.ok(setCookie.includes(EXPECTED_COOKIE), 'Set-Cookie must be forwarded verbatim');

    // 8. Cross-site POST to proxied endpoint is blocked
    const pairEvilRes = await httpReq({
      port: PROXY_PORT,
      method: 'POST',
      reqPath: '/api/auth/pair',
      headers: {
        Host: `localhost:${PROXY_PORT}`,
        Origin: 'http://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: '123456' }),
    });
    assert.equal(pairEvilRes.statusCode, 403, 'Cross-site pairing POST must be blocked');

    // 9. Cookie passthrough
    const pingRes = await httpReq({
      port: PROXY_PORT,
      reqPath: '/api/ping',
      headers: {
        Host: `localhost:${PROXY_PORT}`,
        Cookie: EXPECTED_COOKIE,
      },
    });
    const pingJson = JSON.parse(pingRes.body.toString('utf8'));
    assert.equal(pingJson.authenticated, true, 'Cookie must pass through to phone');

    console.log('V231_COMPANION_PROXY_TEST_PASS');
  } finally {
    try {
      mockUdp?.close();
    } catch {
      // ignore
    }
    try {
      mockPhone?.close();
    } catch {
      // ignore
    }
    try {
      companionProc?.kill();
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(TMP_STATE)) fs.unlinkSync(TMP_STATE);
    } catch {
      // ignore
    }
  }
}

run().catch((err) => {
  console.error('V231_COMPANION_PROXY_TEST_FAIL:', err);
  process.exit(1);
});
