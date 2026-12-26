'use strict';

// Probe which TokenHub / Monitor APIs are callable with persistent CAM AK/SK.
// Reads SECRET_ID / SECRET_KEY from the environment; never prints them.
// Usage: node scripts/aksk-probe.js

const fs = require('fs');
const path = require('path');
const { callTencentApi } = require('../lib/tencent-aksk');
const tencent = require('../lib/tencent');

const REGION = process.env.TENCENT_REGION || 'ap-guangzhou';
const secretId = process.env.SECRET_ID || process.env.TENCENTCLOUD_SECRET_ID || '';
const secretKey = process.env.SECRET_KEY || process.env.TENCENTCLOUD_SECRET_KEY || '';
const token = process.env.SESSION_TOKEN || process.env.TENCENTCLOUD_SESSION_TOKEN || '';

function nowBeijing() {
  const ms = Date.now();
  const iso = new Date(ms + 8 * 3600 * 1000).toISOString();
  return { date: iso.slice(0, 10), iso, start: iso.slice(0, 10) + 'T00:00:00+08:00', end: iso.slice(0, 10) + 'T23:59:59+08:00', now: iso.slice(0, 19) + '+08:00' };
}

function summarizeError(err) {
  return { ok: false, code: err.code || 'ERROR', message: err.message, requestId: err.requestId || '' };
}

async function probe(name, fn) {
  try {
    const result = await fn();
    console.log('[OK]   ' + name + ' (' + (result.durationMs || 0) + 'ms)');
    return { name, ok: true, result };
  } catch (err) {
    console.log('[FAIL] ' + name + ' -> ' + (err.code || 'ERROR') + ': ' + err.message);
    return { name, ok: false, error: summarizeError(err) };
  }
}

async function main() {
  if (!secretId || !secretKey) {
    console.error('SECRET_ID / SECRET_KEY 未设置');
    process.exit(2);
  }
  console.log('使用凭证：SECRET_ID 长度 ' + secretId.length + '，SECRET_KEY 长度 ' + secretKey.length + '，Region=' + REGION + (token ? '（含 SESSION_TOKEN）' : ''));

  const bj = nowBeijing();
  const out = { probedAt: new Date().toISOString(), region: REGION, steps: {} };

  // 1. Personal package details
  const pkgStep = await probe('tokenhub:DescribeTokenPlanPersonalPackage', () => callTencentApi({
    service: 'tokenhub', action: 'DescribeTokenPlanPersonalPackage', version: '2026-03-22', region: REGION,
    secretId, secretKey, token,
    data: { ProductType: 'personal' }
  }));
  out.steps.package = pkgStep;
  const pkg = pkgStep.ok ? pkgStep.result.response : null;
  if (pkg) {
    console.log('       字段: ' + Object.keys(pkg).join(', '));
    console.log('       PackageStatus=' + pkg.PackageStatus + ' PkgId=' + pkg.PkgId + ' ResourceId=' + pkg.ResourceId + ' TotalCredits=' + pkg.TotalCredits + ' TotalUsed=' + pkg.TotalUsed + ' ExpireTime=' + pkg.ExpireTime);
  }

  // 2. Caller identity (needed for monitor dimensions in an AK/SK-only setup)
  const identityStep = await probe('sts:GetCallerIdentity', () => callTencentApi({
    service: 'sts', action: 'GetCallerIdentity', version: '2018-08-13', region: REGION,
    secretId, secretKey, token, data: {}
  }));
  out.steps.identity = identityStep;
  if (identityStep.ok) console.log('       ' + JSON.stringify(identityStep.result.response));

  let uin = '';
  if (identityStep.ok) {
    uin = String(identityStep.result.response.AccountId || identityStep.result.response.Uin || identityStep.result.response.UserId || '');
  }
  if (!uin) {
    const auth = tencent.readAuth();
    if (auth && auth.uin) {
      uin = auth.uin;
      console.log('       GetCallerIdentity 不可用，临时回退读取本机登录态 uin 用于监控维度测试');
    }
  }

  // 3. Personal usage detail (exists in CAM actions; not listed in public API overview)
  const detailStep = await probe('tokenhub:DescribeTokenPlanPersonalApiKeyUsageDetail', () => callTencentApi({
    service: 'tokenhub', action: 'DescribeTokenPlanPersonalApiKeyUsageDetail', version: '2026-03-22', region: REGION,
    secretId, secretKey, token,
    data: { ProductType: 'personal', From: bj.start, To: bj.end, Sort: 'desc', Limit: 20 }
  }));
  out.steps.usageDetail = detailStep;
  if (detailStep.ok) {
    const r = detailStep.result.response;
    const list = r.DetailSet || r.List || r.Details || r.Results || [];
    console.log('       字段: ' + Object.keys(r).join(', ') + '；条数=' + list.length + '；首条字段=' + (list[0] ? Object.keys(list[0]).join(',') : '(无)'));
  }

  // 4. Monitor metrics for trends (public Cloud Monitor API)
  const pkgId = pkg ? (pkg.PkgId || pkg.ResourceId || '') : '';
  if (pkg && pkgId && uin) {
    const monitorData = metric => ({
      StartTime: bj.start,
      EndTime: bj.now,
      MetricName: metric,
      Namespace: 'qce/token_hub',
      Period: 300,
      Instances: [{ Dimensions: [{ Name: 'tp_e_uin', Value: String(uin) }, { Name: 'tp_e_pkgid', Value: pkgId }] }]
    });
    for (const metric of ['TpEPkgTotalToken', 'TpEPkgTotalCredits']) {
      const step = await probe('monitor:GetMonitorData ' + metric, () => callTencentApi({
        service: 'monitor', action: 'GetMonitorData', version: '2018-07-24', region: REGION,
        secretId, secretKey, token, data: monitorData(metric)
      }));
      out.steps['monitor_' + metric] = step;
      if (step.ok) {
        const dp = (step.result.response.DataPoints || [])[0] || { Timestamps: [], Values: [] };
        const sum = dp.Values.reduce((a, b) => a + Number(b), 0);
        console.log('       点数=' + dp.Timestamps.length + ' 合计=' + sum.toFixed(2) + ' StartTime=' + step.result.response.StartTime + ' EndTime=' + step.result.response.EndTime);
      }
    }
  } else {
    console.log('[SKIP] monitor:GetMonitorData（缺少 PkgId 或 uin）');
  }

  // 5. Also check model list endpoint (secondary; confirms personal API availability)
  const modelsStep = await probe('tokenhub:DescribeTokenPlanPersonalModelList', () => callTencentApi({
    service: 'tokenhub', action: 'DescribeTokenPlanPersonalModelList', version: '2026-03-22', region: REGION,
    secretId, secretKey, token, data: { ProductType: 'personal' }
  }));
  out.steps.models = modelsStep;
  if (modelsStep.ok) console.log('       Models=' + ((modelsStep.result.response.Models || []).length));

  const outFile = path.join(tencent.DATA_DIR, 'aksk-probe.json');
  tencent.ensureDataDir();
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2), { mode: 0o600 });
  console.log('\n原始探针结果已保存到 ' + outFile);
}

main().catch(err => { console.error(err); process.exit(1); });
