# Token Plan 看板

本地运行的腾讯云 Token Plan 用量看板：一眼看清**用了多少 Token、消耗了多少积分、还剩几天**。包含：

- **Web 看板**：完整趋势、今日实时用量、模型占比、调用明细，支持浅色 / 深色主题。
- **macOS 菜单栏 App**：菜单栏只显示剩余天数和一个百分比，例如 `剩余 7天 · 余 77.8%` 或 `剩余 7天 · 已用 22.2%`，可在面板里一键切换；点击弹出原生面板，自动拉起本机服务。

数据全部来自腾讯云 TokenHub（控制台接口或云 API AK/SK），不经过任何第三方服务器。

## 快速开始（Web 看板）

需要 Node.js 14 及以上版本，无需安装 npm 依赖。

```bash
node server.js
# 打开 http://127.0.0.1:5178
```

首次使用点击页面上的 **「打开登录窗口」**，在弹出的 Chrome 中登录腾讯云即可；登录成功后会自动保存会话并加载数据。

也可以命令行登录：

```bash
npm run login
```

## 安装到 macOS 菜单栏

```bash
./macos/install.sh              # 编译并安装到 /Applications/TokenPlan.app，然后启动
./macos/install.sh --autostart  # 额外开启「登录时自动启动」
```

安装后：

- 菜单栏出现图标和文字，只显示剩余天数和用量百分比（默认显示剩余量，例如 `剩余 7天 · 余 77.8%`；77.8% = 剩余积分 ÷ 积分总量）。
- **左键点击**打开原生面板，顶部的「菜单栏显示：剩余量 / 已使用量」开关可以切换菜单栏百分比口径（已使用量 = 已用积分 ÷ 积分总量，例如 `剩余 7天 · 已用 22.2%`），选择会被记住。面板里还可查看积分使用率、Token 消耗、今日用量、缓存占比、近 7 日趋势等。
- **凭证提示与设置**：当数据仍来自控制台登录态（或 AK/SK 失败回退）时，面板顶部会显示「当前使用控制台登录态 · 配置 AK/SK」提示条；点击它，或在 `…` / 右键菜单选择 **「凭证设置…」**，会打开原生设置窗口：
  - 查看当前凭证来源、环境变量 / 本机保存 / 控制台登录态状态；
  - 从 `~/.zshrc` 读取 `SECRET_ID` / `SECRET_KEY`，或手动粘贴；
  - 「测试连接」验证密钥与账号身份（主账号会给出警告），「保存并启用」写入 `data/credentials.json`（权限 600），也支持删除本机保存的密钥。
- **右键点击**或面板 `…` 菜单也可切换「菜单栏显示已使用量」、立即刷新、打开完整看板、凭证设置、开关「登录时自动启动」、退出。
- 面板里的 **「打开完整看板」** 会在浏览器打开 Web 看板。
- App 如果发现本机看板服务没在运行，会自动启动 `node server.js`；电脑重启后也无需手动启动服务。
- 自动启动默认关闭，可在面板右上角 `…` 菜单或右键菜单中开启（下次登录生效）。

> 构建时会把当前项目目录写入 App 的 `Info.plist`，用于自动启动 `server.js`。如果移动了项目目录，请重新执行 `./macos/install.sh`。

## 数据口径

| 看板指标 | 数据来源 | 说明 |
|---|---|---|
| 积分已用 / 总量 / 剩余 | `DescribeTokenPlanPersonalPackage` | 套餐账单口径，`TotalUsed` 近实时更新 |
| 剩余天数 | 套餐 `ExpireTime` | 向上取整，与控制台「剩余天数」一致 |
| Token 消耗总量、输入 / 输出 / 缓存 | 套餐 Token 字段 + 今日调用明细校正 | 套餐 Token 字段约每 10 分钟批量刷新；发现滞后时用今日实时明细补齐，并按今日用量结构分摊到输入 / 缓存 / 输出 |
| 今日 5 分钟用量、每日趋势 | `GetMonitorData`（`TpEPkgTotalToken` / `TpEPkgTotalCredits`） | 监控数据约有几分钟延迟；同一 5 分钟区间优先使用更及时的调用明细 |
| 今日模型占比、调用明细 | `DescribeTokenPlanPersonalApiKeyUsageDetail` | 每次刷新最多拉取最近 500 条（5 页 × 100 条），面板会注明「全部」或「最近 N 条」 |
| 预计可用天数 | 剩余积分 ÷ 近 7 日日均积分消耗 | 按近 7 个自然日（含今日）计算；仅供参考 |

所有时间均按北京时间（UTC+8）统计。

## AK/SK 持久密钥模式（免登录）

除控制台登录态外，看板也支持腾讯云 API 密钥 `SecretId / SecretKey`，使用 TC3-HMAC-SHA256 签名直接调用云 API：

- `tokenhub:DescribeTokenPlanPersonalPackage`（套餐与额度）
- `tokenhub:DescribeTokenPlanPersonalApiKeyUsageDetail`（今日调用明细）
- `monitor:GetMonitorData`（每日 / 5 分钟趋势）
- `sts:GetCallerIdentity`（解析账号 UIN，用于监控维度）

