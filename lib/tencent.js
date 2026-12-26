'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { callTencentApi } = require('./tencent-aksk');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const AKSK_FILE = path.join(DATA_DIR, 'credentials.json');
const LOGIN_STATUS_FILE = path.join(DATA_DIR, 'login-status.json');

const BJ_OFFSET = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const DETAIL_PAGE_SIZE = 100;
const DETAIL_MAX_PAGES = 5;

function apiError(code, message, extra) {
  const err = new Error(message || code);
  err.code = code;
  err.isApi = true;
  if (extra) Object.assign(err, extra);
  return err;
}

/* ----------------------------- auth storage ----------------------------- */

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

function readAuth() {
  try {
    const raw = fs.readFileSync(AUTH_FILE, 'utf8');
    const auth = JSON.parse(raw);
    if (!auth || !auth.cookieHeader) return null;
    return auth;
  } catch (e) {
    return null;
  }
}

function writeAuth(auth) {
  ensureDataDir();
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2), { mode: 0o600 });
  try { fs.chmodSync(AUTH_FILE, 0o600); } catch (e) {}
}

function readLoginStatus() {
  try {
    return JSON.parse(fs.readFileSync(LOGIN_STATUS_FILE, 'utf8'));
  } catch (e) {
    return { state: 'idle' };
  }
}

function writeLoginStatus(status) {
  ensureDataDir();
  fs.writeFileSync(LOGIN_STATUS_FILE, JSON.stringify(status, null, 2), { mode: 0o600 });
}

/* -------------------------- AK/SK credential storage -------------------- */

function readAkskEnv() {
  const secretId = process.env.SECRET_ID || process.env.TENCENTCLOUD_SECRET_ID || '';
  const secretKey = process.env.SECRET_KEY || process.env.TENCENTCLOUD_SECRET_KEY || '';
  if (!secretId || !secretKey) return null;
  return {
    secretId,
    secretKey,
    token: process.env.SESSION_TOKEN || process.env.TENCENTCLOUD_SESSION_TOKEN || '',
    source: 'env'
  };
}

function readAkskFile() {
  try {
    const json = JSON.parse(fs.readFileSync(AKSK_FILE, 'utf8'));
    if (!json || !json.secretId || !json.secretKey) return null;
    return {
      secretId: json.secretId,
      secretKey: json.secretKey,
      token: json.token || '',
      savedAt: json.savedAt || '',
      source: 'file'
    };
  } catch (e) {
    return null;
  }
}

