'use strict';

// Validate persistent CAM AK/SK credentials (SECRET_ID / SECRET_KEY) against
// the TokenHub API, and optionally persist them locally for the menu bar app
// (which does not inherit ~/.zshrc environment variables).
//
// Usage:
//   SECRET_ID=... SECRET_KEY=... node scripts/aksk-setup.js          # test only
//   SECRET_ID=... SECRET_KEY=... node scripts/aksk-setup.js --save   # test + save to data/credentials.json (0600)
//   node scripts/aksk-setup.js --remove                              # delete saved credentials
//   node scripts/aksk-setup.js --status                              # show current credential sources

const tencent = require('../lib/tencent');
const { callTencentApi } = require('../lib/tencent-aksk');

const args = process.argv.slice(2);
const REGION = process.env.TENCENT_REGION || 'ap-guangzhou';

async function testCredentials(creds) {
  const result = await callTencentApi({
    service: 'tokenhub',
    action: 'DescribeTokenPlanPersonalPackage',
    version: '2026-03-22',
    region: REGION,
    secretId: creds.secretId,
    secretKey: creds.secretKey,
    token: creds.token || '',
    data: { ProductType: 'personal' }
  });
  const pkg = result.response;
  let identity = null;
  try {
    const id = await callTencentApi({
      service: 'sts',
      action: 'GetCallerIdentity',
      version: '2018-08-13',
      region: REGION,
      secretId: creds.secretId,
      secretKey: creds.secretKey,
      token: creds.token || '',
      data: {}
    });
    identity = id.response;
  } catch (e) { /* optional */ }
  return { pkg, identity };
}

async function main() {
  if (args.indexOf('--remove') >= 0) {
    const removed = tencent.removeAkskFile();
    console.log(removed ? '已删除本机保存的 AK/SK：' + tencent.AKSK_FILE : '本机没有保存的 AK/SK');
    return;
  }
  if (args.indexOf('--status') >= 0) {
    const env = tencent.readAkskEnv();
    const file = tencent.readAkskFile();
    const cookie = tencent.readAuth();
    console.log('环境变量 AK/SK：' + (env ? '已设置（SECRET_ID 长度 ' + env.secretId.length + '）' : '未设置'));
    console.log('本机凭证文件：' + (file ? '已保存（' + tencent.AKSK_FILE + '）' : '无'));
    console.log('控制台登录态：' + (cookie ? '已保存（' + tencent.AUTH_FILE + '）' : '无'));
    console.log('当前模式：TP_AUTH_MODE=' + (process.env.TP_AUTH_MODE || 'auto') + '，优先使用 ' +
      (tencent.resolveSessions()[0] ? tencent.resolveSessions()[0].kind : '无可用凭证'));
    return;
  }

  const envCreds = tencent.readAkskEnv();
  if (!envCreds) {
    console.error('未检测到环境变量 SECRET_ID / SECRET_KEY');
    process.exit(2);
  }

  console.log('正在验证 AK/SK（Region=' + REGION + '）…');
  let result;
  try {
    result = await testCredentials(envCreds);
  } catch (err) {
    console.error('验证失败：' + (err.code ? err.code + ' ' : '') + err.message);
    process.exit(1);
  }
  const pkg = result.pkg;
  const id = result.identity;
  const type = id && id.Type ? id.Type : '';
  const accountId = id && id.AccountId ? id.AccountId : '';
  console.log('[OK] DescribeTokenPlanPersonalPackage');
  console.log('     套餐：' + pkg.ProductType + ' / ' + pkg.PackageStatus + ' / 已用 ' + pkg.TotalUsed + ' / 总量 ' + pkg.TotalCredits + ' / 到期 ' + pkg.ExpireTime);
  if (id) console.log('     调用身份：' + type + ' / AccountId=' + accountId);
  if (type === 'Root') {
    console.log('[警告] 当前使用的是主账号（Root）密钥，权限覆盖整个腾讯云账号，泄露风险很高。');
    console.log('       建议改用仅授予 QcloudTokenHubReadOnlyAccess + QcloudMonitorReadOnlyAccess 的 CAM 子账号密钥。');
  }

  if (args.indexOf('--save') >= 0) {
    tencent.writeAkskFile(envCreds);
    console.log('[已保存] ' + tencent.AKSK_FILE + '（权限 600，位于 data/ 且不会提交到 Git）');
    console.log('         菜单栏 App 自动启动的本地服务也会读取这份凭证。');
  } else {
    console.log('未保存凭证（仅验证）。需要让菜单栏 App 的自动启动服务也能读取时，追加 --save 运行一次。');
  }
}

main().catch(err => { console.error(err && err.message ? err.message : err); process.exit(1); });
