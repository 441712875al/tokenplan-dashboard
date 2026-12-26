'use strict';

// Opens a dedicated Chrome window, waits for the user to finish logging in to
// the Tencent Cloud console, then stores the session cookies locally in
// data/auth.json (mode 0600) for the dashboard server to reuse.
//
// Usage: node scripts/login.js   (or via the "登录腾讯云" button in the UI)

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const tencent = require('../lib/tencent');
const { connectCdp } = require('../lib/ws');

const TARGET_URL = 'https://console.cloud.tencent.com/tokenhub/tokenplan';
const CDP_PORT = parseInt(process.env.LOGIN_CDP_PORT || '9333', 10);
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const CHROME_WAIT_MS = 30 * 1000;
const POLL_MS = 1500;

const LOG_FILE = path.join(tencent.DATA_DIR, 'login.log');

function log(msg) {
  try {
    tencent.ensureDataDir();
    fs.appendFileSync(LOG_FILE, '[' + new Date().toISOString() + '] ' + msg + '\n');
  } catch (e) { /* ignore */ }
  if (process.stdout.isTTY) console.log(msg);
}

function setStatus(state, message, extra) {
  tencent.writeLoginStatus(Object.assign({
    state,
    message: message || '',
    updatedAt: new Date().toISOString()
  }, extra || {}));
}

