'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const tencent = require('./lib/tencent');
const { callTencentApi } = require('./lib/tencent-aksk');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = parseInt(process.env.PORT || '5178', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const OVERVIEW_TTL_MS = 15 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

let overviewCache = null; // { at, data }
let overviewInflight = null;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // Local API calls are infrequent; avoid reusing sockets that Node may close
    // on its short default keep-alive timeout (URLSession can otherwise see
    // sporadic "network connection was lost" errors on localhost).
    'Connection': 'close'
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try { rel = decodeURIComponent(rel); } catch (e) { return sendError(res, 400, 'BAD_REQUEST', '无效的请求路径'); }
  const target = path.resolve(PUBLIC_DIR, '.' + rel);
  if (target !== PUBLIC_DIR && target.indexOf(PUBLIC_DIR + path.sep) !== 0) {
    return sendError(res, 403, 'FORBIDDEN', '禁止访问');
  }
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'"
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(target).pipe(res);
  });
}

function invalidateOverview() {
  overviewCache = null;
}

function maskSecretId(id) {
  const s = String(id || '');
  if (!s) return '';
  if (s.length <= 8) return s.slice(0, 2) + '••••';
  return s.slice(0, 4) + '••••••' + s.slice(-4);
}

function readJsonBody(req, limit) {
  const max = limit || 16 * 1024;
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct.indexOf('application/json') !== 0) {
      return reject(Object.assign(new Error('请求必须使用 application/json'), { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' }));
    }
    let size = 0;
    let raw = '';
    req.on('data', chunk => {
      size += chunk.length;
      if (size > max) {
        reject(Object.assign(new Error('请求体过大'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        const json = JSON.parse(raw);
        resolve(json && typeof json === 'object' ? json : {});
      } catch (e) {
        reject(Object.assign(new Error('请求体不是有效的 JSON'), { status: 400, code: 'BAD_JSON' }));
      }
    });
    req.on('error', err => reject(Object.assign(err, { status: 400, code: 'BAD_REQUEST' })));
  });
}

function isLocalOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(origin));
}

function isLoopbackAddress(addr) {
  const a = String(addr || '');
  return a === '::1' || a === '::ffff:127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(a);
}

// Credential routes must only be reachable from this machine, even if the
// server is explicitly bound to a non-loopback HOST (e.g. HOST=0.0.0.0).
function isLocalRequest(req) {
  if (!isLoopbackAddress(req.socket && req.socket.remoteAddress)) return false;
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
}

function akskRegion() {
  return process.env.TENCENT_REGION || 'ap-guangzhou';
}

async function testAkskCredentials(secretId, secretKey, token) {
  const params = {
    region: akskRegion(),
    secretId,
    secretKey,
    token: token || ''
  };
  const pkgRes = await callTencentApi(Object.assign({
    service: 'tokenhub',
    action: 'DescribeTokenPlanPersonalPackage',
    version: '2026-03-22',
    data: { ProductType: 'personal' }
  }, params));
  const pkg = pkgRes.response || {};
  let identity = null;
  let identityWarning = '';
  try {
    const idRes = await callTencentApi(Object.assign({
      service: 'sts',
      action: 'GetCallerIdentity',
      version: '2018-08-13',
      data: {}
    }, params));
    identity = idRes.response || {};
  } catch (e) {
    identityWarning = e && e.message ? e.message : '无法获取调用身份';
  }
  const identityType = identity && identity.Type ? String(identity.Type) : '';
  return {
    accountId: identity && identity.AccountId ? String(identity.AccountId) : '',
    identityType,
    productType: pkg.ProductType || '',
    packageStatus: pkg.PackageStatus || '',
    totalCredits: pkg.TotalCredits || '',
    totalUsed: pkg.TotalUsed || '',
    expireTime: pkg.ExpireTime || '',
    rootWarning: identityType === 'Root',
    identityWarning
  };
}

function importAkskFromShell() {
  return new Promise(resolve => {
    const shell = process.platform === 'win32' ? 'zsh' : '/bin/zsh';
    const cmd = 'printf "__TP_AKSK__%s__TP_SEP__%s__TP_SEP__%s__TP_END__" ' +
      '"${SECRET_ID:-$TENCENTCLOUD_SECRET_ID}" ' +
      '"${SECRET_KEY:-$TENCENTCLOUD_SECRET_KEY}" ' +
      '"${SESSION_TOKEN:-$TENCENTCLOUD_SESSION_TOKEN}"';
    execFile(shell, ['-ic', cmd], { timeout: 8000, maxBuffer: 1024 * 1024, env: process.env }, (err, stdout) => {
      const out = String(stdout || '');
      const m = /__TP_AKSK__([\s\S]*?)__TP_SEP__([\s\S]*?)__TP_SEP__([\s\S]*?)__TP_END__/.exec(out);
      const clean = s => String(s || '').replace(/[\r\n]/g, '').trim();
      if (m) {
        const secretId = clean(m[1]);
        const secretKey = clean(m[2]);
        const token = clean(m[3]);
        if (secretId && secretKey) {
          return resolve({ ok: true, secretId, secretKey, token, source: '~/.zshrc' });
        }
      }
      resolve({
        ok: false,
        error: {
          code: 'SHELL_IMPORT_FAILED',
          message: '未能从交互式 zsh 中读取 SECRET_ID / SECRET_KEY' + (err && err.message ? '（' + err.message + '）' : '')
        }
      });
    });
  });
}

function credentialsStatus() {
  const mode = String(process.env.TP_AUTH_MODE || 'auto').toLowerCase();
  const env = tencent.readAkskEnv();
  const file = tencent.readAkskFile();
  const cookie = tencent.readAuth();
  const active = tencent.readAkskCredentials();
  const sessions = tencent.resolveSessions();
  let overviewMeta = null;
  if (overviewCache && overviewCache.data) {
    const d = overviewCache.data;
    overviewMeta = {
      authMode: d.authMode || '',
      authSource: d.authSource || '',
      fallbackFrom: d.fallbackFrom || '',
      identityType: d.identityType || ''
    };
  }
  return {
    ok: true,
    mode,
    region: akskRegion(),
    envConfigured: !!env,
    fileConfigured: !!file,
    fileSavedAt: file && file.savedAt ? file.savedAt : '',
    cookieConfigured: !!cookie,
    cookieSavedAt: cookie && cookie.savedAt ? cookie.savedAt : '',
    akskSource: active ? active.source : null,
    secretIdMasked: active ? maskSecretId(active.secretId) : '',
    envPreferredOverFile: false,
    filePreferredOverEnv: !!(env && file),
    preferred: sessions.length ? sessions[0].kind : null,
    sessions: sessions.map(s => s.kind),
    active: overviewMeta
  };
}

function authSummary() {
  const mode = String(process.env.TP_AUTH_MODE || 'auto').toLowerCase();
  const sessions = tencent.resolveSessions();
  const aksk = tencent.readAkskCredentials();
  return {
    mode,
    preferred: sessions.length ? sessions[0].kind : null,
    sessions: sessions.map(s => s.kind),
    hasAksk: !!aksk,
    akskSource: aksk ? aksk.source : null,
    hasCookie: !!tencent.readAuth()
  };
}

async function getOverview(force) {
  const now = Date.now();
  if (!force && overviewCache && now - overviewCache.at < OVERVIEW_TTL_MS) {
    return { data: overviewCache.data, cached: true };
  }
  if (overviewInflight) {
    const data = await overviewInflight;
    return { data, cached: true };
  }
  const sessions = tencent.resolveSessions();
  if (!sessions.length) {
    const mode = String(process.env.TP_AUTH_MODE || 'auto').toLowerCase();
    const message = mode === 'aksk'
      ? '未配置 AK/SK 凭证：请设置 SECRET_ID / SECRET_KEY，或运行 node scripts/aksk-setup.js --save'
      : '尚未配置 AK/SK 或登录腾讯云，请点击“登录腾讯云”完成授权';
    const err = new Error(message);
    err.code = 'NO_AUTH';
    throw err;
  }
  overviewInflight = (async () => {
    let lastErr = null;
    for (let i = 0; i < sessions.length; i++) {
      const session = sessions[i];
      try {
        const data = await tencent.fetchOverview(session);
        if (i > 0) {
          data.fallbackFrom = sessions[0].kind;
          data.fallbackReason = lastErr && lastErr.message ? lastErr.message : '';
          console.warn('[overview] ' + sessions[0].kind + ' 凭证不可用，已回退到 ' + session.kind + '：' + data.fallbackReason);
        }
        return data;
      } catch (err) {
        lastErr = err;
        const hasFallback = i < sessions.length - 1;
        if (hasFallback && tencent.isAuthError(err)) continue;
        throw err;
      }
    }
    throw lastErr;
  })();
  try {
    const data = await overviewInflight;
    overviewCache = { at: Date.now(), data };
    return { data, cached: false };
  } finally {
    overviewInflight = null;
  }
}

function startLoginProcess() {
  const script = path.join(__dirname, 'scripts', 'login.js');
  const existing = tencent.readLoginStatus();
  if (existing.state !== 'pending') {
    // Reset immediately so the UI never mistakes a stale "success" for this attempt.
    tencent.writeLoginStatus({
      state: 'pending',
      message: '正在打开登录窗口…',
      updatedAt: new Date().toISOString()
    });
  }
  tencent.ensureDataDir();
  const child = spawn(process.execPath, [script], {
    cwd: __dirname,
    detached: true,
    stdio: 'ignore',
    env: process.env
  });
  child.on('error', () => {});
  child.unref();
}

function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;

  if (pathname === '/api/overview' && req.method === 'GET') {
    const force = urlObj.searchParams.get('force') === '1';
    getOverview(force).then(({ data, cached }) => {
      sendJson(res, 200, {
        ok: true,
        cached,
        fetchedAt: data.fetchedAt,
        data
      });
    }).catch(err => {
      const code = err && err.code ? err.code : 'UNKNOWN';
      if (tencent.isAuthError(err)) {
        overviewCache = null;
        return sendError(res, 401, code, err.message || '凭证无效或登录状态已失效');
      }
      if (code === 'NO_PACKAGE') return sendError(res, 404, code, err.message);
      console.error('[overview]', code, err && err.message);
      return sendError(res, 502, code, err && err.message ? err.message : '拉取数据失败');
    });
    return;
  }

  if (pathname === '/api/login/start' && req.method === 'POST') {
    req.resume();
    const status = tencent.readLoginStatus();
    startLoginProcess();
    return sendJson(res, 200, {
      ok: true,
      login: status.state === 'pending' ? status : { state: 'pending', message: '正在打开登录窗口…' }
    });
  }

  if (pathname === '/api/login/status' && req.method === 'GET') {
    const status = tencent.readLoginStatus();
    return sendJson(res, 200, { ok: true, login: status, hasAuth: !!tencent.readAuth() });
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    const auth = authSummary();
    return sendJson(res, 200, Object.assign({ ok: true, hasAuth: auth.hasCookie || auth.hasAksk }, auth));
  }

  if (pathname === '/api/credentials/status' && req.method === 'GET') {
    if (!isLocalRequest(req) || !isLocalOrigin(req)) return sendError(res, 403, 'FORBIDDEN', '仅允许本机客户端访问');
    return sendJson(res, 200, credentialsStatus());
  }

  if (pathname.indexOf('/api/credentials/') === 0 && req.method === 'POST') {
    if (!isLocalRequest(req) || !isLocalOrigin(req)) return sendError(res, 403, 'FORBIDDEN', '仅允许本机客户端访问');
    const onBodyError = err => sendError(res, (err && err.status) || 400, (err && err.code) || 'BAD_REQUEST', err && err.message ? err.message : '请求无效');

    if (pathname === '/api/credentials/import-shell') {
      req.resume();
      return importAkskFromShell().then(result => sendJson(res, 200, result));
    }

    return readJsonBody(req).then(async body => {
      if (pathname === '/api/credentials/test') {
        let secretId = String(body.secretId || '').trim();
        let secretKey = String(body.secretKey || '').trim();
        let token = String(body.token || '').trim();
        if (!!secretId !== !!secretKey) {
          return sendError(res, 400, 'INVALID_PARAMS', '请同时填写 SecretId 和 SecretKey（或都留空以测试已保存的凭证）');
        }
        if (!secretId && !secretKey) {
          const saved = tencent.readAkskCredentials();
          if (!saved) {
            return sendJson(res, 200, { ok: false, error: { code: 'NO_CREDENTIALS', message: '尚未配置 AK/SK，请粘贴密钥或从 ~/.zshrc 读取' } });
          }
          secretId = saved.secretId;
          secretKey = saved.secretKey;
          token = saved.token || '';
        }
        try {
          const result = await testAkskCredentials(secretId, secretKey, token);
          return sendJson(res, 200, Object.assign({ ok: true }, result));
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: { code: err.code || 'TEST_FAILED', message: err.message || '验证失败' } });
        }
      }

      if (pathname === '/api/credentials/save') {
        const secretId = String(body.secretId || '').trim();
        const secretKey = String(body.secretKey || '').trim();
        const token = String(body.token || '').trim();
        if (!secretId || !secretKey) {
          return sendError(res, 400, 'INVALID_PARAMS', '请填写 SecretId 和 SecretKey');
        }
        let test;
        try {
          test = await testAkskCredentials(secretId, secretKey, token);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: { code: err.code || 'TEST_FAILED', message: err.message || '验证失败，未保存' } });
        }
        let savedAt;
        try {
          savedAt = tencent.writeAkskFile({ secretId, secretKey, token }) || '';
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: { code: 'SAVE_FAILED', message: '无法写入 data/credentials.json：' + (err && err.message ? err.message : '未知错误') } });
        }
        invalidateOverview();
        let warning = '';
        if (tencent.readAkskEnv()) {
          warning = '当前服务进程带有 SECRET_ID / SECRET_KEY 环境变量；已保存的本机凭证优先于环境变量并立即生效。';
        }
        return sendJson(res, 200, { ok: true, saved: true, savedAt, test, warning });
      }

      if (pathname === '/api/credentials/delete') {
        const removed = tencent.removeAkskFile();
        invalidateOverview();
        return sendJson(res, 200, { ok: true, removed, status: credentialsStatus() });
      }

      return sendError(res, 404, 'NOT_FOUND', '接口不存在');
    }).catch(onBodyError);
  }

  return sendError(res, 404, 'NOT_FOUND', '接口不存在');
}

const server = http.createServer((req, res) => {
  let urlObj;
  try {
    urlObj = new URL(req.url, 'http://' + HOST + ':' + PORT);
  } catch (e) {
    return sendError(res, 400, 'BAD_REQUEST', '无效请求');
  }
  if (urlObj.pathname.indexOf('/api/') === 0) {
    return handleApi(req, res, urlObj);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Method Not Allowed');
  }
  return serveStatic(req, res, urlObj.pathname);
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.on('error', err => {
  if (err && err.code === 'EADDRINUSE') {
    console.error('端口 ' + PORT + ' 已被占用。请设置环境变量 PORT 使用其他端口，例如：PORT=5179 npm start');
  } else {
    console.error('服务启动失败：', err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('Token Plan 看板已启动：http://' + HOST + ':' + PORT);
  console.log('数据来源：console.cloud.tencent.com/tokenhub/tokenplan（仅在本机运行）');
});