function writeAkskFile(creds) {
  ensureDataDir();
  const payload = {
    secretId: creds.secretId,
    secretKey: creds.secretKey,
    token: creds.token || '',
    savedAt: new Date().toISOString()
  };
  fs.writeFileSync(AKSK_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  try { fs.chmodSync(AKSK_FILE, 0o600); } catch (e) {}
  return payload.savedAt;
}

function removeAkskFile() {
  try { fs.unlinkSync(AKSK_FILE); return true; } catch (e) { return false; }
}

// Credentials explicitly saved on this machine (via the menu bar settings
// window or `npm run aksk:save`) take precedence over values inherited from the
// process environment, which may be stale or come from a different shell.
function readAkskCredentials() {
  return readAkskFile() || readAkskEnv();
}

// Returns the configured sessions in preference order. TP_AUTH_MODE can force
// "cookie" or "aksk"; the default "auto" prefers AK/SK and falls back to the
// console login session.
function resolveSessions(options) {
  options = options || {};
  const mode = String(options.authMode || process.env.TP_AUTH_MODE || 'auto').toLowerCase();
  const sessions = [];
  if (mode !== 'cookie') {
    const aksk = readAkskCredentials();
    if (aksk) {
      sessions.push({
        kind: 'aksk',
        source: aksk.source,
        secretId: aksk.secretId,
        secretKey: aksk.secretKey,
        token: aksk.token || ''
      });
    }
  }
  if (mode !== 'aksk') {
    const cookieAuth = readAuth();
    if (cookieAuth && cookieAuth.cookieHeader) {
      sessions.push({ kind: 'cookie', source: 'auth.json', cookieHeader: cookieAuth.cookieHeader });
    }
  }
  return sessions;
}

/* ----------------------------- cookie helpers ---------------------------- */

function isTencentCloudDomain(domain) {
  const d = String(domain || '').replace(/^\./, '');
  return d === 'cloud.tencent.com' || d.endsWith('.cloud.tencent.com') ||
         d === 'cloud.tencent.cn' || d.endsWith('.cloud.tencent.cn');
}

// Build the Cookie header used for console API calls from CDP cookies.
function buildCookieHeader(cookies) {
  return (cookies || [])
    .filter(c => isTencentCloudDomain(c.domain))
    .map(c => c.name + '=' + c.value)
    .join('; ');
}

function cookieValue(cookieHeader, name) {
  const parts = String(cookieHeader || '').split(/;\s*/);
  for (const p of parts) {
    const idx = p.indexOf('=');
    if (idx > 0 && p.slice(0, idx) === name) return p.slice(idx + 1);
  }
  return '';
}

function deriveUin(cookieHeader) {
  const raw = cookieValue(cookieHeader, 'uin');
  const digits = raw.replace(/\D/g, '');
  return digits || '';
}

// Tencent console derives csrfCode from the session key (DJB-style hash).
function deriveCsrf(cookieHeader) {
  const skey = cookieValue(cookieHeader, 'skey') || cookieValue(cookieHeader, 'p_skey');
  if (!skey) return '';
  let hash = 5381;
  for (let i = 0; i < skey.length; i++) hash += (hash << 5) + skey.charCodeAt(i);
  return String(2147483647 & hash);
}

function authInfo(cookieHeader) {
  return { cookieHeader, uin: deriveUin(cookieHeader), csrfCode: deriveCsrf(cookieHeader) };
}

/* ----------------------------- API transport ----------------------------- */

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function callCapi(cookieHeader, serviceType, cmd, data) {
  const info = authInfo(cookieHeader);
  if (!info.uin || !info.csrfCode) {
    return Promise.reject(apiError('AUTH_EXPIRED', '未登录或登录状态已失效'));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const fail = err => {
      if (err && err.isApi) return done(reject, err);
      done(reject, apiError('NETWORK', '无法连接腾讯云：' + (err && err.message ? err.message : '网络错误')));
    };
    const qs = [
      'cmd=' + encodeURIComponent(cmd),
      'action=delegate',
      'serviceType=' + encodeURIComponent(serviceType),
      'secure=1', 'version=3', 'json=1', 'dictId=3216', 'sts=1',
      't=' + Date.now(),
      'uin=' + info.uin,
      'ownerUin=' + info.uin,
      'csrfCode=' + info.csrfCode
    ].join('&');
    const body = JSON.stringify({ regionId: 1, serviceType, cmd, data });
    const req = https.request({
      host: 'console.cloud.tencent.com',
      path: '/cgi/capi?' + qs,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'Cookie': cookieHeader,
        'Origin': 'https://console.cloud.tencent.com',
        'Referer': 'https://console.cloud.tencent.com/tokenhub/tokenplan',
        'User-Agent': USER_AGENT,
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9'
      }
    }, res => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('error', err => fail(err));
      res.on('aborted', () => done(reject, apiError('NETWORK', '腾讯云响应被中断')));
      res.on('close', () => {
        if (!res.complete) done(reject, apiError('NETWORK', '腾讯云响应被中断'));
      });
      res.on('end', () => {
        if (!res.complete) return done(reject, apiError('NETWORK', '腾讯云响应被中断'));
        let json;
        try { json = JSON.parse(raw); } catch (e) {
          return done(reject, apiError('BAD_RESPONSE', '腾讯云返回了无法解析的响应（HTTP ' + res.statusCode + '）'));
        }
        const msg = String(json.msg || json.message || (json.errObj && json.errObj.msg) || '');
        if (json.code === 9 || json.mccode === 9 || /CSRF|登录态|重新登录/i.test(msg)) {
          return done(reject, apiError('AUTH_EXPIRED', msg || '登录状态已过期，请重新登录'));
        }
        if (json.code !== 0 && json.code !== undefined) {
          return done(reject, apiError('API_ERROR', msg || ('腾讯云接口错误（code ' + json.code + '）')));
        }
        const outer = json.data || {};
        if (outer.code !== 0 && outer.code !== undefined) {
          const m = String(outer.msg || outer.message || '');
          if (outer.code === 9 || /CSRF|登录态|重新登录/i.test(m)) {
            return done(reject, apiError('AUTH_EXPIRED', m || '登录状态已过期，请重新登录'));
          }
          return done(reject, apiError('API_ERROR', m || ('腾讯云接口错误（code ' + outer.code + '）')));
        }
        const resp = outer.data && outer.data.Response;
        if (!resp || typeof resp !== 'object') {
          return done(reject, apiError('API_ERROR', '腾讯云接口返回数据结构异常'));
        }
        if (resp.Error) {
          const em = resp.Error.Message || resp.Error.Code || '接口调用失败';
          return done(reject, apiError('API_ERROR', cmd + '：' + em));
        }
        done(resolve, resp);
      });
    });
    req.setTimeout(20000, () => req.destroy(apiError('TIMEOUT', '请求腾讯云接口超时')));
    req.on('error', fail);
    req.end(body);
  });
}

