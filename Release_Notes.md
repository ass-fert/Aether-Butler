# v1.1.0 — Aether Butler: Relay & Sync Release

> v1.1.0 是 Aether Butler 的**首个公开发布版本**。此前的 `v1.0.0` 是早期开发 tag，
> 未对外发布 GitHub Release。

---

## 🚀 Highlights

| 能力 | 状态 | 一句话 |
|---|---|---|
| 中继服务器（`server/`） | ✅ | 独立 Node.js WebSocket 中继，Token CLI、Docker/Nginx/Caddy 部署说明 |
| 电脑端中继连接 | ✅ | 设置页配置服务器、设备 Token 与自动连接；回复按来源设备单播 |
| 手机 Web / PWA | ✅ | 独立 Vite + React 手机端，支持 LAN 与跨网中继 |
| Android 壳（APK） | ✅ | Capacitor 原生壳：LAN 扫码、Keystore Token、原生 WebSocket、本地通知 |
| 任务 / 记账 / 提醒数据同步 | ✅ | 手机数据页查看 PC 数据；幂等写命令、断线 outbox、变更刷新 |

---

## 🧩 v1.1.0 新特性

### 中继服务器（`server/`）

- 独立部署的 Node.js WebSocket 中继，服务器只负责路由，不保存聊天、账本、提醒、记忆等业务内容。
- 提供设备 Token 生成/撤销 CLI、Token 哈希存储、离线队列、限速与撤销后 4003/401 行为。
- 包含 Docker Compose、Nginx/Caddy WSS 反向代理配置，以及代理访问日志不记录 token query 的要求；
  详见 [server/README.md](server/README.md)。

### 电脑端中继连接

- **设置 → 系统与生态 → 外部服务 → 服务器中继**：填写服务器地址、PC 设备 Token、设备名和
  自动连接开关；测试并连接、立即连接、断开连接。
- 中继请求的最终 AI 回复和本地命令回执按请求设备单播；本地 PC 输入仍走原 LAN 广播。
- 健康中心显示中继状态；Token 失效/撤销、连接失败和重连中都有可读提示。

### 手机 Web / PWA

- 独立手机端支持 LAN 和跨网中继；LAN 页可由 PC 托管，也可将 `mobile/dist` 部署到 HTTPS
  静态托管。
- HTTP LAN 页不能注册 Service Worker 或安装 PWA；HTTPS 静态页可安装 PWA，跨网请使用
  `wss://` 中继。
- 手机端不保存 AI API Key，不调用 AI API；AI 请求始终由 PC 发起。

### Android 壳 / APK

- 从 GitHub Releases 下载 `AI 管家-1.1.0-android-debug.apk`（debug 构建）。
- Capacitor 原生壳支持 LAN 扫码、Android Keystore Token、原生 WebSocket、本地通知，以及
  系统短信/时钟/日历的安全模式入口。
- 二维码只用于 LAN 配对；中继必须手输服务器地址、手机设备 Token 和 PC 设备 ID。
- 权限保持最小化：仅声明 `INTERNET` / `CAMERA` / `POST_NOTIFICATIONS`，不申请短信、日历
  或精确闹钟权限。

### 任务 / 记账 / 提醒同步

- 手机端新增“遥控 / 数据”页签；任务、提醒、最近记账和 PC 本地当前月分类汇总通过中继拉取。
- 写命令使用 `sync.write` 与 `eventId` 幂等；手机内存 outbox 在断线时排队，重连后按顺序补发。
- PC 本地写入成功后广播 `sync.changed`；手机按 domain 做 500ms 防抖刷新，数据页不活跃时
  只标 dirty，切回再拉。
- 数据同步**只走中继**；LAN 数据页只显示“需切换中继”。

---

## 🔄 升级说明

- 从 v1.0.0 升级不会迁移或丢失已有数据：
  - SQLite **DB schema 保持 1**，不新增迁移；
  - Zustand 持久化 **PERSIST_VERSION 保持 4**；
  - 旧 API Key 继续按既有迁移逻辑导入主进程安全存储。
- Windows 安装包升级安装不删除 `%APPDATA%\AI 管家` 下的角色、记忆、插件、账本、提醒与设置。
- `server/` 是独立部署的包；升级 PC/手机端不要求重置服务器 Token。修改 Token 库后按
  server README 重启中继或使用 live admin revoke。
- v1.1.0 **不新增**中继扫码、自动发现、持久 offline outbox、cursor/change log、中继 AI 远程
  调用手机原生能力等功能。

---

## 📦 安装

### Windows

