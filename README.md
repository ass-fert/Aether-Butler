<div align="center">

# 🎐 AI 管家 · Aether Butler

**A desktop companion that lives on your screen, hears you offline, and remembers your day.**

一个常驻桌面的本地优先 AI 管家：会看着你、听得懂你说话、连天气和账单都替你操心。

[![v1.1.0](https://img.shields.io/badge/release-v1.1.0-7c3aed?style=for-the-badge&logo=rocket&logoColor=white)](https://github.com/ass-fert/Aether-Butler/releases/tag/v1.1.0)
[![Release Notes](https://img.shields.io/badge/RELEASE_NOTES-v1.1.0-0ea5e9?style=for-the-badge&logo=github&logoColor=white)](Release_Notes.md)
[![CI](https://github.com/ass-fert/Aether-Butler/actions/workflows/ci.yml/badge.svg)](https://github.com/ass-fert/Aether-Butler/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white)]()
[![Electron](https://img.shields.io/badge/Electron-45.7-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9%20strict-3178C6?logo=typescript&logoColor=white)]()
[![Vite](https://img.shields.io/badge/Vite-6.4-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Zustand](https://img.shields.io/badge/Zustand-5.1-2C2C2C)]()
[![Node](https://img.shields.io/badge/Node-%E2%89%A522.12-339933?logo=nodedotjs&logoColor=white)]()
[![STT](https://img.shields.io/badge/STT-Sherpa--ONNX%20offline-1f6feb)]()
[![PRs](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

<!-- Hero shots: drop the two files into docs/screenshots/ (names must match).
     Drop this block if you ever remove the images. -->

<table align="center">
  <tr>
    <th align="center">Main window</th>
    <th align="center">Voice settings</th>
  </tr>
  <tr>
    <td align="center" valign="middle">
      <a href="docs/screenshots/main-ui.png">
        <img src="docs/screenshots/main-ui.png" alt="AI 管家 main window: Live2D model on the left, chat panel on the right" width="640" />
      </a>
    </td>
    <td align="center" valign="middle">
      <a href="docs/screenshots/voice-settings.png">
        <img src="docs/screenshots/voice-settings.png" alt="Voice recognition settings: offline / online STT engine switch and model status" width="240" />
      </a>
    </td>
  </tr>
</table>

</div>

---

> A frameless, always-on Live2D butler for Windows: streaming LLM chat, on-device speech
> recognition, a body that reacts to weather and daylight, and hands that can flip a real
> switch over MQTT. No browser tab, no cloud STT, no telemetry.

## 🧭 v1.1 功能矩阵

| 形态 / 能力 | 状态 | 说明 |
|---|---|---|
| Windows 桌面端 | ✅ | Live2D、语音、记账、提醒、图表、插件、天气、媒体与系统感知 |
| 中继服务器 `server/` | ✅ | 独立 Node.js 服务；Token CLI、Docker Compose、Nginx/Caddy WSS 反代 |
| 电脑端中继连接 | ✅ | 设置 → 系统与生态 → 外部服务 → 服务器中继；健康中心可查看连接状态 |
| 手机 Web / PWA | ✅ | HTTPS 静态页或 PC 的 LAN 页；LAN 扫码或中继手输配置 |
| Android 壳 / APK | ✅ | Capacitor 原生壳；扫码、Keystore Token、原生 WebSocket；APK 从 Releases 下载 |
| 任务 / 记账 / 提醒同步 | ✅ | 仅走中继；快照拉取 + 变更刷新；手机内存 outbox；PC 内存幂等 |

## ✨ Features · 核心特性

- 🎭 **Live2D presence, not a chat box** — the AI drives motions, expressions, hit-area pokes, gaze following, and lip-sync from the actual TTS waveform. The model is a first-class citizen, not a background image.
- 🎙️ **Dual-engine voice (offline first)** — Sherpa-ONNX STT runs **on your machine** in an isolated utility process; local VAD handles end-of-utterance, so you can cut the butler off mid-sentence by just starting to talk (barge-in). Chrome's Web Speech is available as a switchable online engine, with a hard mic-ownership lock so the two engines can never fight over the microphone.
- 🌦️ **Environment awareness** — weather is fetched in the main process, mapped to four particle systems (sakura / stardust / rain / snow) and injected into the system prompt. Manual overrides are never silently overwritten: you get a toast asking first.
- 🔌 **Hands: MQTT & SMTP** — the AI can publish MQTT commands to real hardware and send HTML email briefings. Credentials live in the main process only, encrypted with Windows DPAPI via `safeStorage`.
- 📊 **Bookkeeping with charts** — "log 20 yuan for lunch" writes into a local SQLite (WAL) ledger and re-renders a Recharts breakdown; a full local action router turns AI JSON into side effects.
- 💰 **Finance control center** — monthly total/category budgets, live KPI progress, a red budget line on the trend chart, and savings goals with +50/+100 deposits. The AI receives the current budget and goal context before every reply, so it can gently push back on large impulse purchases.
- 🧠 **Local RAG memory** — conversations and notes are embedded on-device with `@xenova/transformers` in a Worker + `voy-search`; the top matching memories are injected into the prompt, so she remembers your projects without sending your history to a vector cloud.
- 🎭 **Multi-character profiles** — each character owns its Live2D model, avatar, system prompt, and TTS voice. Switch from the title bar and the stage, prompt, and voice follow in one click.
- 🧩 **Trusted local plugins** — drop a `.js` / `.cjs` into `userData/plugins` to hook `onUserInput`, `onAIResponse`, and `onActionTriggered`. Plugins run in a restricted `vm` context with `fetch`, logging, and an `emit()` event bus — no `require`, no `process`. Enable/disable state is stored per filename in `userData/plugins-state.json`; plugin timers are cleaned on disable, reload, and quit.
- 📱 **LAN phone companion** — turn on the local server and scan the QR code. Your phone becomes a chat input, media remote, and motion panel; the same 6-digit token guards the WebSocket upgrade with a hard 403.
- 📡 **Relay phone companion** — a self-hosted relay in `server/` lets the phone reach the PC across networks. The PC device token stays in the main process, and replies are unicast back to the requesting phone.
- 🎛️ **System-aware body** — Windows SMTC media controls, BPM / microphone-driven rhythm, MediaPipe hand gestures, camera gaze, and a proactive heartbeat that lets her start the conversation when you've been quiet.
- 🚀 **Entry points with a governor** — a read-only today panel, a global `Alt+Space` quick-input bar, tray/close-to-tray/start-at-login controls, and a single ProactivityGovernor for quiet hours, silent/focus/fullscreen suppression, consecutive-ignore downgrade, and daily caps.

<details>
<summary>🇨🇳 中文说明</summary>

- 🎭 **真·桌宠，不是聊天框**：AI 能驱动动作、表情、点触互动、视线跟随，口型由 TTS 真实波形驱动，模型是一等公民而不是壁纸。
- 🎙️ **双引擎语音，默认离线**：Sherpa-ONNX 在本机 utility 进程里推理；本地 VAD 判断断句，开口就能打断播报；Web Speech 作为可切换的在线引擎保留，两个引擎之间靠麦克风所有权锁隔离，互不抢占。
- 🌦️ **环境感知**：主进程抓天气 → 映射四类粒子 + 注入 Prompt；手动锁定粒子时只弹建议，不静默覆盖。
- 🔌 **能动手**：AI 可下发 MQTT 指令控制真实设备、发送 HTML 邮件；凭据只存在于主进程并用 DPAPI 加密。
- 📊 **记账可视化**：一句「记一笔 20 块饭钱」写进本地 SQLite（WAL），图表实时刷新；AI 输出的 JSON 由本地 action router 派发成副作用。
- 💰 **财务控制中心**：总预算 / 分类预算、KPI 进度条、趋势图预算红线、攒钱目标与 +50/+100 快捷存入；每轮对话前把预算与目标注入 Prompt，大额消费会被温柔劝阻。
- 🧠 **本地 RAG 记忆**：对话与笔记用 `@xenova/transformers` 在 Worker 里本地向量化，`voy-search` 检索 top-3 注入 Prompt；不上传聊天记录，也能记住你的项目。
- 🎭 **多角色**：每个角色独立拥有 Live2D 模型、头像、人设与 TTS 音色；标题栏一键切换，舞台、Prompt、音色同步更新。
- 🧩 **本地插件**：把 `.js` / `.cjs` 放进 `userData/plugins`，即可挂 `onUserInput` / `onAIResponse` / `onActionTriggered`；插件在受限 `vm` 上下文里运行，只有 `fetch`、日志与 `emit()`，没有 `require` / `process`。启用/禁用状态按文件名保存在 `userData/plugins-state.json`；禁用、重载和退出时会清理插件定时器。
- 📱 **手机遥控**：打开局域网服务器扫码即可把手机变成聊天输入、媒体遥控和动作面板；6 位 Token 校验 WebSocket 握手，错误直接 403。
- 📡 **跨网中继**：通过自托管 `server/` 让手机在局域网外也能连接 PC；设备 Token 只存在主进程，回复按请求来源单播回手机。
- 🔄 **跨端数据同步（I-4）**：手机中继数据页可查看 PC 的任务 / 提醒 / 最近记账，手机创建记账、待办、提醒走 `sync.*` 幂等写命令；离线时在内存 outbox 排队，重连按序补发。
- 📲 **Android 原生壳**：Capacitor 包装 `mobile/dist`，接入本地通知、扫码、系统短信/时钟/日历、Android Keystore Token 与原生 WebSocket；不运行 AI / Live2D。
- 🎛️ **系统感知身体**：Windows SMTC 媒体控制、麦克风 BPM 律动、MediaPipe 手势、摄像头视线跟随，以及在你安静太久时主动开口的心跳问候。
- 🚀 **高频入口与主动治理**：只读今日面板、全局 `Alt+Space` 快捷输入、托盘/关闭到托盘/开机自启，以及统一的 ProactivityGovernor（勿扰、静默、专注、全屏、连续忽略降频、每日上限）。

</details>

### Under the hood · 工程亮点

| | |
|---|---|
| 🔒 **Security posture** | `contextIsolation: true`, `nodeIntegration: false`, no `<webview>`, navigation & `window.open` denied, every IPC channel validated at **both** preload and main, external links go through a domain allow-list. |
| 🧩 **Frozen JSON protocol** | The model must answer `{text, motion, expression, action}`; the client sanitizes Markdown, balances brackets, repairs trailing commas, and degrades to plain text instead of crashing. |
| 💾 **Untrusted persistence** | Zustand `persist` re-validates every field on rehydrate, with a versioned migration — a hand-edited `localStorage` can never white-screen the app. |
| 🌙 **Idle-aware** | `powerMonitor` puts the renderer, audio, TTS and particles to sleep after 5 minutes of no input. |
| 🧵 **Hooks, not a god component** | v1.0.0 split the old 1,400-line `App.tsx` into `useChatPipeline`, `useSystemIntegration`, and `useMediaPlayback`; UI layout and business logic no longer share a closure. |
| 📱 **LAN is opt-in** | The Express + `ws` server binds only when you flip the switch, falls back from 8080 to 8089 on conflict, validates the 6-digit token before the WebSocket handshake, and closes HTTP/WS on quit. |
| 🧩 **Plugin boundary** | Plugins get a `vm` context with `codeGeneration` disabled and no Node globals. The sandbox is not a hard security boundary — install only scripts you trust. |
| 🧯 **Lifecycle safety** | A single-instance lock is taken before `app.whenReady()`; a second launch only focuses the existing window. `before-quit` runs async cleanup in three phases (triggers → network → database) with a 4 s default total timeout (`BUTLER_QUIT_TIMEOUT_MS`, clamped to 3–5 s); failures or timeouts never block exit. Plugin timers and hook results are released on disable, reload, and quit. |
| 🧪 **Release gate** | `npm run typecheck` + `npm run build` run on every release; `npm run pack` verifies the asar layout and native modules before tagging. |

### Quit cleanup debugging · 退出清理调试

Exit cleanup logs use the `[lifecycle]` prefix and record per-module status, duration, error type name, and a safe resource snapshot (booleans/counts/port only). To verify the total-timeout fallback, explicitly set `BUTLER_DEBUG_HANG_DISPOSE=<module-name>` (for example `plugins`). The named task never settles, consumes the remaining total budget, and the remaining phases are logged as `skipped` before `app.exit(0)`. This switch is **off by default** in both development and packaged builds; it activates only when the environment variable is explicitly set, and should be used for local acceptance/debugging only.

### v1.0.0 architecture · 重构后的前端分层

```
src/
├── App.tsx                     # 纯 UI 壳：布局、懒加载、Toast 拼装
├── hooks/
│   ├── useChatPipeline.ts      # messages / isGenerating / 流式解析 / TTS / 插件 / RAG / 记忆
│   ├── useSystemIntegration.ts # sleep / wake / heartbeat / LAN / 摄像头 / 手势 / 焦点
│   └── useMediaPlayback.ts     # SMTC 媒体订阅 + 播放控制
├── core/                       # 无 UI 的领域模块（AI / 语音 / 记忆 / 动作 / TTS）
├── components/                 # 展示组件
└── store/                      # Zustand 持久化与迁移
```

`App.tsx` 从约 1,480 行降到约 470 行。对话、系统、媒体三条链路各自持有自己的
ref / effect / cleanup，App 只读 Hook 的返回值并把它们交给组件。

## 🆕 v1.1 新特性

- **中继服务器（`server/`）**：自托管 Node.js WebSocket 中继，独立部署、独立构建；提供
  Token 生成/撤销 CLI、Docker Compose 与 Nginx/Caddy WSS 反向代理说明。服务器只路由，
  不保存聊天、账本、提醒或记忆内容；详见 [server/README.md](server/README.md)。
- **电脑端中继连接**：设置 → 系统与生态 → 外部服务 → 服务器中继，填写服务器地址、PC 设备
  Token、设备名和自动连接；回复按请求设备单播，Token 只由主进程保存。健康中心可查看中继
  连接状态，`openSettings:services` 直达配置页。
- **手机 Web / PWA**：独立 Vite + React 手机端，支持 LAN 和跨网中继；HTTPS 静态页可安装
  PWA，PC 的 LAN 页为 HTTP，不能注册 Service Worker。
- **Android 壳 / APK**：Capacitor 包装 `mobile/dist`，支持 LAN 扫码、Android Keystore
  Token、原生 WebSocket 和本地通知；APK 作为 Release 资产下载。现有二维码只用于 LAN
  配对，中继需手输服务器地址 + 手机设备 Token + PC 设备 ID。
- **任务 / 记账 / 提醒跨端同步**：手机“遥控 / 数据”页签查看 PC 数据；写命令按 `eventId`
  幂等，手机 outbox 断线排队、重连按序补发；PC 侧广播 `sync.changed` 触发刷新。具体限制见
  下方“数据同步”和“v1.1 已知限制”。
- **发布基线**：v1.1.0 是首个公开发布版本；v1.0.0 为早期开发 tag，未对外发布 GitHub
  Release。

## 🚀 Quick Start · 快速开始

**Requirements:** Windows 10/11 · Node.js **≥ 22.12** · npm 10+
(Visual Studio 2022 Build Tools only if `better-sqlite3` has no prebuilt for your Node ABI.)

```bash
git clone https://github.com/ass-fert/Aether-Butler.git
cd Aether-Butler
npm install

# better-sqlite3 is a native module and must match Electron's ABI
npm run rebuild

# dev: Vite + Electron with HMR
npm run dev
```

```bash
# type-check both TS projects (renderer + main/preload)
npm run typecheck

# production renderer/main/preload bundles -> dist/ + dist-electron/
npm run build

# unpacked app (fast sanity check of the packaging config) -> release/win-unpacked/
npm run pack

# NSIS installer -> release/
npm run dist
```

| Script | What it does |
|---|---|
| `npm run dev` | Vite dev server + Electron, HMR for renderer, auto-restart for main |
| `npm run typecheck` | `tsc --noEmit` for `tsconfig.json` **and** `tsconfig.node.json` |
| `npm run build` | typecheck + production Vite build |
| `npm run rebuild` | Rebuild `better-sqlite3` against the current Electron ABI |
| `npm run pack` / `npm run dist` | electron-builder dir / NSIS installer |

`npm run dist` 结束后会自动运行 `scripts/fix-update-metadata.cjs`：electron-builder 对 GitHub
provider 会把非 ASCII 安装包名替换成安全别名，脚本把 `latest.yml` 的 `path` 和
`files[0].url` 对齐到实际的 `AI 管家-1.1.0-x64.exe`，避免自动更新下载 404。

<details>
<summary>🇨🇳 中文说明</summary>

1. 需要 Windows 10/11、Node ≥ 22.12、npm 10+；`better-sqlite3` 是原生模块，如果本机没有匹配 ABI 的预编译包，需要装 VS 2022 Build Tools。
2. `npm install` 之后**必须**跑一次 `npm run rebuild`，把 SQLite 原生模块编译到 Electron 的 ABI，否则启动即崩。
3. 日常开发 `npm run dev`；提 PR 前至少跑 `npm run typecheck && npm run build`。
4. 要验证打包配置（尤其是 asar 解包的原生库）跑 `npm run pack`，产物在 `release/win-unpacked/`。

</details>

### 首次启动与配置（v1.1.0 无独立向导）

安装 `AI 管家-1.1.0-x64.exe` 后首次启动会直接进入主界面；没有单独的“首启向导”，按以下步骤在设置页完成配置：

1. **AI 引擎**：设置 → AI 引擎，填写 API Base URL、API Key 和模型名。Key 只保存在主进程
   `safeStorage` 加密存储中；旧版本 localStorage Key 会按既有迁移逻辑导入。
2. **可选能力**：按需导入 Live2D 模型、放置 Sherpa-ONNX 语音模型并选择角色/音色。
3. **局域网手机**：设置 → 局域网遥控，开启服务器并让手机与 PC 处于同一 Wi-Fi、打开 PC
   提供的 HTTP LAN 页面；扫码会填入 LAN 地址与 6 位 Token。HTTP LAN 页不能安装 PWA。
4. **跨网中继**：先按 [server/README.md](server/README.md) 独立部署 `server/`，再在
   设置 → 系统与生态 → 外部服务 → 服务器中继填写服务器地址、PC 设备 Token、设备名并测试
   连接；健康中心可查看中继状态。
5. **手机端**：PWA 使用 HTTPS 静态部署（或 PC 的 HTTP LAN 页）；Android 下载 Releases 中的
   `AI 管家-1.1.0-android-debug.apk`。中继需要手输服务器地址、手机设备 Token 和 PC 设备
   ID；二维码只用于 LAN 配对。

## 🧠 Model & Offline Voice Configuration · 模型与离线语音配置

Two different model families are involved. **They do not share a directory** — putting a
Live2D model into the voice folder (or vice versa) is the single most common setup mistake.

### 1. Live2D character model → `<userData>/models/…`

| | |
|---|---|
| **Windows path** | `C:\Users\<you>\AppData\Roaming\AI 管家\models\<ModelName>\<ModelName>.model3.json` |
| **Recommended way** | Settings → **视觉与模型** → 模型库 → *Import* a `.zip` (preferred) or `.rar` package containing `*.model3.json` + `*.moc3` + textures |
| **Notes** | The importer unzips to a staging folder, sanitizes names, rewrites the manifest, then moves it into `userData/models`. Bundled demo assets are **dev-only** and excluded from the installer. |

> The folder name above is Electron's `userData`, derived from `productName` in `package.json`.
> If you rename the app, the path follows.

### 2. Sherpa-ONNX speech model → `C:\ProgramData\ai-butler\voice\models\sherpa\…`

The offline STT engine is a native library that **cannot read non-ASCII paths** (it uses a
narrow-character API, so a Chinese `%APPDATA%\AI 管家\…` path fails with
`Model path does not exist` even though the files are right there). The app therefore picks
the first **pure-ASCII** root it can create:

1. `<userData>/voice/models/sherpa` ← used in dev when `userData` is already ASCII
2. `C:\ProgramData\ai-butler\voice\models\sherpa` ← **what a packaged build uses on a Chinese product name**
3. `C:\Users\Public\ai-butler\voice\models\sherpa`

So on Windows, the path you can rely on is:

```text
C:\ProgramData\ai-butler\voice\models\sherpa\sherpa-onnx-whisper-small\
├── small-encoder.int8.onnx
├── small-decoder.int8.onnx
└── small-tokens.txt          (add the fp32 .onnx files too if you like; int8 wins)
```

- ✅ Extract **into** that `sherpa-onnx-whisper-small` folder — the `*.onnx` / `tokens.txt` files must sit directly inside it.
- ❌ Do not create a nested `sherpa-onnx-whisper-small\sherpa-onnx-whisper-small\…`.
- 🔘 The app shows the exact path it resolved and has a **Open voice model folder** button (Settings → 语音识别, or the error banner next to the mic).
- 🚫 Streaming zipformer / transducer models (`encoder` + `decoder` + `joiner`) are **rejected on purpose**: this SDK build ships only the offline recognizer, and loading one aborts the native process.

**Download (Whisper, multilingual — verified end-to-end):**

| Model | Size | Link |
|---|---|---|
| Whisper **small** (recommended) | ~639 MB | [sherpa-onnx-whisper-small.tar.bz2](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-small.tar.bz2) |
| Whisper **tiny** (quick smoke test, poor Chinese) | ~116 MB | [sherpa-onnx-whisper-tiny.tar.bz2](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-tiny.tar.bz2) |

One-liner (PowerShell) that downloads and leaves the folder exactly where the app expects it:

```powershell
curl.exe -L -o ws.tar.bz2 https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-small.tar.bz2
tar.exe -xjf ws.tar.bz2 -C C:\ProgramData\ai-butler\voice\models\sherpa
```

Prefer Hugging Face? Grab
[`csukuangfj/sherpa-onnx-whisper-small`](https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small)
and put the files into the same folder.

**Then:** Settings → **语音识别** → engine = *Offline local (Sherpa-ONNX)* → *Check model files* should
report `5 model files (whisper)` → press the mic button.

> `C:\ProgramData\ai-butler\voice\sdk\` is the SDK's own state (registry, logs, secure store).
> Don't put models there — only `…\voice\models\sherpa\` is scanned.

<details>
<summary>🇨🇳 中文说明（关键路径速查）</summary>

- **Live2D 模型** 放 `%APPDATA%\AI 管家\models\<模型名>\`，最省事的方式是「设置 → 视觉与模型 → 模型库 → 导入 .zip」。安装包里**不包含**演示模型。
- **离线语音模型** 放 `C:\ProgramData\ai-butler\voice\models\sherpa\sherpa-onnx-whisper-small\`（放 `*.onnx` 和 `tokens.txt`，不要再套一层同名目录）。
  - 原因：Sherpa 的原生库只认纯 ASCII 路径，而 `%APPDATA%\AI 管家` 带中文，会报 `Model path does not exist`。应用会自动在「userData → ProgramData → Public」里挑第一个可用的 ASCII 目录。
  - 界面里会显示它实际选中的路径，也可以点「打开语音模型文件夹」直达。
  - 流式 zipformer（带 `joiner`）**故意不支持**：本 SDK 只带离线识别器，加载会让原生进程崩溃。
- `voice\sdk\` 是 SDK 的状态目录（注册表 / 日志 / 安全存储），不要往里塞模型。

</details>

## 🧭 Batch F: 高频入口与主动治理 · Known limitations

Batch F adds the today panel, the global quick-input bar, tray/close-to-tray/start-at-login, the focus UI, and the main-process ProactivityGovernor. The following limits are intentional and documented:

- **Fullscreen detection** is Windows-first: the existing media PowerShell poll also calls `SHQueryUserNotificationState` about every 30 seconds. Non-Windows, PowerShell failure, or a stale probe falls back to an Electron approximation (`degraded=true`), which can miss borderless fullscreen apps and can false-positive when the taskbar auto-hides. A degraded probe never causes the governor to block all proactive behavior.
- **Meeting/call auto-suppression is not implemented**; there is no reliable non-intrusive system signal in the current capability set. Use quiet hours or silent mode manually.
- **Governor runtime counters** (daily cap counts, consecutive-ignore streak, pause deadline) are process-local and reset on application restart. `lastProactiveGreetingAt` is persisted for the two-hour cooldown and UI display; daily counts still reset at local midnight.
- **Focus UI state** is renderer-memory only. There is no new `focus:get-state` query; after a renderer refresh/hot reload while the main-process focus timer is still active, the panel can briefly show “not focusing” until `focus:ended` arrives. The main timer, notification, and end callback remain active.
- **Quick-input form** is a main-window overlay (not a separate BrowserWindow) so receipts and undo stay in the existing chat pipeline. If the text does not match a local command it replaces the main chat draft and focuses the input; it is never sent to the LLM automatically.
- **Tray icon**: small `16×16` and `32×32` Sparkles-style PNGs live at `public/assets/tray.png` and `public/assets/tray@2x.png`. If the assets are missing, desktop integration falls back to the executable's current icon and logs a warning.

## 🧭 Batch G: 对话区体验与非聊天提示 · Known limitations

Batch G smooths the existing conversation surface without changing the DB schema,
`PERSIST_VERSION`, the chat receipt model, or the Batch B/C/D/E/F command pipeline.
The old `CommandToast`, `WeatherSuggestionToast`, and `DiagnosticExportToast` components
are removed; chat receipts stay in the message list, while non-chat hints use the new
left-bottom overlay queue and the global Toast queue.

- **Message folding** applies only to assistant bubbles. The visible cap is
  `clamp(160px, 22vh, 240px)`; while streaming, the text is clamped but never measured.
  After streaming ends, the bubble measures once on a later animation frame. Expansion is
  local UI state and stays expanded through following messages until the user collapses it
  or the message row remounts. Copy-error and receipt buttons live outside the folded
  container.
- **Follow scrolling** treats `scrollHeight - scrollTop - clientHeight <= 48px` as the
  bottom. A user wheel/key/drag interrupts a programmatic smooth scroll immediately and
  the actual position wins. Fold/expand and resize change only recalculate the bottom
  state; they do not create an “unread” pill. The pill is driven by a new `messages`
  reference while away from the bottom and disappears when the user jumps back or reaches
  the real bottom. `scrollend` is used where available with a 1.5s safety fallback; a
  background/hidden Chromium window can delay smooth animations even though the final
  state is still the bottom.
- **Composer**: `rows=1`, grows from 1 to 6 lines using computed line height, padding and
  border, then scrolls internally. Enter sends, Shift+Enter inserts a newline, and IME
  composition is ignored. The textarea height is not persisted in the store.
- **Left-bottom overlay queue** is memory-only and shows at most 2 cards. `info`/`success`
  shrink to a focusable capsule after 6s; `warning`/`error` never auto-collapse. Cards
  whose natural height exceeds `clamp(96px, 18vh, 160px)` start as capsules and their detail
  scrolls inside the card when expanded. Hover or keyboard focus pauses the collapse
  timer. The capsule has an `aria-label` and native Enter/Space activation. `warning`/
  `error` use `aria-live="polite"`; `info`/`success` use `off`. Non-chat sources are tray/
  settings silent toggles, diagnostic export success, weather suggestions, and failed
  undo/receipt actions (with retry). Automatic weather suggestions still depend on the
  existing weather refresh delivering a suggestion.
- **Global Toast queue** is memory-only, bottom-right above the chat composer, and shows at
  most 3 toasts with FIFO promotion. `info`/`success` auto-close after 3s; `warning`/
  `error` after 5s; every toast can be closed manually. Its bottom offset follows the
  composer footer height, so a six-line draft does not cover it.
- **Settings search** keeps the input responsive while filtering waits on the existing
  300ms `useDebouncedValue`. Raw input is empty (Escape, clear button, tab switch) means
  the unfiltered view is restored immediately even if the debounced query has not caught
  up; result counts and “no results” copy always use the effective (debounced) query.
- **Receipts are not duplicated**: local-command receipts, reminder triggered/missed
  receipts, and focus start/end/cancel receipts remain in the chat stream only. Undo and
  reminder-action successes update the receipt and do not emit a Toast or overlay.
  Failures show the error overlay with a retry action and a readable reason.
- **No schema or persistence migration** was introduced. `streamingMessageId` is a
  read-only renderer value derived from the active streaming assistant row; it is not the
  “last assistant message”.

## 🧭 Batch H: 设计系统、卡片化与设置表单统一 · Known limitations

Batch H introduces the shared UI token layer, migrated settings/form controls, light
finance cards, and task/reminder/schedule cards. It does **not** change the DB schema,
`PERSIST_VERSION`, Batch A–G core logic, the AI action enum/JSON protocol, the quit
controller/timeouts, or diagnostic-package redaction rules.

- **Design tokens and primitives** live in `src/index.css`, `tailwind.config.js`, and
  `src/components/ui/`. The App writes the selected theme color to
  `document.documentElement` (`--ui-accent`) so portals receive the same accent. Button,
  IconButton, Input/Textarea/Select, Switch, Slider, Tooltip, Modal and Skeleton use the
  shared tokens. Token aliases do not replace existing Tailwind utilities; legacy
  `rounded-*`, `shadow-*`, and `text-*` classes keep working.
- **Settings** are migrated in two tiers: the controls of AiEngine / Visual /
  CharacterModel / Voice / Environment / Proactivity / Desktop / Health / About first,
  then SettingsPanel, SettingsUi, Services, Reminders, LanRemote and Plugin. The settings
  drawer traps and restores focus (search input receives initial focus). The “恢复默认
  设置” confirmation remains an `alertdialog` with `closeOnBackdrop={false}` at `z-[70]`
  and keeps the original “flush debounce → clear key → clear localStorage → reset →
  relaunch” sequence. Search retains its 300 ms debounce and uses the effective query for
  “no results” copy.
- **Finance** uses light frosted-glass tokens throughout. The two tabs (`收支图表` /
  `攒钱目标`) and the 7-day trend are unchanged; the KPI cards, budget progress,
  category donut, trend chart and savings goals keep their existing thresholds
  (70%/90%, `remaining < 0`, category `total > limit` with `limit > 0`) and existing
  +50/+100, delete and achieved-badge behavior. Recent records load up to 50 via the new
  read-only `list_recent_expenses` action (required positive integer `limit`, clamped to
  50, ordered `date DESC, id DESC`; expenses are hard-deleted and have no `deleted_at`),
  show the latest 5, and expand in-card to all 50.
- **Tasks and reminders** use the new `list_tasks` and `update_task` actions.
  `list_tasks` accepts optional `status`, `type`, `since`, `until` and `limit (default
  200, clamped to 200)`; it filters `deleted_at IS NULL`, uses effective time
  (`due_at` first, otherwise `startTime`: pure `HH:mm` = today, full local date/datetime),
  inclusive ranges, and sorts by effective time then id. `update_task` accepts only
  `id/title/priority/dueAt/startTime`, requires at least one mutable field, updates only
  those fields, never revives a soft-deleted row, and is idempotent (`changed:false` when
  values are unchanged). Task “推迟截止” updates `due_at` with 10 分钟 / 1 小时 / 明天
  9:00; reminders keep `snooze_reminder`. TodayPanel’s summary `pendingTaskCount`/`nextTask`
  keep the Batch F meaning; the expanded 2×2 cards show finance, todo (type `todo`, max 3),
  reminders (upcoming, max 2) and quick actions. A full-width 近期日程 card appears only
  when at least one non-deleted `event` exists; it shows pending events grouped into
  今天 / 明天 / 本周剩余 / 以后, hiding all past dates except today, and shows
  “没有即将到来的日程” when that pending view is empty. The 2×2 grid uses a container
  query for the right-hand pane (one column below a 480 px container width, so the
  default 70:30 window stays readable) and the expanded card area scrolls inside a
  `52vh` cap so the chat composer remains visible.
- **Schedule and reminder lists** use shared filter logic: `TaskListModal` defaults to
  pending with 待办 / 已完成 / 全部 and 20 items per page; `ReminderListModal` defaults to
  non-deleted, unnotified, `dueAt >= now` with 待处理 / 已通知 / 全部 and 20 per page.
  Event lists/timelines are read-only (no event creation/editing UI). The settings 提醒
  page reuses the task filter components for 待办 / 日程 while preserving the existing
  all-reminder list and empty-state guidance.
- **Accessibility and motion**: Modal/QuickInput use portals, focus traps (QuickInput
  explicitly opts out and keeps its blur/Esc behavior at `z-[80]`), Esc/backdrop handling
  and focus restoration. Focus-visible fallbacks cover remaining native controls. The
  `useReducedMotion` hook subscribes to `prefers-reduced-motion` and cleans up; particles
  are unmounted, confetti bursts are ignored, chat auto-scroll switches to `auto`,
  message rows skip fades, and settings transitions become instant. A CSS fallback
  disables non-essential animation/transition/scroll behavior while preserving final
  states.
- **Tests**: `jsdom` and `@testing-library/react` are devDependencies used only by
  `.test.tsx` files; existing `.test.ts` files remain on the Node environment. `tests/setup.ts`
  installs cleanup and `matchMedia`/`ResizeObserver` stubs. The suite now includes UI
  primitive/a11y tests, finance aggregation tests, task-card/TodayPanel tests, DB action
  validation/idempotency tests, reduced-motion tests and a QuickInput modal regression
  test. `npm run typecheck`, `npm test` and `npm run build` pass.
- **Known limits**: no dark theme (not in v1.1), no full calendar/event editor, no repeat-rule
  editor, no global Toast for task/finance errors (errors stay inline), task lists are
  capped at 200 per fetch with client-side pagination, recent expenses are capped at 50,
  and the app’s minimum 960 px window means the `<900 px` single-column breakpoint is
  verified with viewport emulation rather than the normal window minimum.

## 🛰️ 中继服务器（server/）

`server/` 是独立的 Node.js WebSocket 中继服务，当前版本 **1.1.0**；根桌面项目版本
**1.1.0**。两者独立安装、独立构建、独立发布。协议、Token 生成/撤销 CLI、Docker Compose、
Nginx/Caddy WSS 反向代理示例以及代理访问日志不记录 token query 的要求见
[server/README.md](server/README.md)。PC 端“服务器中继”配置只保存服务器地址、设备名、
自动连接开关与 server CLI 生成的 **PC 设备 Token**；Token 由主进程安全存储，渲染层只读
`已配置/未配置`。

PC 配置入口是 **设置 → 系统与生态 → 外部服务 → 服务器中继**。手机端中继配置需要**手输**
服务器地址 + 手机设备 Token + PC 设备 ID；当前二维码只用于 LAN 配对，不提供中继扫码。

### 外部服务

设置 → 系统与生态 → 外部服务，按界面顺序包含三个区块：

1. **MQTT 物联网** — Broker 地址与用户名/密码，保存后连接。
2. **SMTP 邮件** — Host、端口、发件账号与默认收件人，用于测试邮件与 AI 发信。
3. **服务器中继** — 中继服务器地址、设备 Token、设备名、启动时自动连接，以及连接状态、
   测试并连接、立即连接与断开连接。Token 输入框保存后清空，只显示“已配置”。

“测试并连接”会保存当前表单并调用与“立即连接”相同的连接流程，测试成功后保持连接；
autoConnect 关闭时保存 Token 后会提示“已保存，可点击测试并连接”。健康中心的“服务器中继”
在未配置、Token 失效/撤销、连接失败或重连中时给出对应状态，`openSettings:services` 会打开
本页的“服务器中继”区块。

### 已知行为

- **LAN 源回复仍是广播**：Batch B 的 LAN 协议没有每客户端设备 ID/请求 ID，PC 无法在
  不改 LAN 协议的前提下精确回发；LAN 来源继续走现有 `broadcastLan`，回复对所有 LAN
  客户端可见。手机应选择一条通道（LAN 或中继）；PC 不做跨通道身份合并与去重。LAN 精确
  回发未纳入 v1.1，需扩展 Batch B 协议，留待后续。
- **中继源严格单播**：中继请求的最终 AI 回复与本地命令回执按 `deviceId + 入站 eventId`
  单播回发起手机；本地 PC 输入的 AI 回复仍走现有 LAN 广播，不镜像到中继。
- I-2 不实现持久离线 outbox 与事件去重：未 `registered` 时回传直接失败，连接内待响应
  请求在断开/退出时清空；I-4 只增加手机 **内存** outbox 与 PC **内存** 幂等，持久 outbox
  和数据库级 change log 未纳入 v1.1，仍留后续。
- `finance.*` / `reminder.*` 中继信封在 I-2 只做无 UI 的 passthrough；I-4 的同步写入使用
  新增的 `sync` capability 与 `sync.*` 消息，不改变这些旧 passthrough 行为。
- Token 被服务器撤销（WebSocket close 4003）后进入错误态并提示在 server CLI 重新生成，
  不会自动重试；HTTP 401 同样不自动重试。
- 诊断包中的中继配置只输出 `type/configured`，不输出 Token 或服务器地址值；健康详情里的
  server URL 走现有诊断脱敏规则变成 `<url>`。主进程日志不记录 Token、完整 URL 或 payload。

### 构建与测试

```bash
npm --prefix server ci
npm --prefix server run typecheck
npm --prefix server test
npm --prefix server run build
```

CI 中的 `server-tests` job 会在 Linux runner 上执行上述命令；根项目的 `typecheck-and-build`
job 保持不变。

## 📱 手机端（PWA 与 Android APK）

v1.1.0 的手机端有两种形态，业务代码共用 `mobile/`：

- **PWA / Web**：`mobile/dist` 可部署到任意 HTTPS 静态托管；PC 的 LAN 页是 HTTP，不能注册
  Service Worker 或安装 PWA。局域网需手机与 PC 处于同一 Wi-Fi、打开 PC 提供的 HTTP LAN 页；
  HTTPS 静态页跨网请使用 `wss://` 中继。
- **Android APK**：从 GitHub Releases 下载 `AI 管家-1.1.0-android-debug.apk`。APK 使用
  Capacitor 原生壳，扫码只用于 LAN 配对；中继需手输服务器地址、手机设备 Token 和 PC 设备
  ID。Token 使用 Android Keystore 加密。
- **不保存 AI API Key**：手机端不读取 PC 主进程 Key，也不调用 AI API；AI 请求始终由 PC 发起。
- 详细 LAN/中继配置、权限与通知限制见 [mobile/README.md](mobile/README.md)。

## 📱 Batch I-3: 独立手机端 Web/PWA

手机遥控页面已从 Electron 主进程内联字符串抽出为独立 Vite + React + TypeScript 项目
`mobile/`，构建产物为 `mobile/dist`。详细构建、部署与安全说明见
[mobile/README.md](mobile/README.md)。

### 托管方式

- **LAN 页**：PC 的 `GET /` 默认托管 `mobile/dist`；`mobile/dist` 未构建时回退到旧内联页。
  `/ws?token=`、6 位 Token、二维码 URL 与 Batch B 协议不变。
- **跨网静态页**：把 `mobile/dist` 自行部署到 HTTPS 静态托管，手机端配置 `wss://` 中继地址。
  `server/` 在 I-3 不增加静态挂载，只提供 `/ws` 与 `/health`。
- **Capacitor**：Android 原生壳在 Batch J 实现，见下一节；TokenStore 抽象已提供 Android
  Keystore 实现。
- **桌面打包**：打包前先运行 `npm --prefix mobile ci && npm --prefix mobile run build`；
  `electron-builder.json` 已包含 `mobile/dist/**/*`，未构建时 LAN 自动回退旧页。

### 中继配置与 PC 设备 ID

手机端中继配置需要：中继地址、手机设备 Token、**PC 设备 ID**。PC 设置 → 外部服务 →
服务器中继在注册成功后会显示完整设备 ID 和复制按钮；缺少 PC 设备 ID 时允许注册连接，
但手机端发送按钮禁用。多台 PC 需手动指定 deviceId，自动发现未纳入 v1.1；不使用 broadcast 兜底。

### 已知行为与边界

- LAN 源回复仍对全部 LAN 客户端广播；LAN 本地命令回执在该协议中无独立类型，显示为 assistant。
- LAN 页由 PC 以 HTTP 提供，**不能注册 Service Worker / 安装 PWA**；HTTPS 静态页才具备 PWA
  安装能力，且此时 LAN 的 `ws://` 会被浏览器作为 mixed content 阻止，跨网请使用 `wss://` 中继。
- 连接时 LAN 优先，失败回退中继；切换前关闭旧 Transport，同一时刻只有一条活跃通道。断线按
  1/2/4/8/16/30×5 退避，最多 10 次；中继 4003 不重试。未连接时不发送、不追加用户消息、不伪造回复。
- Web 端 Token 只存 `localStorage`（固定键 `ai-butler.mobile.token.lan` /
  `ai-butler.mobile.token.relay`），页面明确提示非强安全；手机端不保存 AI API Key、不调用 AI API。
- 聊天与回执只以纯文本渲染；`index.html` 带 CSP。Service Worker 只缓存静态 shell / 资源，
  不缓存 WebSocket、Token、聊天或 API 数据。
- `npm --prefix mobile ci && npm --prefix mobile test` 覆盖传输选择/切换、replyTo 映射、
  Token 存储与清理、无 API Key、无重复发送与离线保护；`npm --prefix mobile run build` 构建
  `mobile/dist`。CI 新增 `mobile-tests` job。

## 📲 Batch J: Capacitor Android 原生壳

Android 壳位于 `mobile/android`，使用 Capacitor 9.2.0 包装 `mobile/dist`，appId
`com.aibutler.mobile`，appName「AI 管家」。现有聊天 / 连接 / 控制业务 UI 不重写，仅增加
可折叠的“Android 原生能力”入口和“扫码连接 PC”按钮。详细说明见
[mobile/README.md](mobile/README.md)。

### 范围与原生能力

- **只做手机本地 Native Bridge**：本地通知、扫码、系统短信 / 时钟 / 日历；**Batch J 不做
  PC AI 远程调用**。远程调用未纳入 v1.1，留待后续，且必须带 PC 确认机制。
- **安全模式**：短信 / 日历打开对应系统应用并预填内容，由用户在系统界面确认；闹钟优先尝试
  预填系统闹钟，但因不申请 `com.android.alarm.permission.SET_ALARM`，权限受限时回退为打开
  系统时钟的闹钟列表，由用户手动设置。原生结果区分 `completed` 与 `opened_system_ui`。
- **扫码配对**：`scanQr` 只返回原始文本；Web 层校验 LAN 地址与 6 位数字 Token 后才保存，
  非法配对 URL 不保存、不连接，不写完整 URL / Token 日志。
- **面板**：展示每个能力的 `supported` / `mode` / `permission`；权限拒绝给出可读提示和
  “去系统设置”入口，不崩溃。
- **权限最小化**：`AndroidManifest.xml` 只声明 `INTERNET`、`CAMERA`、
  `POST_NOTIFICATIONS`；短信 / 时钟 / 日历使用 `<queries>` 声明的系统 Intent，不申请
  `SEND_SMS`、`READ_SMS`、`READ_CALENDAR`、`WRITE_CALENDAR` 或
  `SCHEDULE_EXACT_ALARM` / `USE_EXACT_ALARM`。

### Token、通知与 LAN 传输

- **Token**：Android 壳使用 Android Keystore AES-GCM 加密，只保存 `lan` / `relay` 两个
  固定类型，不提供 API Key 键，不写明文 SharedPreferences 或日志。`TokenStore` 接口保持
  同步，原生壳启动时异步预加载、运行期内存缓存、写回异步队列。
- **通知**：仅使用 Android 本地通知，不引入 FCM / 前台服务保活。应用进程被杀后不再有新的
  PC 消息通知；定时通知使用非精确 `AlarmManager`（未申请精确闹钟权限，重启不恢复）。
  权限拒绝时消息仍显示在应用内。
- **LAN WebSocket**：自研 `ButlerWebSocket` Capacitor 插件（OkHttp）复用 I-3
  `webSocket.ts` 的 factory seam，`allowMixedContent` 保持关闭；`/ws?token=` 与 6 位
  Token 握手不变。为连接 LAN `ws://` 使用 Android cleartext 配置，仅应在可信局域网使用；
  中继仍可使用 `wss://`。
- **Web/PWA**：行为不变；Service Worker 只在 Web/PWA 注册，Capacitor 壳中跳过。

### 构建与验证

```bash
npm --prefix mobile ci
npm --prefix mobile run build
npm --prefix mobile run android:sync
cd mobile/android
./gradlew assembleDebug
```

需要 Node.js 24、JDK 21、Android SDK `platforms;android-37.0`、`build-tools;36.0.0`。Windows 使用
`gradlew.bat assembleDebug`。CI 的 `android-build` job 执行 build、`cap sync android`、
`assembleDebug`，上传 `ai-butler-mobile-debug-apk` artifact；`mobile-tests` /
`server-tests` / `android-build` 三个 job 是 Batch J 的验证门禁。

手机端测试覆盖 NativeBridge 契约、权限状态机、Token 安全存储 mock、扫码解析、错误码映射、
unsupported 降级、原生 WebSocket 适配器、原生面板与扫码配对 UI。

## 🔄 数据同步（v1.1 / Batch I-4）

手机端新增“遥控 / 数据”页签；数据页只在**中继**连接下拉取和写入，当前通道是 LAN 时只显示
“需切换中继”。基础消息类型见 [shared/sync.ts](shared/sync.ts)，详细字段见
[mobile/README.md](mobile/README.md)。

- **只读快照**：`sync.pull` / `sync.snapshot`，一次拉取一个 domain。任务、提醒各最多
  50 条；记账返回 PC 本地当前月汇总和最近记录（默认 20 条、最多 50 条）。软删除的
  任务/提醒不进入快照，完成的任务保留 `completed` 状态；为 64 KiB 中继帧留出信封余量，
  payload 阈值 63 KiB，超过即返回 `too_large`，手机显示“数据过多，请在 PC 端查看”。
- **幂等写入**：`sync.write` 创建记账、待办、提醒；`eventId` 在写入侧单独限制为
  **≤60 字符**（手机 UUID 36 字符）。PC 在 DB 写入前查内存幂等表（24 小时 / 500 条）；
  命中返回 `duplicate: true`，不写库、不广播、不追加系统回执。同 `eventId` 不同 payload
  返回 `event_id_conflict`；非法输入返回 `invalid_input`；失败不缓存。
- **提醒 ID**：PC 用 `rem-${eventId}` 生成提醒 ID（≤64 字符，不扩现有 80 字符限制）；
  同 ID 的软删除 tombstone 不会被 `add_reminder` 复活。
- **重启边界**：PC 幂等表只在内存，PC 重启或缓存淘汰后，任务/记账的重复 `eventId` 不再
  保证去重；提醒依靠确定性 ID 不重复、不复活。手机 outbox 也只在内存，应用重启丢失。
- **手机 outbox**：只保存在内存，最多 100 条，严格 FIFO；断线时等待回执的项退回队列，
  重连按顺序补发。`duplicate=true` 视为成功并移除；`invalid_input` / `event_id_conflict`
  移除并提示重新提交；`db_error` 保留并允许点击重试。应用重启丢失，属 I-4 已知限制。
- **变更刷新**：PC 本地 `dbOperation` 成功后广播 `sync.changed`（只含 domain 和 at，不含
  实体内容或删除标记）；手机同 domain 500ms 防抖后拉取，不同 domain 独立计时；数据页
  不活跃时只标 dirty，切回再拉。快照整体替换时保留滚动锚点。
- **PC 聊天回执**：手机写入成功后，PC 聊天流仅追加 `sync:pc-receipt` 系统消息并刷新
  今日面板；不经过 `actionRouter`、AI 对话、TTS 或超支提醒。重复命中不追加。
- **PC 本地写入映射**：`add_expense` / `delete_expense` → finance；`add_task` /
  `complete_task` / `reopen_task` / `delete_task` / `update_task` → task；`add_reminder` /
  `delete_reminder` / `snooze_reminder` → reminder。提醒调度器内部 `notified` 直接写库、
  不经过 IPC，手机需刷新或重连后看到该状态。
- **输入校验**：记账金额必须 >0、最多两位小数、≤999999；category ≤40、desc ≤200 字符；
  date 必须是合法 `YYYY-MM-DD`。提醒标题按现有 DB 规则 ≤120 字符；任务标题按现有 DB
  规则只要求非空（无额外上限）。手机与 PC 都使用同一套校验。
- **时区**：月度汇总的月份由 **PC 本地时区**决定，手机不传 month；跨时区月末时手机和 PC
  可能处于不同自然月，README 已记录该已知差异。
- **不做**：cursor / 持久 change log / tombstone 广播、完整会话历史、PC 远程调用手机原生
  能力、持久 offline outbox。`server/`、DB schema、PERSIST_VERSION、I-2 服务器路由、
  Batch A–J 核心逻辑、AI 动作/JSON 与诊断脱敏均未修改。

## ⚠️ v1.1 已知限制

- **发布形态**：Windows 安装包未签名，SmartScreen 可能提示未知发布者；Linux/macOS 暂无安装包。
- **中继部署**：`server/` 需自行部署并维护 Token；公网部署应使用 `wss://` 反代/防火墙，并
  按 server README 配置代理日志脱敏（不要在访问日志记录 token query）。手机中继为手输配置，
  不支持中继扫码；多台 PC 需手动填写 deviceId，暂无自动发现或跨 PC 聚合。
- **手机 LAN**：LAN 依赖同一 Wi-Fi 和 PC 提供的 HTTP 页面；HTTPS 静态页连接 LAN 的 `ws://`
  会被 mixed content 阻止。手机不保存 AI API Key；聊天/动作依赖电脑端的 AI 配置。
- **Android**：APK 是 debug 构建；不做 PC AI 远程调用手机原生能力。仅本地通知，不接 FCM/
  前台服务，进程被杀后没有新消息通知；定时通知使用非精确 AlarmManager，不恢复重启后的
  提醒。未申请 `SET_ALARM`，权限受限时闹钟回退为打开系统时钟。
- **数据同步**：仅走中继；手机内存 outbox 最多 100 条，应用重启丢失；PC 内存幂等为
  24 小时/500 条，PC 重启或淘汰后任务/记账重复 eventId 可能再次写入（提醒靠确定性 ID 防重
  和防复活）。快照 payload 阈值 63 KiB（为 64 KiB 帧留信封余量），超过返回 `too_large`；
  无 cursor、持久 change log、tombstone 广播或完整会话历史。提醒调度器内部 `notified`
  不经 IPC，手机需刷新或重连后看到状态。
- **其他**：离线 TTS 尚未接入；Sherpa-ONNX 需手动放置模型且原生库只接受 ASCII 路径；
  LAN 回复仍对全部 LAN 客户端广播；移动端照片/文件上传、iOS 版本和持久离线队列不在 v1.1。

## 🗺️ Roadmap

- [ ] **CI hardening** — the basic `typecheck + build` job is in place (`.github/workflows/ci.yml`); next: cache the Electron download, add an `npm run pack` smoke test, and publish the unpacked app as an artifact.
- [ ] **Offline TTS** — swap `speechSynthesis` for a local Piper/Sherpa voice so the app no longer depends on system voice packs.
- [ ] **Streaming STT** — wire a streaming recognizer once the upstream backend supports one (today: VAD-segmented batch transcription).
- [ ] **Model manager UI** — download/verify/delete voice models from inside the app instead of a browser + explorer.
- [ ] **Configurable voice-model root** — let users point the engine at any ASCII folder (today it's auto-picked).
- [ ] **ASCII `productName` + `userData` migration** — removes the `ProgramData` fallback entirely.
- [ ] **i18n** — extract UI strings, ship `zh-CN` and `en`.
- [ ] **Linux / macOS packaging** — the code is already cross-platform-ish; the installers are not.
- [ ] **Tests** — Vitest for `actionRouter`, store `merge`, VAD, and the archive sanitizer.
- [x] **Action plugin API** — shipped in v1.0.0 as the `onUserInput` / `onAIResponse` / `onActionTriggered` plugin system.
- [ ] **Plugin marketplace** — a signed catalog with versions, permissions, and one-click install.
- [ ] **Phone → PC attachments** — send photos / files from the LAN companion into the chat.

## 📦 v1.1.0 Release

- **Release notes:** [Release_Notes.md](Release_Notes.md)
- **GitHub Release:** [v1.1.0](https://github.com/ass-fert/Aether-Butler/releases/tag/v1.1.0)
- **Windows installer:** `AI 管家-1.1.0-x64.exe`
- **Android debug APK:** `AI 管家-1.1.0-android-debug.apk`
- **Relay server:** 独立部署，说明见 [server/README.md](server/README.md)
- **发布基线**：v1.1.0 是首个公开发布版本；v1.0.0 是早期开发 tag，未对外发布 GitHub Release。
- **Release gate:** `npm ci && npm run typecheck && npm test && npm run build && npm run rebuild && npm run dist`；
  server / mobile / Android 分别见各自验证命令。

## 🤝 Contributing

Issues and PRs are welcome — read [CONTRIBUTING.md](CONTRIBUTING.md) first.
The deep-dive engineering notes (Chinese, sprint-by-sprint) live in
[docs/DEVELOPMENT.zh-CN.md](docs/DEVELOPMENT.zh-CN.md).

## 📄 License

[MIT](LICENSE) © Aether Butler Contributors.

Third-party notices: Live2D Cubism Core is proprietary and **not** redistributed — drop
`live2dcubismcore.min.js` into `%APPDATA%\AI 管家\` yourself. Live2D models are the property
of their authors; the demo model is not covered by this license. Sherpa-ONNX models follow
their own licenses (Whisper: MIT).
