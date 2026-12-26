# Token Plan 看板

本地运行的腾讯云 Token Plan 用量看板：一眼看清**用了多少 Token、消耗了多少积分、还剩几天**。包含：

- **Web 看板**：完整趋势、今日实时用量、模型占比、调用明细，支持浅色 / 深色主题。
- **macOS 菜单栏 App**：菜单栏只显示剩余天数和一个百分比，例如 `剩余 7天 · 余 77.8%` 或 `剩余 7天 · 已用 22.2%`，可在面板里一键切换；点击弹出原生面板，自动拉起本机服务。

数据全部来自你已登录的腾讯云控制台（`console.cloud.tencent.com/tokenhub/tokenplan`），不经过任何第三方服务器。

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
- **右键点击**或面板 `…` 菜单也可切换「菜单栏显示已使用量」、立即刷新、打开完整看板、开关「登录时自动启动」、退出。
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

## 登录与凭证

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
./macos/build.sh                  # 仅编译菜单栏 App 到 macos/build/TokenPlan.app
./macos/install.sh                # 编译并安装到 /Applications
./macos/preview.sh                # 开发用：把菜单栏面板渲染成 PNG 预览
```

## 目录结构

```
server.js                 本机 HTTP 服务：静态页面 + /api/overview + 登录流程
lib/tencent.js            腾讯云控制台接口、监控指标、明细聚合与指标计算
lib/ws.js                 极简 CDP WebSocket 客户端（零依赖，用于登录时读取 Cookie）
scripts/login.js          登录辅助：打开 Chrome → 等待登录 → 保存会话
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
- **公司代理 / 网络问题**：本机服务需要能访问 `console.cloud.tencent.com`。
