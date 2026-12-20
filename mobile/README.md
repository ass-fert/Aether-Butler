# AI 管家 · 手机端 Web/PWA 与 Android 壳

独立于桌面应用的手机端，支持局域网（LAN）和跨网中继两种传输：

- `mobile/dist`：可被 PC 的 LAN 服务器托管，也可自行部署到 HTTPS 静态托管。
- `mobile/android`：Batch J 的 Capacitor Android 原生壳，直接打包 `mobile/dist`，不重写聊天 / 连接 / 控制业务 UI。

手机端不保存 AI API Key，不读取 PC 主进程 Key，不运行 AI / Live2D。

## 构建与测试

手机端（Web/PWA 与 Android 壳）需要 Node.js >= 24.0.0（Capacitor 9 CLI 的引擎要求）。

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

### Android Debug APK

需要 JDK 21、Android SDK `platforms;android-37.0` 与 `build-tools;36.0.0`：

```bash
npm --prefix mobile ci
npm --prefix mobile run build
npm --prefix mobile run android:sync
cd mobile/android
./gradlew assembleDebug
```

Windows 将最后一步换成 `gradlew.bat assembleDebug`。APK 输出在
`mobile/android/app/build/outputs/apk/debug/app-debug.apk`。

CI 的 `android-build` job 会执行上述 build、`cap sync android`、`assembleDebug`，并上传
`ai-butler-mobile-debug-apk` artifact。`mobile-tests` / `server-tests` / `android-build` 是
Batch J 的验证 job。

PC 打包前必须先构建手机端：

```bash
npm --prefix mobile ci
npm --prefix mobile run build
npm run pack
```

根项目 `electron-builder.json` 已包含 `mobile/dist/**/*`。若跳过手机端构建，PC 的
`GET /` 会回退到旧的内联手机页，LAN 遥控仍可用，但没有新的 PWA 与中继界面。

## Android 壳与原生能力

- appId：`com.aibutler.mobile`；appName：`AI 管家`；Capacitor 9.2.0。
- 原生能力通过 `src/native` 的 `MobileNativeBridge` 暴露；Web/PWA 返回
  `nativeShell: false`，所有原生操作返回 `unsupported`。原生面板只在 Android 壳中显示。
- 可折叠的“Android 原生能力”面板展示每个能力的
  `supported` / `mode` / `permission`，并支持权限请求、去系统设置、通知测试、
  短信 / 闹钟 / 日历入口。
- **安全模式**：短信、日历使用系统界面并预填内容；闹钟优先尝试预填系统闹钟。
  返回 `outcome: "opened_system_ui"`。UI 文案会明确提示“已打开系统短信/时钟/日历，请在系统界面确认”。
  注意：Android 的 `AlarmClock.ACTION_SET_ALARM` 需要 `com.android.alarm.permission.SET_ALARM`；
  Batch J 不申请该额外权限，因此权限受限时闹钟会回退为打开系统时钟的闹钟列表，由用户手动设置。
- 原生能力只做手机本地能力，**Batch J 不做 PC AI 远程调用**；PC 远程调用留待 v1.1，
  且必须带 PC 侧确认机制。

### 权限与隐私

- `AndroidManifest.xml` 只声明 `INTERNET`、`CAMERA`、`POST_NOTIFICATIONS`。
- 短信 / 时钟 / 日历通过 `<queries>` 声明系统 Intent 可见性，不申请
  `SEND_SMS`、`READ_SMS`、`RECEIVE_SMS`、`READ_CALENDAR`、`WRITE_CALENDAR`、
  `SCHEDULE_EXACT_ALARM` 或 `USE_EXACT_ALARM`。
- 因不申请 `SET_ALARM`，Android 系统时钟可能拒绝预填闹钟；此时只打开系统时钟界面，
  不会假装已创建闹钟。若后续需要完全预填，需要另行确认是否增加该权限。
- 不读取短信、联系人或日历；短信和日历只打开系统界面。
- `TokenStore` 在原生壳使用 Android Keystore AES-GCM 加密，只保存 `lan` / `relay`
  两个固定 Token 类型；明文不写入 SharedPreferences、不打印日志、不提供 API Key 存储入口。
  同步 `TokenStore` 接口保留：启动时异步预加载，运行期使用内存缓存，写回异步队列。
- Capacitor 的 `loggingBehavior` 设为 `none`，避免调试构建把插件方法参数（可能含 Token）
  写入 logcat / 控制台；原生插件自身也不打印 Token、URL 或短信/日历内容。
- Web/PWA 仍使用 `localStorage` 的非强安全实现，行为不回归。

### 原生通知限制