/* ----------------------------- date helpers ------------------------------ */

function toNumber(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

function round(n, digits) {
  const m = Math.pow(10, digits || 0);
  return Math.round((n + Number.EPSILON) * m) / m;
}

function bjDateStr(ms) {
  return new Date(ms + BJ_OFFSET).toISOString().slice(0, 10);
}

function bjDateStartIso(dateStr) {
  return dateStr + 'T00:00:00+08:00';
}

function bjNowIso(ms) {
  return new Date(ms + BJ_OFFSET).toISOString().slice(0, 19) + '+08:00';
}

function addDays(dateStr, delta) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function parseBjTime(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    const t = Date.parse(s.replace(' ', 'T') + '+08:00');
    return isNaN(t) ? null : t;
  }
  const t = Date.parse(s);
  return isNaN(t) ? null : t;
}

function tsToBjDate(ts) {
  return new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
}

function tsToBjTime(ts) {
  return new Date((ts + 8 * 3600) * 1000).toISOString().slice(11, 16);
}

/* ----------------------------- package parsing --------------------------- */

function inferRegion(pkgId) {
  const m = /^pre-tp-([a-z]{2,})-/.exec(String(pkgId || ''));
  const code = m ? m[1] : '';
  const names = { gz: '广州', sh: '上海', bj: '北京', cd: '成都', nj: '南京', sz: '深圳' };
  const apiRegions = { gz: 'ap-guangzhou', sh: 'ap-shanghai', bj: 'ap-beijing', cd: 'ap-chengdu', nj: 'ap-nanjing', sz: 'ap-shenzhen' };
  return {
    code,
    name: names[code] || '',
    apiRegion: apiRegions[code] || 'ap-guangzhou'
  };
}

function inferPlan(pkg) {
  const key = String(pkg.PrepayInquiryKey || '') + ' ' + String(pkg.SubProductCode || '') + ' ' + String(pkg.PkgId || '');
  const lower = key.toLowerCase();
  let tier = '';
  if (/(^|[_-])max(?![a-z])/.test(lower)) tier = 'Max';
  else if (/(^|[_-])pro(?![a-z])/.test(lower)) tier = 'Pro';
  else if (/(^|[_-])standard(?![a-z])/.test(lower)) tier = 'Standard';
  else if (/(^|[_-])lite(?![a-z])/.test(lower)) tier = 'Lite';
  const isHy = /(^|[_-])hy(?![a-z])/.test(lower) || String(pkg.ProductType || '').indexOf('hunyuan') >= 0;
  if (!tier) return isHy ? 'Hy Token Plan' : '';
  return (isHy ? 'Hy ' : '') + tier;
}

function parsePackage(pkg, nowMs) {
  const totalCredits = toNumber(pkg.TotalCredits);
  const usedCredits = toNumber(pkg.TotalUsed);
  const remainingCredits = Math.max(0, totalCredits - usedCredits);
  const inputToken = toNumber(pkg.InputToken);
  const outputToken = toNumber(pkg.OutputToken);
  const cacheToken = toNumber(pkg.CacheToken);
  const cacheWriteToken = toNumber(pkg.CacheWrite5mToken) + toNumber(pkg.CacheWrite1hToken);
  const cachedInputToken = cacheToken + cacheWriteToken;
  const inputTotalToken = inputToken + cachedInputToken;
  const totalToken = inputToken + cachedInputToken + outputToken;

  const startMs = parseBjTime(pkg.StartTime);
  const expireMs = parseBjTime(pkg.ExpireTime);
  const remainingDays = expireMs ? Math.max(0, Math.ceil((expireMs - nowMs) / DAY_MS)) : 0;
  const totalDays = startMs && expireMs ? (expireMs - startMs) / DAY_MS : 0;
  const elapsedDays = startMs && expireMs ? Math.min(totalDays, Math.max(0, (nowMs - startMs) / DAY_MS)) : 0;
  const elapsedPercent = totalDays > 0 ? Math.min(100, Math.max(0, elapsedDays / totalDays * 100)) : 0;
  const region = inferRegion(pkg.PkgId);
  const productType = String(pkg.ProductType || 'personal');
  const name = productType === 'personal-hunyuan' ? 'Hy Token Plan' : (productType === 'personal' ? '通用 Token Plan' : productType);

  return {
    pkgId: pkg.PkgId || '',
    name,
    plan: inferPlan(pkg),
    region: region.name,
    regionCode: region.code,
    apiRegion: region.apiRegion,
    productType,
    status: String(pkg.PackageStatus || 'UNKNOWN').toUpperCase(),
    autoRenew: toNumber(pkg.AutoRenewFlag) === 1,
    totalCredits: round(totalCredits, 6),
    usedCredits: round(usedCredits, 6),
    remainingCredits: round(remainingCredits, 6),
    usedPercent: totalCredits > 0 ? usedCredits / totalCredits * 100 : 0,
    startTime: pkg.StartTime || '',
    expireTime: pkg.ExpireTime || '',
    startMs: startMs || 0,
    expireMs: expireMs || 0,
    totalToken,
    inputToken,
    inputTotalToken,
    outputToken,
    cacheToken,
    cacheWriteToken,
    cachedInputToken,
    cacheHitRate: inputTotalToken > 0 ? cachedInputToken / inputTotalToken * 100 : 0,
    cycle: {
      remainingDays,
      totalDays: round(totalDays, 2),
      elapsedDays: round(elapsedDays, 2),
      elapsedPercent: round(elapsedPercent, 1),
      expired: !!(expireMs && nowMs >= expireMs)
    }
  };
}