function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary'
    );
  } else if (process.platform === 'win32') {
    const bases = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    for (const base of bases) {
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else {
    candidates.push(
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
      '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge'
    );
  }
  for (const c of candidates) {
    try { if (c && fs.existsSync(c)) return c; } catch (e) { /* ignore */ }
  }
  return null;
}

function getJson(port, urlPath, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: timeoutMs || 3000 }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Invalid CDP response')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('CDP request timeout')));
    req.on('error', reject);
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function closeBrowser(browserWsUrl, child) {
  try {
    if (browserWsUrl) {
      const browser = await connectCdp(browserWsUrl, { timeout: 3000 });
      try { await browser.send('Browser.close'); } catch (e) { /* ignore */ }
      browser.close();
    }
  } catch (e) { /* ignore */ }
  setTimeout(() => {
    try { if (child && !child.killed) child.kill('SIGTERM'); } catch (e) { /* ignore */ }
  }, 800);
}

async function main() {
  tencent.ensureDataDir();
  const existing = tencent.readLoginStatus();
  if (existing.state === 'pending') {
    try {
      await getJson(CDP_PORT, '/json/version', 1000);
      log('Login already in progress');
      return;
    } catch (e) { /* previous window is gone, start a new one */ }
  }

  setStatus('pending', '请在弹出的浏览器窗口中登录腾讯云账号');

  const chromePath = findChrome();
  if (!chromePath) {
    const msg = '未找到 Chrome 浏览器，请安装 Google Chrome，或设置环境变量 CHROME_PATH 后重试';
    setStatus('error', msg);
    log(msg);
    process.exitCode = 1;
    return;
  }

  const profileDir = path.join(tencent.DATA_DIR, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });

  const chromeArgs = [
    '--user-data-dir=' + profileDir,
    '--remote-debugging-port=' + CDP_PORT,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1360,940',
    '--lang=zh-CN',
    TARGET_URL
  ];
  let child = null;
  let chromeExited = false;
  try {
    if (process.platform === 'darwin') {
      // Launch through LaunchServices (`open -na ... --args`) instead of as a
      // direct child process. This works reliably from background/daemon
      // contexts, and avoids nesting Chrome inside the parent's session.
      const opener = spawn('/usr/bin/open', ['-na', chromePath, '--args'].concat(chromeArgs), {
        stdio: 'ignore',
        detached: false
      });
      opener.on('error', err => log('open launcher error: ' + err.message));
      opener.on('exit', code => { if (code !== 0) log('open exited with code ' + code); });
      opener.unref();
    } else {
      child = spawn(chromePath, chromeArgs, { stdio: 'ignore', detached: false });
      child.on('error', err => log('chrome process error: ' + err.message));
      child.on('exit', code => {
        chromeExited = true;
        log('chrome exited with code ' + code);
        if (tencent.readLoginStatus().state === 'pending') {
          setStatus('error', '登录窗口已关闭，请重新点击登录按钮');
        }
      });
    }
  } catch (e) {
    setStatus('error', '无法启动 Chrome：' + e.message);
    log('spawn failed: ' + e.message);
    process.exitCode = 1;
    return;
  }

  let version = null;
  const waitStart = Date.now();
  while (Date.now() - waitStart < CHROME_WAIT_MS) {
    try {
      version = await getJson(CDP_PORT, '/json/version', 1500);
      if (version && version.webSocketDebuggerUrl) break;
    } catch (e) { /* keep waiting */ }
    await sleep(400);
  }
  if (!version) {
    const msg = '等待 Chrome 启动超时，请确认远程调试端口 ' + CDP_PORT + ' 未被占用';
    setStatus('error', msg);
    log(msg);
    await closeBrowser(null, child);
    process.exitCode = 1;
    return;
  }

  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  let cdp = null;
  let cdpTargetId = '';
  let lastError = '';
  let cdpUnavailable = 0;

  try {
    while (Date.now() < deadline) {
      if (chromeExited) return;
      let targets;
      try {
        targets = await getJson(CDP_PORT, '/json/list', 3000);
        cdpUnavailable = 0;
      } catch (e) {
        cdpUnavailable++;
        if (cdpUnavailable >= 4) {
          const closedMsg = '登录窗口已关闭，请重新点击登录按钮';
          setStatus('error', closedMsg);
          log(closedMsg);
          return;
        }
        await sleep(POLL_MS);
        continue;
      }
      const page = (targets || []).find(t => t.type === 'page' && /^https:\/\/(console\.)?cloud\.tencent\.com\//.test(t.url || '')) ||
                   (targets || []).find(t => t.type === 'page' && !/^(devtools|chrome|about):/.test(t.url || ''));
      if (!page) { await sleep(POLL_MS); continue; }

      if (!cdp || cdp.closed || cdpTargetId !== page.id) {
        try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
        cdp = await connectCdp(page.webSocketDebuggerUrl, { timeout: 5000 });
        cdpTargetId = page.id;
        await cdp.send('Network.enable');
      }

      let allCookies = null;
      try {
        const r = await cdp.send('Network.getAllCookies');
        allCookies = r.cookies || [];
      } catch (e) {
        try { cdp.close(); } catch (e2) { /* ignore */ }
        cdp = null;
        await sleep(POLL_MS);
        continue;
      }

      const cookieHeader = tencent.buildCookieHeader(allCookies);
      const info = tencent.authInfo(cookieHeader);
      if (info.uin && info.csrfCode) {
        try {
          const pkg = await tencent.callCapi(cookieHeader, 'tokenhub', 'DescribeTokenPlanPersonalPackage', {
            Version: '2026-03-22', ProductType: 'personal', Language: 'zh-CN'
          });
          if (pkg && pkg.PackageStatus) {
            tencent.writeAuth({
              cookieHeader,
              uin: info.uin,
              csrfCode: info.csrfCode,
              savedAt: new Date().toISOString(),
              source: 'chrome-login'
            });
            setStatus('success', '登录成功，正在刷新数据', { uin: info.uin });
            log('Login success, uin=' + info.uin);
            try { cdp.close(); } catch (e) { /* ignore */ }
            await closeBrowser(version.webSocketDebuggerUrl, child);
            return;
          }
        } catch (err) {
          if (err && err.code && err.code !== 'AUTH_EXPIRED') lastError = err.message;
        }
      }
      await sleep(POLL_MS);
    }

    const msg = '登录超时，请重新点击登录按钮' + (lastError ? '（' + lastError + '）' : '');
    setStatus('error', msg);
    log(msg);
    try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
    await closeBrowser(version.webSocketDebuggerUrl, child);
    process.exitCode = 1;
  } catch (err) {
    const msg = '登录流程异常：' + (err && err.message ? err.message : String(err));
    setStatus('error', msg);
    log(msg);
    try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
    await closeBrowser(version && version.webSocketDebuggerUrl, child);
    process.exitCode = 1;
  }
}

main().catch(err => {
  try { setStatus('error', '登录流程异常：' + (err && err.message ? err.message : String(err))); } catch (e) {}
  log('fatal: ' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