```bash
# 用环境变量验证当前配置（不落盘）
SECRET_ID=... SECRET_KEY=... npm run aksk:check

# 验证并保存到 data/credentials.json（权限 600，已 gitignore）
# 菜单栏 App 自动启动的服务不会继承 ~/.zshrc，环境变量方式仅在终端启动 server 时生效
# 也可以在菜单栏面板的「凭证设置…」窗口里点「从 ~/.zshrc 读取」→「测试连接」→「保存并启用」
SECRET_ID=... SECRET_KEY=... npm run aksk:save

# 查看 / 删除本机保存的密钥；运行完整接口探针
node scripts/aksk-setup.js --status
node scripts/aksk-setup.js --remove
npm run aksk:probe
```

凭证优先级由 `TP_AUTH_MODE` 控制：

- `auto`（默认）：优先 AK/SK；AK/SK 无效或无权限时自动回退到控制台登录态（`data/auth.json`）。在凭证设置里保存的 `data/credentials.json` 优先于进程环境变量 `SECRET_ID` / `SECRET_KEY`，保存后立即生效
- `aksk`：只用 AK/SK，不回退
- `cookie`：只用控制台登录态

也支持 `TENCENTCLOUD_SECRET_ID` / `TENCENTCLOUD_SECRET_KEY`、`SESSION_TOKEN`、`TENCENT_REGION`（默认 `ap-guangzhou`）。Web 看板页脚会显示当前使用的凭证类型（`AK/SK 持久密钥` 或 `控制台登录态`）。

**安全建议**：AK/SK 是长期有效的账号级凭证，权限远大于控制台会话。请使用专用的 CAM 子账号密钥，只授予 `QcloudTokenHubReadOnlyAccess` + `QcloudMonitorReadOnlyAccess`（或仅允许上述 action 的自定义只读策略），并确认其可以调用 `sts:GetCallerIdentity`；不要使用主账号（Root）密钥；密钥只保存在本机，定期轮换。

## 控制台登录态（Cookie 模式）

- 登录由本机服务拉起独立的 Chrome 窗口完成，使用 `data/chrome-profile` 作为专用浏览器配置目录，不影响你日常的 Chrome。
- 会话保存在 `data/auth.json`（文件权限 `600`，已被 `.gitignore` 忽略），仅用于请求腾讯云控制台接口。
- 看板服务只监听 `127.0.0.1:5178`，不会对外网开放。
- 登录态过期后，Web 看板会提示重新登录；菜单栏 App 会显示「打开看板」按钮，点击后在浏览器里重新登录即可。
- 如需彻底退出登录：删除 `data/auth.json` 与 `data/chrome-profile/`。

## 常用命令

```bash
node server.js                    # 启动 Web 看板 + API（默认端口 5178）
PORT=5179 node server.js          # 指定其他端口（菜单栏 App 固定读取 5178）
npm run login                     # 命令行打开腾讯云登录窗口
npm run aksk:check                # 验证环境变量里的 AK/SK（不保存）
npm run aksk:save                 # 验证并保存 AK/SK 到 data/credentials.json
npm run aksk:probe                # 探测 AK/SK 可调用的 TokenHub / Monitor 接口
./macos/build.sh                  # 仅编译菜单栏 App 到 macos/build/TokenPlan.app
./macos/install.sh                # 编译并安装到 /Applications
./macos/preview.sh                # 开发用：把菜单栏面板渲染成 PNG 预览
```

## 目录结构

```
server.js                 本机 HTTP 服务：静态页面 + /api/overview + 登录流程 + 凭证回退
lib/tencent.js            数据聚合与指标计算；支持 AK/SK 与控制台登录态两种会话
lib/tencent-aksk.js       腾讯云 API 3.0 TC3-HMAC-SHA256 签名客户端
lib/ws.js                 极简 CDP WebSocket 客户端（零依赖，用于登录时读取 Cookie）
scripts/login.js          登录辅助：打开 Chrome → 等待登录 → 保存会话
scripts/aksk-setup.js     AK/SK 验证、保存、状态查看
scripts/aksk-probe.js     AK/SK 接口连通性探针
public/                   Web 看板（原生 JS + SVG 图表，无构建步骤）
macos/Sources/            原生 SwiftUI 菜单栏 App 源码（AppKit + SwiftUI）
macos/install.sh          编译、安装并启动菜单栏 App
data/                     运行时数据（auth.json、日志、Chrome 配置），不提交 Git
```

## 排查

- **端口被占用**：`PORT=5179 node server.js` 启动 Web 看板；菜单栏 App 固定连接 `5178`。
- **菜单栏显示「Token 看板」不显示数字**：等待首次拉取（约 2–4 秒），或检查 `data/server.log`；也可右键「立即刷新」。
- **登录窗口没弹出来**：确认已安装 Google Chrome；其他 Chromium 内核浏览器可用 `CHROME_PATH=/path/to/browser npm run login` 指定。
- **数据看起来比控制台少或多**：监控与套餐 Token 字段都有几分钟到十分钟的延迟，今日数据以调用明细为准；可点击刷新按钮强制拉取最新数据。
- **AK/SK 报 `AuthFailure` / `UnauthorizedOperation`**：检查密钥是否正确、是否授予 TokenHub 与云监控只读权限；`TP_AUTH_MODE=auto` 且存在 `data/auth.json` 时会自动回退到登录态。
- **菜单栏 App 启动的服务用不到 `~/.zshrc` 里的 AK/SK**：登录应用不会继承 shell 环境变量，请执行一次 `npm run aksk:save` 写入 `data/credentials.json`。
- **公司代理 / 网络问题**：本机服务需要能访问 `console.cloud.tencent.com`、`tokenhub.tencentcloudapi.com`、`monitor.tencentcloudapi.com`、`sts.tencentcloudapi.com`。