/* ----------------------------- monitor parsing --------------------------- */

function monitorDataPayload(pkg, uin, metric, startIso, endIso, period) {
  return {
    StartTime: startIso,
    EndTime: endIso,
    MetricName: metric,
    Namespace: 'qce/token_hub',
    Period: period,
    Instances: [{
      Dimensions: [
        { Name: 'tp_e_uin', Value: String(uin) },
        { Name: 'tp_e_pkgid', Value: pkg.pkgId }
      ]
    }]
  };
}

function monitorCookie(cookieHeader, pkg, metric, startIso, endIso, period) {
  const data = monitorDataPayload(pkg, deriveUin(cookieHeader), metric, startIso, endIso, period);
  data.Action = 'GetMonitorData';
  data.Version = '2018-07-24';
  data.Region = pkg.apiRegion;
  data.Language = 'zh-CN';
  return callCapi(cookieHeader, 'monitor', 'GetMonitorData', data);
}

function parseMonitorPoints(resp) {
  const dp = resp && resp.DataPoints && resp.DataPoints[0];
  if (!dp || !Array.isArray(dp.Timestamps) || !Array.isArray(dp.Values)) return [];
  const out = [];
  for (let i = 0; i < dp.Timestamps.length; i++) {
    const t = Number(dp.Timestamps[i]);
    const v = Number(dp.Values[i]);
    if (isFinite(t) && isFinite(v)) out.push({ t, v });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

function sumValues(points) {
  return points.reduce((acc, p) => acc + p.v, 0);
}

/* ----------------------------- detail parsing ---------------------------- */

async function fetchUsageDetails(tokenhubCall, fromIso, toIso) {
  const rows = [];
  let context = '';
  let complete = false;
  let pages = 0;
  let listOver = false;
  while (pages < DETAIL_MAX_PAGES) {
    const data = {
      Version: '2026-03-22',
      ProductType: 'personal',
      From: fromIso,
      To: toIso,
      Sort: 'desc',
      Limit: DETAIL_PAGE_SIZE
    };
    if (context) data.Context = context;
    const resp = await tokenhubCall('DescribeTokenPlanPersonalApiKeyUsageDetail', data);
    const set = Array.isArray(resp.DetailSet) ? resp.DetailSet : [];
    pages++;
    for (let i = 0; i < set.length; i++) rows.push(set[i]);
    listOver = !!resp.ListOver;
    context = resp.Context || '';
    if (listOver || set.length < DETAIL_PAGE_SIZE || !context) { complete = true; break; }
  }
  return { rows, complete, listOver, pages };
}

function mapDetailRow(d) {
  const timestamp = Date.parse(d.RequestTime || '');
  const validTs = isNaN(timestamp) ? 0 : timestamp;
  const bjIso = validTs ? new Date(validTs + BJ_OFFSET).toISOString() : '';
  // In the detail ledger InputToken already includes cached input; cache-write
  // tokens are also reported inside InputToken.
  const inputToken = toNumber(d.InputToken);
  const outputToken = toNumber(d.OutputToken);
  const cacheToken = toNumber(d.CacheToken);
  const cacheWriteToken = toNumber(d.CacheWrite5mToken) + toNumber(d.CacheWrite1hToken);
  const uncachedInputToken = Math.max(0, inputToken - cacheToken - cacheWriteToken);
  const totalToken = toNumber(d.TotalToken) || (inputToken + outputToken);
  // Usage detail buckets are right-aligned 5-minute windows ending at bucketT;
  // this matches the timestamps returned by GetMonitorData (Period=300).
  const bucketT = validTs ? Math.ceil((validTs + 1) / 300000) * 300 : 0;
  return {
    id: d.RequestId || '',
    timestamp: validTs,
    time: bjIso ? bjIso.slice(11, 19) : '',
    dateTime: bjIso ? bjIso.slice(0, 10) + ' ' + bjIso.slice(11, 19) : '',
    model: d.ModelName || '未知模型',
    inputToken,
    uncachedInputToken,
    outputToken,
    cacheToken,
    cacheWriteToken,
    totalToken,
    bucketT,
    credits: toNumber(d.TotalQuota)
  };
}

function buildModelUsage(rows) {
  const groups = new Map();
  let allTokens = 0;
  let allCredits = 0;
  for (const r of rows) {
    const key = r.model || '未知模型';
    let g = groups.get(key);
    if (!g) {
      g = { model: key, tokens: 0, credits: 0, requests: 0, inputToken: 0, outputToken: 0, cacheToken: 0 };
      groups.set(key, g);
    }
    g.tokens += r.totalToken;
    g.credits += r.credits;
    g.requests += 1;
    g.inputToken += r.inputToken;
    g.outputToken += r.outputToken;
    g.cacheToken += r.cacheToken;
    allTokens += r.totalToken;
    allCredits += r.credits;
  }
  const list = Array.from(groups.values()).sort((a, b) => b.tokens - a.tokens);
  let out = list.map(g => ({
    model: g.model,
    tokens: g.tokens,
    credits: round(g.credits, 6),
    requests: g.requests,
    share: allTokens > 0 ? g.tokens / allTokens * 100 : 0,
    isOther: false
  }));
  if (out.length > 6) {
    const top = out.slice(0, 5);
    const rest = out.slice(5);
    const otherTokens = rest.reduce((a, b) => a + b.tokens, 0);
    const otherCredits = rest.reduce((a, b) => a + b.credits, 0);
    const otherRequests = rest.reduce((a, b) => a + b.requests, 0);
    top.push({
      model: '其他 ' + rest.length + ' 个模型',
      tokens: otherTokens,
      credits: round(otherCredits, 6),
      requests: otherRequests,
      share: allTokens > 0 ? otherTokens / allTokens * 100 : 0,
      isOther: true
    });
    out = top;
  }
  return { models: out, tokens: allTokens, credits: allCredits };
}

/* ----------------------------- projection -------------------------------- */

function buildProjection(daily7, remainingCredits, remainingDays, nowMs) {
  const windowDays = daily7.length || 7;
  const sumCredits = daily7.reduce((a, d) => a + d.credits, 0);
  const sumTokens = daily7.reduce((a, d) => a + d.tokens, 0);
  const avgDailyCredits7 = sumCredits / windowDays;
  const avgDailyTokens7 = sumTokens / windowDays;
  const dailyBudget = remainingDays > 0 ? remainingCredits / remainingDays : null;

  let projectedDays = null;
  let projectedRemainingCredits = null;
  let exhaustDate = null;
  let status = 'unknown';

  if (remainingDays > 0 && remainingCredits <= 0) {
    status = 'critical';
  } else if (avgDailyCredits7 > 0) {
    projectedDays = remainingCredits / avgDailyCredits7;
    projectedRemainingCredits = remainingCredits - avgDailyCredits7 * remainingDays;
    if (remainingDays > 0) {
      const exhaustMs = (nowMs || Date.now()) + projectedDays * DAY_MS;
      exhaustDate = bjDateStr(exhaustMs);
      if (projectedRemainingCredits >= 0) status = 'good';
      else if (projectedDays >= remainingDays * 0.75) status = 'warning';
      else status = 'critical';
    }
  }

  return {
    windowDays,
    avgDailyCredits7: round(avgDailyCredits7, 2),
    avgDailyTokens7: round(avgDailyTokens7, 0),
    dailyBudget: dailyBudget === null ? null : round(dailyBudget, 2),
    projectedDays: projectedDays === null ? null : round(projectedDays, 1),
    projectedRemainingCredits: projectedRemainingCredits === null ? null : round(projectedRemainingCredits, 1),
    exhaustDate,
    status
  };
}

/* ----------------------------- overview ---------------------------------- */

function isAuthError(err) {
  if (!err) return false;
  if (err.code === 'AUTH_EXPIRED' || err.code === 'NO_AUTH') return true;
  const code = String(err.code || '');
  return /^AuthFailure/.test(code) || code === 'UnauthorizedOperation' || code === 'Forbidden';
}

// Resolve the owner UIN for monitor dimensions when using AK/SK. With a
// sub-account key, GetCallerIdentity.AccountId is the root account UIN, which
// is what qce/token_hub expects.
async function resolveAkskUin(session, pkg, region, warnings) {
  if (session._uin) return session._uin;
  try {
    const result = await callTencentApi({
      service: 'sts',
      action: 'GetCallerIdentity',
      version: '2018-08-13',
      region: region,
      secretId: session.secretId,
      secretKey: session.secretKey,
      token: session.token,
      data: {}
    });
    const r = result.response || {};
    const uin = String(r.AccountId || r.Uin || r.UserId || '');
    if (uin) {
      session._uin = uin;
      session._identityType = r.Type || '';
      return uin;
    }
  } catch (err) {
    // sts:GetCallerIdentity is optional when the UIN is provided explicitly.
    if (session.uin) { session._uin = String(session.uin); return session._uin; }
    warnings.push('无法通过 sts:GetCallerIdentity 获取账号 UIN，监控趋势不可用：' + err.message);
    return '';
  }
  warnings.push('无法通过 sts:GetCallerIdentity 获取账号 UIN，监控趋势不可用');
  return '';
}

async function fetchOverview(sessionOrCookie, options) {
  options = options || {};
  const nowMs = options.now || Date.now();
  const warnings = [];
  const session = typeof sessionOrCookie === 'string'
    ? { kind: 'cookie', cookieHeader: sessionOrCookie }
    : (sessionOrCookie || {});
  if (session.kind !== 'aksk' && session.kind !== 'cookie') {
    if (session.cookieHeader) session.kind = 'cookie';
    else if (session.secretId && session.secretKey) session.kind = 'aksk';
  }
  const isAkSk = session.kind === 'aksk';
  const apiRegion = options.region || process.env.TENCENT_REGION || 'ap-guangzhou';

  async function tokenhubCall(cmd, data) {
    if (isAkSk) {
      // The console proxy accepts Version/Language inside the JSON body, while
      // the public Cloud API only accepts them as headers (X-TC-Version).
      const clean = Object.assign({}, data);
      delete clean.Version;
      delete clean.Language;
      delete clean.Action;
      const result = await callTencentApi({
        service: 'tokenhub',
        action: cmd,
        version: '2026-03-22',
        region: apiRegion,
        secretId: session.secretId,
        secretKey: session.secretKey,
        token: session.token,
        data: clean
      });
      return result.response;
    }
    return callCapi(session.cookieHeader, 'tokenhub', cmd, data);
  }

  const pkgRaw = await tokenhubCall('DescribeTokenPlanPersonalPackage', {
    Version: '2026-03-22',
    ProductType: 'personal',
    Language: 'zh-CN'
  });
  if (String(pkgRaw.PackageStatus || '').toUpperCase() === 'UNPURCHASED' || !pkgRaw.PkgId) {
    throw apiError('NO_PACKAGE', '当前账号没有可用的 Token Plan 个人版套餐');
  }
  const pkg = parsePackage(pkgRaw, nowMs);

  const today = bjDateStr(nowMs);
  const todayStart = bjDateStartIso(today);
  const nowIso = bjNowIso(nowMs);
  const days30StartDate = addDays(today, -29);
  const days30Start = bjDateStartIso(days30StartDate);

  let monitorUin = '';
  if (isAkSk) {
    monitorUin = await resolveAkskUin(session, pkg, apiRegion, warnings);
  } else {
    monitorUin = deriveUin(session.cookieHeader);
  }

  async function safeMonitor(metric, startIso, endIso, period) {
    if (!monitorUin) return [];
    try {
      let resp;
      if (isAkSk) {
        const result = await callTencentApi({
          service: 'monitor',
          action: 'GetMonitorData',
          version: '2018-07-24',
          region: pkg.apiRegion,
          secretId: session.secretId,
          secretKey: session.secretKey,
          token: session.token,
          data: monitorDataPayload(pkg, monitorUin, metric, startIso, endIso, period)
        });
        resp = result.response;
      } else {
        resp = await monitorCookie(session.cookieHeader, pkg, metric, startIso, endIso, period);
      }
      return parseMonitorPoints(resp);
    } catch (err) {
      if (isAuthError(err)) throw err;
      warnings.push('监控指标 ' + metric + ' 拉取失败：' + err.message);
      return [];
    }
  }

  // Monitor data (delayed by a few minutes) and today's request details are
  // fetched in parallel. Details are fresher, so they take precedence in the
  // 5-minute buckets they cover.
  const detailTo = today + 'T23:59:59+08:00';
  const emptyDetail = { rows: [], complete: false, listOver: false, pages: 0 };
  const detailPromise = fetchUsageDetails(tokenhubCall, todayStart, detailTo).catch(err => {
    if (isAuthError(err)) throw err;
    warnings.push('调用明细拉取失败：' + err.message);
    return emptyDetail;
  });
  const [results, detailResult] = await Promise.all([
    Promise.all([
      safeMonitor('TpEPkgTotalToken', todayStart, nowIso, 300),
      safeMonitor('TpEPkgTotalCredits', todayStart, nowIso, 300),
      safeMonitor('TpEPkgTotalToken', days30Start, nowIso, 86400),
      safeMonitor('TpEPkgTotalCredits', days30Start, nowIso, 86400)
    ]),
    detailPromise
  ]);
  const todayTokenPoints = results[0];
  const todayCreditPoints = results[1];
  const dailyTokenPoints = results[2];
  const dailyCreditPoints = results[3];

  let mappedRows = detailResult.rows.map(mapDetailRow).filter(r => r.timestamp > 0);
  mappedRows.sort((a, b) => b.timestamp - a.timestamp);
  const detailMeta = {
    fetched: mappedRows.length,
    complete: !!detailResult.complete,
    pages: detailResult.pages,
    from: todayStart,
    to: detailTo
  };

  // Today, 5-minute resolution: right-aligned buckets, details override monitor.
  const tokenByTs = new Map();
  const creditByTs = new Map();
  todayTokenPoints.forEach(p => tokenByTs.set(p.t, p.v));
  todayCreditPoints.forEach(p => creditByTs.set(p.t, p.v));
  const detailBucketTokens = new Map();
  const detailBucketCredits = new Map();
  for (const r of mappedRows) {
    detailBucketTokens.set(r.bucketT, (detailBucketTokens.get(r.bucketT) || 0) + r.totalToken);
    detailBucketCredits.set(r.bucketT, (detailBucketCredits.get(r.bucketT) || 0) + r.credits);
  }
  detailBucketTokens.forEach((v, t) => tokenByTs.set(t, v));
  detailBucketCredits.forEach((v, t) => creditByTs.set(t, v));
  const allTs = Array.from(new Set(Array.from(tokenByTs.keys()).concat(Array.from(creditByTs.keys())))).sort((a, b) => a - b);
  const todaySeries = allTs.map(t => ({
    t,
    time: tsToBjTime(t),
    tokens: tokenByTs.get(t) || 0,
    credits: round(creditByTs.get(t) || 0, 6)
  }));

  // Last 30 days, daily resolution.
  const dailyTokenMap = new Map();
  const dailyCreditMap = new Map();
  dailyTokenPoints.forEach(p => dailyTokenMap.set(tsToBjDate(p.t), p.v));
  dailyCreditPoints.forEach(p => dailyCreditMap.set(tsToBjDate(p.t), p.v));

  const seriesTokens = todaySeries.reduce((a, p) => a + p.tokens, 0);
  const seriesCredits = todaySeries.reduce((a, p) => a + p.credits, 0);
  const todayTokens = todaySeries.length ? seriesTokens : (dailyTokenMap.get(today) || 0);
  const todayCredits = todaySeries.length ? seriesCredits : (dailyCreditMap.get(today) || 0);

  const daily30 = [];
  for (let i = 0; i < 30; i++) {
    const date = addDays(today, i - 29);
    const isToday = date === today;
    daily30.push({
      date,
      label: date.slice(5),
      tokens: isToday ? todayTokens : (dailyTokenMap.get(date) || 0),
      credits: round(isToday ? todayCredits : (dailyCreditMap.get(date) || 0), 6),
      isToday
    });
  }
  const daily7 = daily30.slice(-7);

  // The package token counters refresh in batches, while TotalUsed updates in
  // near real-time. Fold any pending today tokens (from the fresher detail
  // ledger) into the cumulative token totals, allocating by today's mix.
  pkg.cachedInputToken = pkg.cacheToken + pkg.cacheWriteToken;
  pkg.inputTotalToken = pkg.inputToken + pkg.cachedInputToken;
  let tokenAdjustment = 0;
  const cycleStartDate = pkg.startMs ? bjDateStr(pkg.startMs) : '';
  const windowCoversCycle = !!cycleStartDate && cycleStartDate >= days30StartDate;
  let prevDailyTokens = 0;
  for (const d of daily30) if (!d.isToday) prevDailyTokens += d.tokens;
  if (windowCoversCycle && mappedRows.length && todayTokens > 0) {
    const reportedTodayTokens = Math.max(0, pkg.totalToken - prevDailyTokens);
    const pendingTokens = Math.max(0, todayTokens - reportedTodayTokens);
    if (pendingTokens > 0) {
      let dUncached = 0, dCache = 0, dCacheWrite = 0, dOutput = 0, dTotal = 0;
      for (const r of mappedRows) {
        dUncached += r.uncachedInputToken;
        dCache += r.cacheToken;
        dCacheWrite += r.cacheWriteToken;
        dOutput += r.outputToken;
        dTotal += r.totalToken;
      }
      const denom = dTotal > 0 ? dTotal : 1;
      const addCache = pendingTokens * dCache / denom;
      const addCacheWrite = pendingTokens * dCacheWrite / denom;
      const addOutput = pendingTokens * dOutput / denom;
      const addUncached = Math.max(0, pendingTokens - addCache - addCacheWrite - addOutput);
      tokenAdjustment = pendingTokens;
      pkg.inputToken += addUncached;
      pkg.cacheToken += addCache;
      pkg.cacheWriteToken += addCacheWrite;
      pkg.outputToken += addOutput;
      pkg.cachedInputToken = pkg.cacheToken + pkg.cacheWriteToken;
      pkg.inputTotalToken = pkg.inputToken + pkg.cachedInputToken;
      pkg.totalToken = pkg.inputTotalToken + pkg.outputToken;
      pkg.cacheHitRate = pkg.inputTotalToken > 0 ? pkg.cachedInputToken / pkg.inputTotalToken * 100 : 0;
    }
  }
  // Token counts are integral; drop floating-point dust from share allocation.
  pkg.inputToken = Math.round(pkg.inputToken);
  pkg.cacheToken = Math.round(pkg.cacheToken);
  pkg.cacheWriteToken = Math.round(pkg.cacheWriteToken);
  pkg.outputToken = Math.round(pkg.outputToken);
  pkg.cachedInputToken = pkg.cacheToken + pkg.cacheWriteToken;
  pkg.inputTotalToken = pkg.inputToken + pkg.cachedInputToken;
  pkg.totalToken = pkg.inputTotalToken + pkg.outputToken;
  pkg.cacheHitRate = pkg.inputTotalToken > 0 ? pkg.cachedInputToken / pkg.inputTotalToken * 100 : 0;

  const modelAgg = buildModelUsage(mappedRows);
  const recentRequests = mappedRows.slice(0, 100);

  const projection = buildProjection(daily7, pkg.remainingCredits, pkg.cycle.remainingDays, nowMs);

  return {
    fetchedAt: Date.now(),
    todayDate: today,
    authMode: isAkSk ? 'aksk' : 'cookie',
    authSource: isAkSk ? (session.source || 'file') : 'cookie',
    identityType: session._identityType || '',
    package: pkg,
    tokenAdjustment,
    today: {
      date: today,
      tokens: todayTokens,
      credits: round(todayCredits, 6),
      series: todaySeries
    },
    daily: { days7: daily7, days30: daily30 },
    projection,
    modelUsage: modelAgg.models,
    modelUsageMeta: {
      rows: mappedRows.length,
      tokens: modelAgg.tokens,
      credits: round(modelAgg.credits, 6),
      complete: detailMeta.complete
    },
    detail: detailMeta,
    recentRequests,
    warnings
  };
}

module.exports = {
  ROOT,
  DATA_DIR,
  AUTH_FILE,
  AKSK_FILE,
  LOGIN_STATUS_FILE,
  callCapi,
  fetchOverview,
  resolveSessions,
  readAkskEnv,
  readAkskFile,
  readAkskCredentials,
  writeAkskFile,
  removeAkskFile,
  buildCookieHeader,
  authInfo,
  deriveUin,
  deriveCsrf,
  readAuth,
  writeAuth,
  readLoginStatus,
  writeLoginStatus,
  ensureDataDir,
  parseBjTime,
  bjDateStr,
  isAuthError
};
