'use strict';

// Tencent Cloud API 3.0 client using persistent CAM credentials (SecretId/SecretKey)
// and TC3-HMAC-SHA256 request signing.

const crypto = require('crypto');
const https = require('https');

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmac(key, value) {
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest();
}

function buildAuthorization(opts) {
  const service = opts.service;
  const host = opts.host;
  const payload = opts.payload;
  const timestamp = opts.timestamp;
  const secretId = opts.secretId;
  const secretKey = opts.secretKey;

  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const contentType = 'application/json; charset=utf-8';
  const canonicalHeaders =
    'content-type:' + contentType + '\n' +
    'host:' + host + '\n' +
    'x-tc-action:' + opts.action.toLowerCase() + '\n';
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    sha256Hex(payload)
  ].join('\n');

  const credentialScope = date + '/' + service + '/tc3_request';
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const secretDate = hmac('TC3' + secretKey, date);
  const secretService = hmac(secretDate, service);
  const secretSigning = hmac(secretService, 'tc3_request');
  const signature = crypto.createHmac('sha256', secretSigning).update(stringToSign, 'utf8').digest('hex');

  return 'TC3-HMAC-SHA256 Credential=' + secretId + '/' + credentialScope +
    ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;
}

function callTencentApi(opts) {
  return new Promise((resolve, reject) => {
    const service = opts.service;
    const host = opts.host || service + '.tencentcloudapi.com';
    const action = opts.action;
    const version = opts.version;
    const region = opts.region;
    const secretId = opts.secretId;
    const secretKey = opts.secretKey;
    const token = opts.token;
    const timeoutMs = opts.timeoutMs || 20000;

    if (!secretId || !secretKey) {
      return reject(Object.assign(new Error('缺少 SECRET_ID 或 SECRET_KEY'), { code: 'NO_CREDENTIALS' }));
    }

    const payload = JSON.stringify(opts.data || {});
    const timestamp = Math.floor(Date.now() / 1000);
    const contentType = 'application/json; charset=utf-8';
    const headers = {
      'Content-Type': contentType,
      'Content-Length': Buffer.byteLength(payload),
      'Host': host,
      'X-TC-Action': action,
      'X-TC-Version': version,
      'X-TC-Timestamp': String(timestamp),
      'Authorization': buildAuthorization({ service, host, action, payload, timestamp, secretId, secretKey })
    };
    if (region) headers['X-TC-Region'] = region;
    if (token) headers['X-TC-Token'] = token;

    const started = Date.now();
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const fail = err => {
      if (!err || !err.appCode) {
        err = Object.assign(new Error('无法连接腾讯云 API：' + (err && err.message ? err.message : '网络错误')), { code: 'NETWORK' });
      }
      done(reject, err);
    };
    const req = https.request({
      host,
      path: '/',
      method: 'POST',
      headers
    }, res => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('error', err => fail(err));
      res.on('aborted', () => fail(new Error('腾讯云 API 响应被中断')));
      res.on('close', () => {
        if (!res.complete) fail(new Error('腾讯云 API 响应被中断'));
      });
      res.on('end', () => {
        if (!res.complete) return fail(new Error('腾讯云 API 响应被中断'));
        let json;
        try { json = JSON.parse(raw); } catch (e) {
          return done(reject, Object.assign(new Error('腾讯云 API 返回了无法解析的响应（HTTP ' + res.statusCode + '）'), { code: 'BAD_RESPONSE', httpStatus: res.statusCode }));
        }
        const response = json.Response || json;
        if (response.Error) {
          return done(reject, Object.assign(new Error(response.Error.Message || response.Error.Code || 'API 调用失败'), {
            code: response.Error.Code || 'API_ERROR',
            requestId: response.RequestId || '',
            httpStatus: res.statusCode,
            durationMs: Date.now() - started
          }));
        }
        done(resolve, { response, requestId: response.RequestId || '', durationMs: Date.now() - started, httpStatus: res.statusCode });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('请求腾讯云 API 超时'), { code: 'TIMEOUT', appCode: true })));
    req.on('error', fail);
    req.end(payload);
  });
}

module.exports = { callTencentApi, buildAuthorization };