1. 下载 `AI 管家-1.1.0-x64.exe`。
2. 按向导安装；安装程序支持自定义目录、桌面/开始菜单快捷方式，并保留 `%APPDATA%\AI 管家`。
3. 首次启动直接进入主界面（没有独立的首启向导），按 [README.md](README.md) 的“首次启动与配置”
   填写 API Base URL、API Key、模型名；可选导入 Live2D 模型、放置 Sherpa-ONNX 语音模型。
4. 可选：在外部服务中配置 MQTT/SMTP 和**服务器中继**。

### Android

1. 下载 Release 资产 `AI 管家-1.1.0-android-debug.apk`。
2. 安装后打开“AI 管家”；LAN 可在同一 Wi-Fi 下扫描 PC 的 LAN 配对二维码。
3. 跨网中继需手输中继服务器地址、手机设备 Token 和 PC 设备 ID；Token 使用 Android Keystore
   加密保存。

### 中继服务器

- 按 [server/README.md](server/README.md) 独立安装、生成 Token 并启动。
- 公网部署使用 Nginx/Caddy 提供 `wss://`，并按文档过滤访问日志中的 token query。
- PC 端在“设置 → 系统与生态 → 外部服务 → 服务器中继”填写服务器地址与 PC 设备 Token。

---

## ✅ 验证

发布前执行并通过：

```text
npm ci && npm run typecheck && npm test && npm run build && npm run rebuild && npm run dist
npm --prefix server ci && npm --prefix server run typecheck && npm --prefix server test
npm --prefix mobile ci && npm --prefix mobile run typecheck && npm --prefix mobile test && npm --prefix mobile run build
cd mobile && npx cap sync android && cd android && ./gradlew assembleDebug
```

- CI 四个 job：根项目 typecheck/build、relay server tests、mobile tests、Android debug APK。
- Windows 安装包、`latest.yml` 与 Android APK 的版本/文件名核对。
- `latest.yml`：`version: 1.1.0`，`path` 与 `files[0].url` 均为
  `AI 管家-1.1.0-x64.exe`。
- Android：`versionName 1.1.0`、`versionCode 2`；APK 内核对 `com.aibutler.mobile` 版本。
- 全新用户目录安装、首次配置、聊天（本地命令 + 模拟 OpenAI 流式端点）、记账、提醒、图表、
  中继连接和健康中心状态已验收；验收环境不是干净 Windows OS，真实 AI 模型未验证。
- 手机模拟器/中继端到端：数据同步、离线补发与重连；二维码仅用于 LAN，配对解析由测试覆盖。

---

## ⚠️ 已知限制

- **Windows**：安装包未签名，SmartScreen 可能提示未知发布者；Linux/macOS 暂无安装包。
- **离线语音**：离线 TTS 尚未接入，仍依赖系统 `speechSynthesis` 音色；Sherpa-ONNX 模型需手动
  放置，原生库只接受纯 ASCII 路径。
- **中继**：`server/` 需自行部署和维护 Token；手机端中继需手输配置，不支持中继扫码；多台 PC
  需手动填写 deviceId，没有自动发现或跨 PC 聚合。
- **手机 LAN**：需要手机与 PC 同一 Wi-Fi 并打开 PC 的 HTTP LAN 页；HTTPS 静态页连接 LAN 的
  `ws://` 会被 mixed content 阻止。手机端不保存 AI API Key。
- **Android**：平台为 debug APK；不提供 FCM/前台服务，进程被杀后不会收到新消息通知；定时
  通知使用非精确 `AlarmManager` 且重启不恢复；未申请 `SET_ALARM`，权限受限时闹钟回退为打开
  系统时钟；不做 PC AI 远程调用手机原生能力。
- **数据同步**：仅走中继；手机内存 outbox 最多 100 条，应用重启丢失；PC 幂等缓存为
  24 小时/500 条，PC 重启或淘汰后任务/记账重复 eventId 可能再次写入，提醒靠确定性 ID 防重
  和防复活；快照 payload 阈值 63 KiB（为 64 KiB 中继帧留信封余量），超限返回 `too_large`；
  无 cursor、持久 change log、tombstone 广播或完整会话历史；月度汇总按 PC 本地时区；
  提醒调度器内部 `notified` 不经 IPC，手机需刷新或重连后看到状态。
- **其他**：LAN 回复仍对全部 LAN 客户端广播；手机照片/文件上传、iOS 版本、持久离线队列和
  完整会话同步不在 v1.1.

---

## 🙏 Credits

Live2D Cubism SDK · PixiJS · three.js / three-vrm · Sherpa-ONNX · MediaPipe ·
`@xenova/transformers` · voy-search · Electron · React · Vite · Zustand ·
Express · ws · qrcode · Capacitor

> 「主人，我已经准备好了。」
