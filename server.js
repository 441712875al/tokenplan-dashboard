'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const tencent = require('./lib/tencent');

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
    'X-Content-Type-Options': 'nosniff'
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

async function getOverview(force) {
  const now = Date.now();
  if (!force && overviewCache && now - overviewCache.at < OVERVIEW_TTL_MS) {
    return { data: overviewCache.data, cached: true };
  }
  if (overviewInflight) {
    const data = await overviewInflight;
    return { data, cached: true };
  }
  const auth = tencent.readAuth();
  if (!auth || !auth.cookieHeader) {
    const err = new Error('尚未登录腾讯云，请点击“登录腾讯云”完成授权');
    err.code = 'NO_AUTH';
    throw err;
  }
  overviewInflight = tencent.fetchOverview(auth.cookieHeader);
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
      if (code === 'NO_AUTH' || code === 'AUTH_EXPIRED') {
        overviewCache = null;
        return sendError(res, 401, code, err.message || '登录状态已失效');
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
    return sendJson(res, 200, { ok: true, hasAuth: !!tencent.readAuth() });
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