- 原生通知使用 Android 本地 `NotificationManager`，不引入 FCM、服务端推送或前台保活服务。
- 应用进程被系统杀掉后，不会再有新的 PC 消息通知；新消息需要重新打开应用并重新连接。
- 定时本地通知使用非精确 `AlarmManager`（未申请 `SCHEDULE_EXACT_ALARM`），可能被系统延迟；
  未申请 `RECEIVE_BOOT_COMPLETED`，设备重启后不会恢复。
- 通知权限被拒绝时显示可读提示并引导去系统设置；消息仍显示在应用内，不会崩溃。
- 应用在前台时不弹本地通知；后台时对新的 assistant / receipt 尝试本地通知。WebView
  被系统暂停或杀进程后无法保证收到。

### 扫码配对

- Android 面板/连接区提供“扫码连接 PC”，使用原生二维码扫描器。
- `scanQr` 只返回原始文本；Web 层校验 LAN 地址与 6 位数字 Token 后才保存，非 LAN 配对
  URL 返回错误且不保存。扫码结果和错误不写完整 URL / Token 日志。
- 原 Web/PWA 的 `?token=` 流程保持不变。

### LAN ws 与中继

- Android 壳使用自研 `ButlerWebSocket` Capacitor 插件（OkHttp）承载 WebSocket，复用 I-3
  `transport/webSocket.ts` 的 factory seam；没有启用 WebView 的 `allowMixedContent`。
- LAN 仍使用 `/ws?token=` 与 6 位 Token 握手，协议不变；中继仍可使用 `wss://`。
- 为连接局域网 `ws://`，Android `network_security_config.xml` 允许 cleartext；**仅应在可信
  局域网内使用 LAN 模式**。中继请使用 `wss://`。
- Service Worker 在 Capacitor 壳中跳过；Web/PWA 的 Service Worker 行为不变。

## LAN 模式

浏览器方式：

1. 在 PC 设置 → 系统与生态 → 手机遥控开启局域网遥控。
2. 用手机扫描 PC 二维码，打开 `http://<PC-IP>:<port>/?token=<6位Token>`。
3. 页面会读取 Token 并立即从地址栏移除 query，自动填入 LAN 地址与 Token，尝试一次自动连接。
4. 自动连接失败后显示离线提示，需要手动点击“测试并连接”。

Android 壳方式：

1. 打开原生壳，点击“扫码连接 PC”，扫描 PC 的 LAN 配对二维码。
2. 扫码结果通过上述 6 位 Token 校验后保存到安全存储，并触发连接。
3. 也可手动填写 LAN 地址与 Token。

LAN 协议沿用 Batch B：`/ws?token=`、`chat` / `media` / `motion`，回复仍由 PC
`broadcastLan` 广播给所有 LAN 客户端。LAN 本地命令回执在该协议中没有独立类型，显示为
assistant 文本。

LAN Token 每次 PC 启动重新生成；PC 重启后需要重新扫码。PC 的 LAN 页由 HTTP 提供：
纯 HTTP 页面不能注册 Service Worker、不能安装为 PWA；它仍然是可用的 Web 遥控页。

## 中继模式

手机端中继配置包含：

- 中继服务器地址：`ws://` 或 `wss://`，不带路径和 query。
- 手机设备 Token：由 `server/` CLI 生成；Web 存在 `localStorage`，Android 壳存在
  Android Keystore。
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
  托管的 HTTP 页面，HTTPS 静态页请使用 `wss://` 中继。Android 原生壳通过原生
  WebSocket 插件避免 WebView mixed content，但仍仅在可信局域网使用 LAN `ws://`。
- `server/` 不提供静态挂载，只提供 `/ws` 与 `/health`；`mobile/dist` 由用户自行部署。
- 静态 HTTPS 页面才具备 Service Worker / PWA 安装能力。

## 存储与安全

- `TokenStore` 是抽象层；Web 实现写入 `localStorage` 的固定键
  `ai-butler.mobile.token.lan` / `ai-butler.mobile.token.relay`。
- localStorage 不是强安全存储；页面会明确提示。Android 壳使用 Android Keystore 加密保存
  Token，不修改固定 Token 类型。
- 手机端不存储 AI API Key，不读取 PC 主进程 Key，也不调用 AI API；AI 请求始终由 PC 发起。
- 非敏感设置（LAN/中继地址、PC 设备 ID）单独保存，不包含 Token。
- 聊天与回执全部用 React 文本节点渲染，不使用 `dangerouslySetInnerHTML`；`index.html`
  带 CSP（`default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'`）。
- Service Worker（`public/sw.js`）只缓存静态 shell / 资源；不缓存 WebSocket、Token、聊天或 API
  数据，也不缓存带 query 的请求。它只在生产、安全上下文且浏览器支持时注册；Capacitor 壳中跳过。
