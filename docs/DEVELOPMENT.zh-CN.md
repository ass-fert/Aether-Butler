# AI 管家（AI Butler）

《碧蓝档案》记忆大厅风格的 Windows 桌面 AI 管家。左侧常驻 Live2D 角色，右侧毛玻璃对话框；对话、动作、硬件控制、邮件简报、记账、天气与语音打断全部围绕**纯远程 OpenAI 兼容 API** 运转——没有本地推理，没有云端中转，API Key 只存在你自己的机器上。

> 版本 `0.1.0` · 开发周期 Sprint 1.1 → 12 已完成
> 应用未做代码签名，安装时 Windows 会提示「未知发布者」（见[已知限制](#已知限制)）。

---

## 目录

- [项目简介](#项目简介)
- [开发环境准备](#开发环境准备)
- [模型、Core 与模型库](#模型core-与模型库)
- [动态背景与粒子](#动态背景与粒子)
- [天气联动](#天气联动)
- [语音实时对话与打断](#语音实时对话与打断)
- [AI 与外部服务](#ai-与外部服务)
- [构建与打包](#构建与打包)
- [数据与配置存放位置](#数据与配置存放位置)
- [安全设计](#安全设计)
- [实机验收清单](#实机验收清单)
- [目录结构](#目录结构)
- [已知限制](#已知限制)
- [排错 FAQ](#排错-faq)
- [开发进度](#开发进度)
- [License](#license)

---

## 项目简介

### 技术栈

| 分层 | 依赖 | 版本 | 说明 |
| --- | --- | --- | --- |
| 桌面壳 | `electron` | 45.7.0 | 主进程 / preload / 渲染进程 |
| 构建 | `vite` | 6.4.6 | 渲染进程构建与 dev server |
| 构建 | `vite-plugin-electron` | 1.2.0 | 编译 `electron/*.ts` → `dist-electron/` |
| 语言 | `typescript` | 5.9.3 | `strict` + `verbatimModuleSyntax` |
| UI | `react` / `react-dom` | 18.3.1 | 函数组件 + `createRoot` |
| UI | `tailwindcss` | 3.4.19 | 唯一的样式方案 |
| UI | `framer-motion` | 15.0.2 | 抽屉动画、气泡与 Toast |
| UI | `lucide-react` | 1.89.0 | 图标 |
| 状态 | `zustand` | 5.1.0 | 唯一状态库，配 `persist` + 版本迁移 |
| 视觉 | `pixi.js` | 7.4.3 | **不能升 v8** |
| 视觉 | `pixi-live2d-display` | 0.5.0-beta | 只有 beta 支持 pixi v7 |
| 视觉 | `@pixi/unsafe-eval` | 7.4.3 | 让 PixiJS 在禁止 `eval` 的 CSP 下工作 |
| 主进程 | `mqtt` | 5.17.0 | 物联网控制 |
| 主进程 | `nodemailer` | 10.6.6 | SMTP 邮件 |
| 主进程 | `node-schedule` | 2.1.2 | 定时任务（预留） |
| 主进程 | `better-sqlite3` | 13.2.0 | 本地记账数据库（原生模块） |
| 语音 | `@runanywhere/electron` + `-sherpa` | 0.20.31 | 离线 STT（Sherpa-ONNX），跑在 utility 进程里 |
| 语音 | Web Speech API | 浏览器内置 | 在线 STT（可选，受构建限制）+ TTS（`speechSynthesis`） |

### 核心功能

- **纯远程 API 对话**：兼容任意 OpenAI 标准接口（DeepSeek / Moonshot / 本地 Ollama 网关），SSE 流式解析，逐字打字机。
- **强制 JSON 协议**：`response_format: { type: 'json_object' }` + system 消息，AI 返回 `{text, motion, expression, action}`；前端做 Markdown 清污、括号配平、尾逗号修复与降级。
- **Live2D 联动**：动作与表情按映射表派发；支持模型库切换、动作/表情真实清单、测试播放。
- **模型一键导入**：`.zip` / `.rar` → 主进程解压 → 自动搜索 `model3.json` → 骨架/贴图/动作/表情统一改名、重写清单 → 落到 `userData/models`。
- **视线跟随**：全局 `mousemove` → `model.focus()`，鼠标移到右侧面板上也生效。
- **口型同步**：音频文件用 Web Audio RMS 分析；TTS 用 `SpeechSynthesisUtterance.onboundary` 脉冲，缺失时自动降级为正弦波动。
- **动态背景与粒子**：图片/视频/网络 URL 背景，四类粒子（樱花 / 星尘 / 雨丝 / 雪花），支持数量、速度、前景/背景图层。
- **天气联动**：主进程请求 wttr.in（8 秒超时），天气映射粒子；手动锁定粒子时用 Toast 询问，不强行覆盖；天气注入 AI Prompt。
- **语音实时对话（离线 STT）**：Sherpa-ONNX 本地识别，连续语音、状态机 `idle → listening → thinking → speaking`、边说边 TTS、VAD 触发的 Barge-in、Esc/按钮打断。
- **MQTT 硬件控制**：主进程持有连接与凭据，AI 下发 `control_mqtt` 即可点灯；支持 `mqtt://` / `mqtts://` / `ws://` / `wss://`。
- **SMTP 邮件简报**：AI 下发 `send_email` 即发信，凭据经 `safeStorage`（Windows DPAPI）加密存储。
- **本地记账 / 日程**：SQLite（WAL），AI 说“记一笔 20 块饭钱”即落库。
- **空闲休眠**：系统空闲 5 分钟自动暂停渲染、音频、TTS 与粒子。

---

## 开发环境准备

### 1. 基础环境

| 项 | 要求 | 检查命令 |
| --- | --- | --- |
| Node.js | **≥ 22.12.0**（Electron 45 的要求） | `node -v` |
| 包管理器 | npm 10+ | `npm -v` |
| 操作系统 | Windows 10 / 11 | — |

### 2. 原生模块编译工具链（**必须**）

`better-sqlite3` 是原生模块，必须针对 Electron 的 ABI 编译，因此需要 C++ 工具链：

| 组件 | 说明 |
| --- | --- |
| **Visual Studio 2022 Build Tools** | 勾选「使用 C++ 的桌面开发」工作负载（MSVC + Windows SDK） |
| **Python 3.x** | node-gyp 依赖（本项目实测 3.14 可用） |

验证 C++ 工具是否装好：

```powershell
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
```

有输出路径即表示就绪。

### 3. ⚠️ `ELECTRON_RUN_AS_NODE` 环境变量的坑

某些工具链（CI、部分 IDE、某些终端）会设置：

```text
ELECTRON_RUN_AS_NODE=1
```

一旦存在，`electron.exe` 会退化为普通 Node——**表现是 `npm run dev` 后没有窗口、进程秒退**，`require('electron')` 也只返回可执行文件路径。

启动前检查并清除：

```powershell
if ($env:ELECTRON_RUN_AS_NODE) { Remove-Item Env:ELECTRON_RUN_AS_NODE }
npm run dev
```

### 4. 安装依赖

```powershell
cd ai-butler
npm install
```

如果 `npm install` 之后启动报 `Electron failed to install correctly`，说明 npm 的 `allow-scripts` 策略拦截了 electron 的 postinstall：

```powershell
node node_modules/electron/install.js
```

### 5. 重建原生模块（**每次 `npm install` 后都要做**）

```powershell
npm run rebuild
```

它做的事：用 Electron 头文件编译 `better-sqlite3`，产出 `build/Release/better_sqlite3.node`。

> **为什么不用 `electron-rebuild`**：better-sqlite3 的 `binding.gyp` 里有「存在预编译包就跳过编译」的开关，而包内自带 Node ABI 的 `prebuilds/win32-x64.node`，于是 gyp 生成的是 `type: none` 的空工程。`electron-rebuild` 会把它当成功（打印 `✔ Rebuild Complete`）但**一个字节都没编译**。`scripts/rebuild-native.cjs` 显式传 `--force_build=1` 并检查产物是否存在，专门堵这个坑。

### 6. 开发模式

```powershell
npm run dev
```

其他命令：

```powershell
npm run typecheck   # 两个 tsconfig 全量检查
npm run build       # typecheck + 渲染进程/主进程/preload 三份产物
```

---

## 模型、Core 与模型库

### 必须的文件

```text
<模型目录>/
├── <Name>.model3.json        # 入口清单
├── <Name>.moc3               # 模型本体（Cubism 3/4）
├── <Name>.physics3.json      # 物理（可选但建议）
├── <Name>.cdi3.json          # 参数显示名（可选）
├── <Name>.4096/              # 贴图目录
│   └── texture_00.png …
├── *.motion3.json            # 动作（可为空，程序会自动注入/登记）
└── *.exp3.json               # 表情（可为空，程序会自动注入/登记）
```

### 开发环境

```text
public/
├── live2dcubismcore.min.js
└── models/
    └── Blue cat/
        ├── Blue cat.model3.json
        ├── Blue cat.moc3
        ├── Blue cat.4096/texture_00.png …
        ├── 待机动画.motion3.json
        └── 脸红.exp3.json …
```

页面里用 `/models/Blue cat/Blue cat.model3.json` 访问（空格会自动编码）。

### 生产环境（打包后）

安装包**不包含模型**（`electron-builder.json` 已排除 `dist/models/**`）。用户可自由替换模型，放在：

```text
C:\Users\<UserName>\AppData\Roaming\AI 管家\models\
```

也可以把路径直接填进「设置 → 视觉与模型 → 手动路径」。

应用通过自定义协议 `app://` 做**双根目录查找**：

1. 先找 `<userData>/models/<路径>`（用户目录，可随意替换）
2. 找不到再回退到安装目录下的 `dist/models/<路径>`
3. 都没有则返回一段带目录提示的 404 说明

### 一键导入与净化

「设置 → 视觉与模型 → 模型库」支持选择 `.zip` / `.rar`：

1. 主进程解压到 `userData/models/.staging/<uuid>`；
2. 递归搜索所有 `.model3.json`，按贴图/动作/表情数量选出最完整的一个；
3. 把 Moc、贴图、物理、动作、表情、音效复制到标准目录并重写清单；
4. 写入 `model.model3.json` 与 `model.meta.json`，删除 staging。

净化后的目录：

```text
<userData>/models/<slug>/
├── model.model3.json
├── model.moc3
├── model.physics3.json
├── textures/texture_00.png …
├── motions/<group>/00_motion.motion3.json
├── expressions/exp_00.exp3.json
├── sounds/sound_00.wav
└── model.meta.json
```

- 中文名、空格、深层目录、散装动作/表情、大小写不一致都会被规范化；
- 磁盘路径全部 ASCII，绕开 `app://` 的中文/空格编码坑；
- ZIP 读取器自带路径逃逸防护；RAR 使用 Windows 自带 `bsdtar`，若系统不支持会提示改用 ZIP；
- 导入失败会删除半成品目录，不会留下坏模型。

### Cubism Core 的放置

`live2dcubismcore.min.js` 是 Live2D 的专有运行时。当前仓库把 `public/live2dcubismcore.min.js` 一起构建进 `dist/`；如果你分发的场景不允许附带该文件，请删除后再让用户自行放置。

| 场景 | 路径 | 生效方式 |
| --- | --- | --- |
| 开发 | `public/live2dcubismcore.min.js` | 重启 `npm run dev` |
| 打包版 | `%APPDATA%\AI 管家\live2dcubismcore.min.js` | 重启应用，**无需重新打包** |

协议对这一个文件名做了「用户目录优先、安装目录兜底」的处理，所以装好的应用也能直接替换 Core 版本。

Cubism Core 4.x 与 5.x 均可；项目在 **5-r.4** 上实测可渲染。加载前的兼容性检查只验证框架能否取到 `drawables.renderOrders`，不再按版本号硬拒。

缺失时不会白屏，画布会显示一条明确提示，告诉你该放到哪个目录。

### 多模型与动作映射

- 模型下拉框来自「内置 + 用户导入」两个根目录，支持导入后即时切换；
- 动作/表情映射表格的选项来自模型真实清单，不是自由文本；
- 每个映射支持「测试播放」；
- 清单里没有 Motions/Expressions 的散装模型，主进程会扫描目录并补注。

---

## 动态背景与粒子

### 背景

「设置 → 视觉与模型 → 背景」支持：

- **图片** / **视频** / **纯色渐变**三种类型；
- 网络 URL（`https://…`）；
- 本地文件选择：主进程弹系统对话框，把文件加入白名单并返回 `app://local/media/<编码路径>`，**不转 Base64**，不占用 localStorage 配额；
- 视频背景自动 `muted + loop + playsInline`，支持 Range 请求。

> 大图片不建议直接粘贴 Base64 到输入框；localStorage 约 5MB 配额，会拖慢每次状态持久化。

### 粒子

`layout.particle` 结构：

```ts
interface ParticleConfig {
  type: 'none' | 'sakura' | 'star' | 'rain' | 'snow'
  count: number       // 0 ~ 200，默认 40
  speed: number       // 0.2 ~ 3.0，默认 1.0
  layer: 'background' | 'foreground'
  isManualOverride: boolean
}
```

| 控件 | 行为 |
| --- | --- |
| 粒子类型 | 樱花 / 星尘 / 雨丝 / 雪花 / 无 |
| 粒子密度 | 0 ~ 200，默认 40；拖动只增减粒子，**Canvas 不重建** |
| 粒子速度 | 0.2x ~ 3.0x；每帧乘倍率，实时生效 |
| 粒子图层 | 背景层在 Live2D 之后；前景层在 Live2D 之前、对话面板之后 |

实现要点：

- Canvas 只在组件挂载时创建一次；配置通过 `useRef` 读取，密度/速度滑动不会销毁画布；
- 类型变化才重新播种；数量变化只增减数组；
- 系统休眠时只暂停 `requestAnimationFrame`，唤醒后继续；
- 窗口被完全遮挡/最小化时 Chromium 会节流 rAF，恢复可见后自动继续。

---

## 天气联动

「设置 → 环境感知」：

| 项 | 说明 |
| --- | --- |
| 自动天气同步 | 开启后首次立即抓取，之后每 30 分钟一次 |
| 所在城市 | 支持中文/英文，修改后 700ms 防抖重新请求 |
| 当前天气 | 中文短描述 + 温度 + 更新时间 + 离线兜底标记 |
| 立即刷新 | 手动触发一次 |

主进程 [`weatherService.ts`](electron/weatherService.ts)：

- 数据源 `https://wttr.in/{city}?format=j1`；
- 原生 `fetch` + `AbortController`，**8 秒超时**；
- 任何失败返回 `{ success: false, weather: 'Clear', temp: 25 }` 并打印 warn，绝不阻塞 UI；
- 天气归一化为 `Clear | Cloudy | Rain | Snow | Thunderstorm`。

与粒子的关系：

- 未手动锁定粒子时，天气变化自动切换类型（晴 → 樱花、雨/雷雨 → 雨丝、雪 → 雪花、多云 → 无）；
- 用户手动改过 `particle.type` 后 `isManualOverride = true`，天气变化只弹 **WeatherSuggestionToast**：
  「外面小雨，是否切换为雨滴特效？」
  用户点「切换」才覆盖，点「保持当前」则保留；
- 设置面板提供「跟随天气」按钮，可随时放弃手动锁定；
- 抓取失败不覆盖上一次真实天气，也不切换粒子。

与 AI 的关系：

- 成功抓取的天气以 system 消息注入 Prompt：
  「当前系统环境信息：所在城市 Beijing，当前天气 晴，温度 -5℃。请结合此环境信息为用户提供建议。」
- 兜底数据、超过 3 小时的旧数据不注入，避免 AI 编造天气。

---

## 语音实时对话与打断

「连续语音」按钮位于输入框左侧。开启后需要麦克风权限。

### 状态机

```text
idle ──开启──▶ listening ──final──▶ thinking ──首句入队──▶ speaking
                  ▲                    │                     │
                  │◀── TTS 播完 ───────┘                     │
                  │◀──────── 用户插嘴 / Esc / 按钮 ───────────┘
```

### 识别（双引擎，Sprint 13 离线 / Sprint 14 可切换）

链路：麦克风 → 16 kHz 单声道 → 本地 VAD 判句 → 静音断句 → 引擎识别 → 自动发送。

**引擎在「设置 → 语音识别」里切换，配置会持久化：**

| 引擎 | 实现 | 前提 | 特点 |
| --- | --- | --- | --- |
| 离线本地引擎（默认） | Sherpa-ONNX，utility 进程内推理 | 需要先放好模型 | 不联网；识别是整句批处理，无 interim |
| 在线 Web Speech | `SpeechRecognition`（Chromium 云端） | 需要网络；本构建通常不可用 | 有 interim；失败必须优雅降级 |

统一调度在 `useVoiceEngine`：对外只暴露 `isListening / startListening / stopListening /
error / clearError`，内部按 `voiceModel.sttEngine` 选择 `useVoiceSession`（离线）或
`useWebSpeech`（在线）。

- **麦克风所有权**：两个引擎都要开麦，靠 `micLease`（`src/core/micLease.ts`）仲裁 ——
  任何一方 `acquireMic` 都会**同步**释放另一方（关 AudioContext / 停 track / abort 识别），
  所以「切换引擎时麦克风实例被彻底销毁」是硬保证，而不是靠 React effect 顺序碰运气；
- **切换即关麦**：切引擎会强制停旧引擎、让出麦克风并关闭语音模式，需要重新点麦克风；
- **离线断句**：静音 700 ms（`voiceModel.silenceMs`，可 300~3000），单句上限 20 s，
  起点前保留 320 ms 预录；语音不足 320 ms 的片段直接丢弃（Whisper 对纯噪声会编词）；
- **在线容错**：`network` 错误先自动重试 1 次，仍失败就给出中文提示（含「改用离线引擎」的
  出路）并**自动关闭语音**，不会白屏、也不会卡在「正在聆听」；同一时刻只有一条提示
  （输入框错误条 + 聊天区系统消息）；
- 模型缺失 / 路径含非 ASCII / 流式 transducer 模型都会在开麦前被拦下，并给出可执行提示。

### 模型放哪

主进程会在启动时挑一个**纯 ASCII** 的目录（原生库读不了中文路径）：

1. `<userData>/voice/models/sherpa`（开发环境即 `%APPDATA%\ai-butler\...`）；
2. `%ProgramData%\ai-butler\voice\models\sherpa`；
3. `%PUBLIC%\ai-butler\voice\models\sherpa`。

选中的路径会显示在错误提示里，也可以点输入框旁的「打开语音模型文件夹」直接看到。
把官方 release 的压缩包解压后，**让 `*.onnx` 与 `tokens.txt` 直接躺在这个目录的子目录里**：

```text
<voiceModelsDir>\sherpa-onnx-whisper-small\
    tiny-encoder.int8.onnx      ← 文件名以模型实际导出为准
    tiny-decoder.int8.onnx
    tiny-tokens.txt
```

Whisper 模型下载（k2-fsa 官方 release，解压即用）：

- Whisper small（多语言，推荐，约 639 MB）：
  https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-small.tar.bz2
- Whisper tiny（多语言，先跑通链路，约 116 MB）：
  https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-tiny.tar.bz2

> 不支持流式 zipformer / transducer（文件名带 `joiner` 的那类）：本 SDK 的 sherpa 后端只
> 带了离线识别器，加载它会在 native 层直接 abort，所以体检阶段就会拦下并说明原因。

### 播报

- 长文本按 `。！？!?；;` 与换行切句，超长句再按逗号切，避免 Chromium 长句卡顿；
- 流式回复每凑出一句就入队 TTS，实现「边生成边播」；
- 中文音色优先 Microsoft Xiaoxiao / Yaoyi / Huihui / Tingting，找不到退回任意 `zh-*`；
- TTS 口型：`onboundary` 每个词边界脉冲 0.6→0（110ms rAF 衰减）；300ms 内没有 boundary 则降级为 120ms 正弦波动；
- 口型写入 `ParamMouthOpenY`，由 Live2D 在每帧动作/物理之后覆写；归零后保持 180ms 再交还控制权。

### 打断（Barge-in）

- AI 播报时，**VAD 判定用户开口**即触发打断（不等转写结果，说第一个字就能停下来）；
- 立刻 `ttsService.stop()`、`AbortController.abort()`、口型归零、状态回 `listening`；
- `getUserMedia` 开了 `echoCancellation`，再叠加 450ms 回声宽限，降低扬声器回声误触发；
- 键盘 `Esc` 或状态条上的「打断」按钮同样生效；
- `AbortError` 被静默处理，不会变成红色错误气泡。

### 清理

- 关闭连续语音：停止 TTS + 停止麦克风轨道 + 关闭 AudioContext；
- 组件卸载：清理麦克风、识别会话、TTS、当前 fetch；
- 系统休眠：停止 TTS、关闭语音模式、释放麦克风；
- 应用退出：`before-quit` 里 kill 掉语音 utility 宿主进程；
- TTS 结束/停止：清空 `requestAnimationFrame`、`setInterval`、`setTimeout`，口型归零。

---

## AI 与外部服务

所有配置均在应用内点右上角 ⚙️：

| Tab | 内容 |
| --- | --- |
| **AI 引擎** | API 地址 / API Key / 模型名 / 温度 / 系统人设 |
| **视觉与模型** | 分栏比例 / 主题色 / 模型库 / 动作映射 / 背景 / 粒子 |
| **环境感知** | 城市 / 自动天气 / 当前天气 |
| **语音识别** | 识别引擎（离线/在线）/ 模型状态与下载 / 静音阈值 / Barge-in |
| **外部服务** | MQTT 物联网 / SMTP 邮件 |

### AI API Key

| 服务商 | baseUrl | 模型示例 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` / `deepseek-reasoner` |
| Moonshot (Kimi) | `https://api.moonshot.cn` | `moonshot-v1-8k` |
| OpenAI | `https://api.openai.com` | `gpt-4o-mini` |

- **baseUrl 填根地址，不要带 `/v1`**（代码会自动补 `/v1/chat/completions`）；
- API Key 存在渲染进程 localStorage（Zustand persist），**本机明文**，仅本机可见；
- 温度建议 0.6 ~ 0.8。

### MQTT

| 字段 | 示例 |
| --- | --- |
| Broker | `mqtt://192.168.1.10:1883` |
| 用户名 / 密码 | 无认证留空 |

对管家说「把灯打开」，AI 输出 `control_mqtt`，主进程发布。凭据在 `<userData>/mqtt-config.json`，经 `safeStorage` 加密。

### SMTP

| 字段 | 示例 |
| --- | --- |
| Host / 端口 | `smtp.qq.com` / `465` |
| 账号 / 授权码 | `you@qq.com` / 邮箱后台生成 |
| 默认收件人 | `master@example.com` |

凭据在 `<userData>/smtp-config.json`，同样经 `safeStorage` 加密；UI 读回只有 `***`。

---

## 构建与打包

```powershell
# 0. 每次 npm install 之后
npm run rebuild

# 1. 快速验证打包（不生成安装包，只产出 release/win-unpacked/）
npm run pack

# 2. 正式出安装包（NSIS）
npm run dist
```

产物：

```text
release/
├── AI 管家-0.1.0-x64.exe          # 安装包（以实际产物为准）
└── win-unpacked/
    ├── AI 管家.exe
    └── resources/
        ├── app.asar               # 代码与资源（不含模型）
        └── app.asar.unpacked/     # better-sqlite3 原生模块
```

关键配置（`electron-builder.json`）：

- `asarUnpack: ["**/node_modules/better-sqlite3/**"]` —— 原生 `.node` 不能进 asar，否则加载失败；
- `npmRebuild: false` —— **刻意关闭**。electron-builder 自带的 rebuild 对 better-sqlite3 是「假成功」，依赖我们自己的 `npm run rebuild`；
- `files` 排除 `public/models`、`dist/models`、`*.ts`、`*.tsx`、`*.map`；
- `dist/live2dcubismcore.min.js` 默认随包（来自 `public/`）；若你的许可不允许分发，请删除该文件，改由用户放到 `%APPDATA%\AI 管家\`。

生产环境加载走自定义协议 `app://local/index.html`（而不是 `file://`）：Chromium 对 `file://` 下的 ES module 有 CORS 限制，直接白屏；`app://` 是 standard + secure scheme，有真实 origin、相对路径与 `fetch` 都正常。

---

## 数据与配置存放位置

| 内容 | 路径 | 是否加密 |
| --- | --- | --- |
| 对话配置（API Key、模型、人设） | 渲染进程 localStorage | ❌ 明文（本机） |
| 背景/粒子/天气配置 | 渲染进程 localStorage | ❌ 明文（本机） |
| MQTT/SMTP 凭据 | `%APPDATA%\AI 管家\*-config.json` | ✅ safeStorage |
| 记账 / 日程数据库 | `%APPDATA%\AI 管家\butler.db` | ❌ 明文 SQLite |
| 用户模型 | `%APPDATA%\AI 管家\models\` | — |
| 背景媒体授权白名单 | `%APPDATA%\AI 管家\media-allowlist.json` | — |
| Cubism Core 覆盖 | `%APPDATA%\AI 管家\live2dcubismcore.min.js` | — |

> `safeStorage` 在 Windows 上走 DPAPI，**绑定当前用户账户**：把配置文件拷到另一台机器或另一个 Windows 用户下将无法解密（这是设计，不是 bug）。换机需要重新填写凭据。

> **API Key 的边界**：它在渲染进程 localStorage 中，不是 safeStorage 加密；任何能执行渲染进程代码的漏洞都可能读到它。项目通过 CSP、`nodeIntegration: false`、`contextIsolation: true`、禁止导航与新窗口降低风险，但请勿把整个 `%APPDATA%` 或浏览器 profile 分享给他人。

---

## 安全设计

| 项 | 取值 | 原因 |
| --- | --- | --- |
| `nodeIntegration` | `false` | 渲染进程禁止碰 Node |
| `contextIsolation` | `true` | 隔离 preload 与页面上下文 |
| `sandbox` | `true` | preload 只能 `require('electron')` |
| `webviewTag` | `false` | 不需要嵌套网页 |
| 预加载 API | 白名单方法 | 全部走 `invoke`，preload 内做运行时校验 |
| 凭据 | 仅主进程 | MQTT/SMTP 密码永不进渲染进程，读回只有 `***` |
| 磁盘凭据 | `safeStorage` 加密 | Windows DPAPI 绑定当前用户 |
| 导航 | `setWindowOpenHandler` + `will-navigate` | 防劫持跳转 |
| 协议 | `app://` + 路径逃逸检查 | 防止 `../` 读到任意文件 |
| 模型导入 | ZIP 路径校验 + 清单引用锁根 | 防 Zip Slip / 读取包外任意文件 |
| 网络 | 天气/API 都在明确边界内，带超时 | 不让外部服务拖死 UI |
| CSP | `script-src 'self'`（无 `unsafe-eval`） | PixiJS 通过 `@pixi/unsafe-eval` 适配 |

---

## 实机验收清单

### A. 从零构建

```powershell
cd ai-butler
node -v                  # 必须 >= 22.12
npm install
npm run rebuild          # 必须；确认 better-sqlite3 针对 Electron 编译
npm run typecheck
npm run dist             # 内部会再跑 build
```

如 `npm install` 跳过了 electron 的 postinstall：

```powershell
node node_modules/electron/install.js
npm run rebuild
```

安装包在 `release/` 下。Windows 会提示「未知发布者」，选择「仍要运行」。

### B. 安装后逐项测试

1. **模型**
   - 打开「设置 → 视觉与模型 → 模型库」；
   - 点「一键导入模型包（.zip / .rar）」，选择模型压缩包；
   - 确认提示「已导入…贴图 / 动作 / 表情」；
   - 下拉选中新模型，模型应加载；
   - 动作/表情映射下拉应出现真实名称，点「测试播放」确认。
   - 也可以直接把模型放到 `%APPDATA%\AI 管家\models\`。

2. **Cubism Core**
   - 若左侧提示缺 Core，把 `live2dcubismcore.min.js` 放到 `%APPDATA%\AI 管家\`；
   - 重启应用；确认画布不再红框；
   - 当前仓库的 5-r.4 Core 已实测可渲染。

3. **AI**
   - 设置 → AI 引擎，填 baseUrl / API Key / 模型名；
   - 输入「你好」发送，确认流式文字与动作/表情生效；
   - 检查对话历史、JSON 协议、错误提示。

4. **背景**
   - 设置 → 背景类型选图片/视频；
   - 粘贴网络 URL，或点「选择本地背景」选本地文件；
   - 确认背景切换、视频循环、清空恢复渐变。

5. **粒子**
   - 类型选樱花/星尘/雨丝/雪花；
   - 拖动密度 40 → 120、速度 1.0 → 2.0，画面应实时变化且**不闪烁/不白屏**；
   - 图层切「前景层」，粒子应盖在模型上但**不遮挡右侧输入区**；
   - 类型切「无」，粒子清空；
   - 静置 5 分钟（或临时改小 `IDLE_THRESHOLD_SECONDS`）确认休眠暂停、动鼠标恢复。

6. **天气**
   - 设置 → 环境感知，确认自动同步开启、城市正确；
   - 点「立即刷新」，应显示「当前天气：…，…℃」；
   - 手动把粒子类型改成星尘；等待天气变化/点刷新，应弹「天气变化」Toast；
   - 点「切换」确认粒子被替换；点「保持当前」确认保留手动类型；
   - 对 AI 说「今天天气怎么样」，确认回答结合天气。

7. **语音**
   - 点输入框左侧麦克风，允许权限；
   - 说「今天天气怎么样」，状态应依次进入「正在聆听… → 正在思考… → 正在播报…」；
   - 播报时说「等一下」，应立即停声、停止流式输出并回到聆听；
   - 按 `Esc` 或点「打断」按钮同样生效；
   - 关闭麦克风，确认按钮变回未开启状态；
   - 在 Windows 设置 → 隐私 → 麦克风中撤销权限，重开语音，应看到明确错误提示。

8. **MQTT（可选）**
   - 设置 → 外部服务，填 Broker 与凭据，保存并连接；
   - ESP32 订阅 `home/light/set`；
   - 对管家说「把灯打开」，聊天出现「📡 已发送硬件指令」。

9. **SMTP（可选）**
   - 填 SMTP 配置，点「发送测试邮件」；
   - 成功后让 AI 发一封简报。

10. **持久化与退出**
    - 重启应用，确认主题色、分栏、背景、粒子、天气、模型路径仍在；
    - 关闭语音后退出，确认进程中没有残留麦克风占用；
    - 卸载时如保留 AppData，模型与配置不会被删除（`deleteAppDataOnUninstall: false`）。

### C. 常见问题与应对

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 语音按钮报「离线语音运行时未加载」 | preload 注入失败 / SDK 未装上 | 确认 `@runanywhere/electron(-sherpa)` 已安装，重启应用；看主进程日志 |
| 语音按钮报「还没有找到语音模型」 | 模型没下载或没放对位置 | 按提示路径解压 Whisper 模型；点「打开语音模型文件夹」直达目录 |
| 加载模型报 `Model path does not exist` | 模型路径含中文（原生库用窄字符） | 把模型放到纯 ASCII 目录；应用优先自动选 `%ProgramData%\ai-butler\voice` |
| 加载流式 zipformer 时应用崩溃 | 本 SDK 只带离线识别器 | 换 Whisper / Paraformer 离线模型（文件名无 `joiner`） |
| 说了一句话没反应 | 音量太低 / 静音阈值太短 | 提高麦克风音量；把 `voiceModel.silenceMs` 调到 900~1200 |
| 识别出来是乱句 | Whisper tiny 精度不足 | 换 `sherpa-onnx-whisper-small`（或更大型号） |
| 麦克风权限被拒绝 | Windows 隐私设置或应用权限 | 设置 → 隐私 → 麦克风，允许桌面应用；重启应用 |
| 没有声音 / 音色不对 | 系统未安装中文语音包 | Windows 设置 → 时间和语言 → 语音，安装中文语音；TTS 会自动回退 |
| 说话时 AI 自己停 | 扬声器回声被识别为插嘴 | 戴耳机；或把 `BARGE_IN_GRACE_MS` 调大 |
| 天气一直「离线兜底」 | wttr.in 被墙/超时/返回 500 | 换网络/代理；点「立即刷新」；不影响对话 |
| 模型导入失败 | 包损坏、缺贴图、MOC3 头不对、RAR 不受支持 | 用 ZIP 重试；确认包内有 model3.json 与 moc3；看提示 |
| 模型不显示 | Core 缺失/版本不兼容/路径错 | 放对 Core；看左侧错误；检查模型路径 |
| 粒子不动 | 窗口被完全遮挡/最小化，rAF 被节流 | 把窗口切到前台；这是 Chromium 行为 |
| 打包后启动崩 | better-sqlite3 未重建 / 未 asarUnpack | 重新 `npm run rebuild` 后 `npm run dist` |
| `npm run dev` 秒退 | `ELECTRON_RUN_AS_NODE=1` | `Remove-Item Env:ELECTRON_RUN_AS_NODE` |
| 构建警告 `Unknown input options: platform` | `vite-plugin-electron` 内部字段 | 可忽略，不影响产物 |

---

## 目录结构

```text
ai-butler/
├── electron/
│   ├── main.ts              # 窗口、生命周期、空闲检测、IPC/协议注册
│   ├── preload.ts           # contextBridge 白名单（唯一信任边界）
│   ├── ipc.ts               # ipcMain 处理器 + 运行时参数校验
│   ├── appProtocol.ts       # app:// 协议（双根目录 + 路径逃逸防护）
│   ├── secureStore.ts       # safeStorage 加密信封
│   ├── mqttService.ts       # MQTT 连接/重连/状态广播
│   ├── mailer.ts            # SMTP 发信
│   ├── db.ts                # better-sqlite3（expenses / tasks）
│   ├── weatherService.ts    # wttr.in + 8s 超时 + 兜底
│   ├── modelLibrary.ts      # 模型扫描/描述/导入
│   ├── modelNormalizer.ts   # 模型包净化
│   ├── zip.ts               # 零依赖 ZIP 读取器
│   └── archive.ts           # ZIP/RAR 解压入口
├── shared/
│   └── ipc.ts               # 三进程共享的 IPC 契约（仅类型与常量）
├── src/
│   ├── components/
│   │   ├── Live2DCanvas.tsx        # PixiJS + Live2D + 嘴型覆写
│   │   ├── ParticleOverlay.tsx     # Canvas 粒子运行时
│   │   ├── ChatArea.tsx            # 对话/输入/语音状态条
│   │   ├── SettingsPanel.tsx       # 四 Tab 设置抽屉
│   │   ├── EnvironmentSection.tsx  # 天气
│   │   ├── ModelMappingSection.tsx # 模型库/映射
│   │   ├── ServicesSection.tsx     # MQTT + SMTP
│   │   └── WeatherSuggestionToast.tsx
│   ├── core/
│   │   ├── aiService.ts            # SSE/JSON/AbortSignal
│   │   ├── actionRouter.ts         # 意图派发
│   │   ├── ttsService.ts           # TTS 队列 + 口型
│   │   ├── useVoiceEngine.ts       # 引擎调度：离线/在线 → 统一 API
│   │   ├── useVoiceSession.ts      # 离线 STT 会话（麦克风→VAD→Sherpa）
│   │   ├── useWebSpeech.ts         # 在线 STT（SpeechRecognition 封装）
│   │   ├── micLease.ts             # 麦克风所有权仲裁（切换引擎时强制释放）
│   │   ├── voice.types.ts          # 统一类型出口
│   │   ├── voiceActivity.ts        # 本地 VAD（自适应噪声底 + 双门限）
│   │   ├── micCapture.ts           # getUserMedia → 16 kHz 单声道
│   │   ├── voiceModel.ts           # 模型目录约定 / 推荐模型 / 注册加载
│   │   ├── weatherState.ts         # 天气→粒子/Prompt
│   │   ├── voiceService.ts         # 音频口型算法
│   │   └── sleepState.ts           # 休眠状态机
│   ├── hooks/useWeather.ts         # 天气轮询
│   ├── store/useAppStore.ts        # Zustand + persist v2
│   ├── types/                      # electronAPI / playLive2D / runanywhere
│   └── App.tsx                     # 左右分栏与图层
├── scripts/rebuild-native.cjs      # 原生模块重建（防假成功）
├── electron-builder.json
├── vite.config.ts
└── package.json
```

---

## 已知限制

1. **安装包未签名** —— Windows SmartScreen 会提示「未知发布者」，需要付费代码签名证书才能消除。
2. **不内置 Live2D 模型** —— 受版权与许可约束，需用户导入或放入 AppData；Cubism Core 是否需要随包分发由你根据许可决定。
3. **语音：TTS 仍依赖系统语音包，在线 STT 基本不可用** —— 离线识别走 Sherpa-ONNX（本地推理，
   不联网）；在线识别（Web Speech）在本 Electron 构建里 `start()` 后立刻返回 `network`
   （构建不带 Google 语音服务），因此默认走离线，在线只作为可选项保留；
   TTS 仍是 Web Speech 的 `speechSynthesis`，需要系统安装中文语音。
   另外原生库只认纯 ASCII 路径，语音模型因此固定落在 `%ProgramData%\ai-butler\voice`（见上文）。
4. **wttr.in 是外部服务** —— 国内网络可能不稳定；失败会走兜底，不影响对话与粒子。
5. **文本模式没有独立停止按钮** —— 语音模式可用 Esc/插嘴打断；纯文本流式回复仍要等它结束。
6. **对话上下文无上限** —— 每次请求发送完整历史，超长对话会触及模型上下文窗口。
7. **记账/日程只有基础 CRUD** —— 没有分类统计与列表页。
8. **粒子在窗口完全遮挡时会暂停** —— Chromium 的后台节流，恢复可见即继续。
9. **仅 Windows** —— 当前构建与打包目标只有 Windows NSIS。
10. **安装包使用 Electron 默认图标** —— 尚未放置 `build/icon.ico`；可在 `electron-builder.json` 配置 `win.icon` 后重新打包。

---

## 排错 FAQ

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `npm run dev` 没有窗口、进程秒退 | `ELECTRON_RUN_AS_NODE=1` | `Remove-Item Env:ELECTRON_RUN_AS_NODE` |
| 左侧红框「模型清单加载失败：HTTP 404」 | 模型没放对位置 | 检查 `<userData>/models/` 或 `public/models/` |
| 左侧红框「缺少 Live2D Cubism 4 运行时」 | 缺 Core | 放到 `public/`（开发）或 `%APPDATA%\AI 管家\`（打包版） |
| 左侧红框「Cubism Core 与渲染器不兼容」 | Core 缺少 `renderOrders` API | 换完整的 Cubism 4/5 Core；看启动日志版本 |
| `NODE_MODULE_VERSION` 不匹配 | 原生模块没重建 | `npm run rebuild` |
| 打包后启动即崩、日志提 better-sqlite3 | 未重建，或 asar 未解包 | 重新 `npm run rebuild` 后 `npm run dist` |
| 白屏（生产） | 协议/资源路径问题 | 看主进程 `[main] 页面加载失败` 与 `[appProtocol]` |
| 发消息得到 `⚠️ 还没有配置 API Key` | 未填 Key | 设置 → AI 引擎 |
| 邮件失败「密码为空」 | 保存时密码框是 `***` 且此前未存过 | 重新输入授权码保存 |
| MQTT 状态一直「未启用」 | Broker 地址为空 | 填地址后点「保存并连接」 |
| 天气请求一直失败 | wttr.in 不可达/超时 | 换网络；看主进程 `[weather]` warn；不影响其它功能 |
| 语音识别无反应 | 麦克风权限/网络/环境不支持 | 检查权限；放行 HTTPS；看 UI 错误提示 |
| 打断后模型嘴一直张着 | TTS 被打断但口型未复位 | 已在 `ttsService.stop()` 内归零；若仍出现，检查是否被其它口型源覆盖 |
| 构建警告 `Unknown input options: platform` | `vite-plugin-electron` 内部字段 | 可忽略，不影响产物 |

---

## 开发进度

| 阶段 | Sprint | 状态 |
| --- | --- | --- |
| 一、环境与框架 | 1.1 – 1.5 | ✅ |
| 二、UI 与全局状态 | 2.1 – 2.3 | ✅ |
| 三、Live2D 视觉 | 3.1 – 3.4 | ✅ |
| 四、AI 大脑与流式解析 | 4.1 – 4.4 | ✅ |
| 五、动作路由与设置中心 | 5.1 – 5.3 | ✅ |
| 六、外设与主进程服务 | 6.1 – 6.3 | ✅ |
| 七、节能与打包 | 7.1 – 7.3 | ✅ |
| 八、动态背景与粒子雏形 | 8 | ✅ |
| 九、模型一键导入与动作映射 | 9 | ✅ |
| 十、天气联动 | 10 | ✅ |
| 十一、语音实时对话与 Barge-in | 11 | ✅ |
| 十二、粒子配置面板、口型与收尾 | 12 | ✅ |

---

## License

私有项目，未授权分发。Live2D 模型与 Cubism Core 遵循其各自的官方许可。
