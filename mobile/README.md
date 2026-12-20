# AI 管家 · 手机端 Web/PWA

独立于桌面应用的手机遥控前端，支持局域网（LAN）和跨网中继两种传输。构建产物为
`mobile/dist`，供 PC 的 LAN 服务器托管，也可自行部署到 HTTPS 静态托管；后续
Capacitor 原生壳直接打包 `mobile/dist`。

## 构建与测试

```bash
npm --prefix mobile ci
npm --prefix mobile run typecheck
npm --prefix mobile test
npm --prefix mobile run build
```

开发预览：

```bash
npm --prefix mobile run dev
```

PC 打包前必须先构建手机端：

```bash
npm --prefix mobile ci
npm --prefix mobile run build
npm run pack
```

根项目 `electron-builder.json` 已包含 `mobile/dist/**/*`。若跳过手机端构建，PC 的
`GET /` 会回退到旧的内联手机页，LAN 遥控仍可用，但没有新的 PWA 与中继界面。

## LAN 模式

1. 在 PC 设置 → 系统与生态 → 手机遥控开启局域网遥控。
2. 用手机扫描 PC 二维码，打开 `http://<PC-IP>:<port>/?token=<6位Token>`。
3. 页面会读取 Token 并立即从地址栏移除 query，自动填入 LAN 地址与 Token，尝试一次自动连接。
4. 自动连接失败后显示离线提示，需要手动点击“测试并连接”。

LAN 协议沿用 Batch B：`/ws?token=`、`chat` / `media` / `motion`，回复仍由 PC
`broadcastLan` 广播给所有 LAN 客户端。LAN 本地命令回执在该协议中没有独立类型，显示为
assistant 文本。

LAN Token 每次 PC 启动重新生成；PC 重启后需要重新扫码。PC 的 LAN 页由 HTTP 提供：
纯 HTTP 页面不能注册 Service Worker、不能安装为 PWA；它仍然是可用的 Web 遥控页。

## 中继模式

手机端中继配置包含：

- 中继服务器地址：`ws://` 或 `wss://`，不带路径和 query。
- 手机设备 Token：由 `server/` CLI 生成，仅保存在当前浏览器 `localStorage`。
- PC 设备 ID：**必填**。在 PC 设置 → 外部服务 → 服务器中继查看并复制；多台 PC 时手动指定目标。

缺少 PC 设备 ID 时仍允许设备注册连接，但发送按钮禁用并显示提示；I-3 不采用 broadcast
兜底，也不做自动发现，自动发现留待 v1.1。

中继消息复用 I-2 协议：入站 `chat.message` / `media.command` / `motion.command`，出站
`chat.reply` / `chat.receipt` / `media.status`，`replyTo` 关联入站 `eventId`。服务器
`message.route` 控制成功只表示已接收/排队，不会作为 AI 回复进入聊天流。

## 连接策略

- 候选顺序：已配置的 LAN 优先，失败后回退中继；全部失败显示离线，自动连接只尝试一次。
- 已连接后的断线：1/2/4/8/16/30 秒退避，30 秒重复 5 次，最多 10 次；耗尽后离线，需手动重连。
- 中继 4003（Token 撤销）直接进入错误态，不自动重试。
- 同一时刻只有一条活跃 Transport；切换前等待旧连接关闭，并用 generation 丢弃迟到事件。
- 未连接时发送返回失败，不追加用户消息、不显示假回复；不保存离线 outbox，不重放旧消息。
- 切换通道保留消息列表，但 `replyTo` 只在同通道内匹配用户消息。

## 跨网静态部署

可以把 `mobile/dist` 部署到任意 HTTPS 静态托管，不需要与中继同源：

1. 把 `mobile/dist` 下所有文件发布到静态站点。
2. 在中继服务器上使用 `wss://`（由 Nginx/Caddy 等 TLS 反向代理提供，见 `server/README.md`）。
3. 手机打开静态页，填写中继地址、手机设备 Token 与 PC 设备 ID。

注意：

- HTTPS 静态页连接 LAN 的 `ws://` 会被浏览器当作 mixed content 阻止；LAN 遥控请使用 PC
  托管的 HTTP 页面，HTTPS 静态页请使用 `wss://` 中继。
- `server/` 在 I-3 不提供静态挂载，只提供 `/ws` 与 `/health`；`mobile/dist` 由用户自行部署。
- 静态 HTTPS 页面才具备 Service Worker / PWA 安装能力。

## 存储与安全

- `TokenStore` 是抽象层；Web 实现写入 `localStorage` 的固定键
  `ai-butler.mobile.token.lan` / `ai-butler.mobile.token.relay`。
- localStorage 不是强安全存储；页面会明确提示。Capacitor 原生壳后续替换为
  SecureStorage / Keystore，协议与界面不需要改 TokenStore 之外的逻辑。
- 手机端不存储 AI API Key，不读取 PC 主进程 Key，也不调用 AI API；AI 请求始终由 PC 发起。
- 非敏感设置（LAN/中继地址、PC 设备 ID）单独保存，不包含 Token。
- 聊天与回执全部用 React 文本节点渲染，不使用 `dangerouslySetInnerHTML`；`index.html`
  带 CSP（`default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'`）。
- Service Worker（`public/sw.js`）只缓存静态 shell / 资源；不缓存 WebSocket、Token、聊天或 API
  数据，也不缓存带 query 的请求。它只在生产、安全上下文且浏览器支持时注册。
