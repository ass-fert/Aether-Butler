# v1.0.0 — Aether Butler: The Living Room Release

```text
    ▄▄▄       ▄▄▄▄▄▄▄▄▄▄▄  ▄▄▄▄▄▄▄▄▄▄▄  ▄▄▄▄▄▄▄▄▄▄▄
   ▐░░░▌     ▐░░░░░░░░░░░▌▐░░░░░░░░░░░▌▐░░░░░░░░░░░▌
   ▐░▌░▌     ▐░█▀▀▀▀▀▀▀█░▌▐░█▀▀▀▀▀▀▀█░▌▐░█▀▀▀▀▀▀▀▀▀
   ▐░▌▐░▌    ▐░▌       ▐░▌▐░▌       ▐░▌▐░▌
   ▐░▌ ▐░▌   ▐░█▄▄▄▄▄▄▄█░▌▐░█▄▄▄▄▄▄▄█░▌▐░█▄▄▄▄▄▄▄▄▄
   ▐░▌  ▐░▌  ▐░░░░░░░░░░░▌▐░░░░░░░░░░░▌▐░░░░░░░░░░░▌
   ▐░▌   ▐░▌ ▐░█▀▀▀▀▀▀▀█░▌▐░█▀▀▀▀▀▀▀█░▌ ▀▀▀▀▀▀▀▀▀█░▌
   ▐░▌    ▐░▌▐░▌       ▐░▌▐░▌       ▐░▌          ▐░▌
   ▐░▌     ▐░▌▐░▌       ▐░▌▐░▌       ▐░▌ ▄▄▄▄▄▄▄▄▄█░▌
   ▐░▌      ▐░▌▐░▌       ▐░▌▐░▌       ▐░▌▐░░░░░░░░░░░▌
    ▀        ▀  ▀         ▀  ▀         ▀  ▀▀▀▀▀▀▀▀▀▀▀
                    v1.0.0  ·  2026
```

> 从「一个会说话的 Live2D 窗口」到「住在桌面上的本地 AI 管家」。
> v1.0.0 是第一次把身体、声音、记忆、插件、手机遥控和可维护的架构同时装进一个安装包。

---

## 🚀 Highlights

| 能力 | 状态 | 一句话 |
|---|---|---|
| Live2D 桌面舞台 | ✅ | 动作、表情、点触、视线、口型同步，不是壁纸 |
| 双引擎语音 | ✅ | Sherpa-ONNX 离线 STT + Web Speech 在线备份，VAD 开口即打断 |
| 本地 RAG 记忆 | ✅ | Worker + `@xenova/transformers` + `voy-search`，聊天记录不出本机 |
| 插件系统 | ✅ | 三个生命周期 Hook，受限 `vm` 上下文，`emit()` 事件总线 |
| 手机遥控 | ✅ | Express + `ws` + 二维码，Token 403 防线，聊天 / 媒体 / 动作 |
| 多角色 | ✅ | 模型、头像、人设、TTS 音色，一键切换 |
| 系统感知 | ✅ | SMTC 媒体、BPM 律动、MediaPipe 手势、摄像头视线、休眠 |
| v1.0 架构 | ✅ | `App.tsx` 从约 1,480 行降到约 470 行，三条业务 Hook 解耦 |

---

## 🧬 从 v0 到 v1.0：七个里程碑

### v0.1 — The Shell

- Electron 45 + React 18 + Vite 6 + TypeScript strict，无边框透明窗口。
- Live2D Cubism 4 渲染、拖拽热区、左右分栏、毛玻璃聊天面板。
- 流式 LLM 对话：`{text, motion, expression, action}` 冻结 JSON 协议。

### v0.2 — The Body

- 3D 渲染模式（three + `@pixiv/three-vrm`）与 Live2D 双舞台。
- 天气 → 四类粒子（樱花 / 星尘 / 雨 / 雪），手动锁定不被静默覆盖。
- TTS 波形驱动口型，记账 SQLite（WAL）+ Recharts 图表。
- MQTT / SMTP 副作用，凭据只留在主进程，DPAPI `safeStorage` 加密。

### v0.3 — The Voice

- Sherpa-ONNX 离线识别跑在 utility process；Web Speech 可切换。
- 本地 VAD 断句 + Barge-in：开口即可打断播报。
- `micLease` 麦克风所有权锁，两个引擎永不抢麦。
- 语音错误分类、模型体检、一键打开模型目录。

### v0.4 — The Senses

- Windows SMTC 媒体感知与播放控制。
- 麦克风 / BPM 律动，身体跟着音乐动。
- MediaPipe GestureRecognizer：👍 / ✋ / ✌️ 映射动作 + 2.4s 提示。
- 摄像头视线跟随、无操作休眠、主动问候心跳。

### v0.5 — The Mind

- 本地 RAG：对话 / 笔记向量化、top-3 记忆注入 Prompt。
- 记忆索引落盘，启动空闲时初始化，失败降级不阻塞聊天。
- 主动问候冷却、最近交互时间持久化、跨重启不刷屏。

### v0.6 — The Ecosystem

- 用户插件目录：`userData/plugins/*.js|cjs`。
- `onUserInput` / `onAIResponse` / `onActionTriggered`，8 秒超时、单插件隔离。
- 插件 `api.emit()` → 渲染进程事件总线；设置面板可重载 / 打开目录。
- 多角色档案：模型、头像、System Prompt、TTS 音色独立持久化。
- 局域网手机伴侣：二维码、6 位 Token、端口回退、HTTP/WS 退出清理。

### v1.0 — The Architecture

- `useChatPipeline`：消息、生成状态、流式解析、TTS、插件、RAG、记忆。
- `useSystemIntegration`：IPC、休眠、心跳、LAN、摄像头、手势、焦点。
- `useMediaPlayback`：媒体订阅、控制、乐观更新；在 `MediaControlBar` 内部消费，避免 1Hz 媒体轮询重渲染整个 App。
- `App.tsx` 只保留布局、懒加载、Toast 和纯 UI 状态。
- `package.json` 版本锁定 `1.0.0`，typecheck / build / pack 全部通过。

---

## 🔐 Security Notes

- `contextIsolation: true`、`nodeIntegration: false`、无 `<webview>`。
- 所有 IPC 在 **preload 与 main 双侧**校验；外部链接走域名白名单。
- 插件运行在 `vm` 上下文，禁用 `codeGeneration`，不注入 `require` / `process` / `fs`。
  **`vm` 不是硬安全边界**：只安装你信任的本地脚本。
- 手机遥控默认关闭；WebSocket 握手前比较 6 位 Token，错误直接 `403`；
  服务器只绑定局域网，退出应用时释放 HTTP / WS / 端口。
- 无遥测；聊天记录、记忆索引、凭据均留在本机。

---

## 📦 Install

1. 下载 `ai-butler-setup-1.0.0.exe`。
2. 按向导安装（支持自定义目录，创建桌面 / 开始菜单快捷方式）。
3. 首次启动填入 API Base URL / Key / 模型名。
4. 可选：设置 → 视觉与模型 → 导入 Live2D `.zip`。
5. 可选：设置 → 语音识别 → 按 README 放置 Sherpa-ONNX 模型。

> 升级安装不会删除 `%APPDATA%\AI 管家` 下的角色、记忆、插件与设置。

---

## ✅ Verification

```text
npm run typecheck   ✔ renderer + main/preload
npm run build       ✔ Vite production bundles
npm run pack        ✔ electron-builder unpacked app
```

回归验证：

- 文本聊天 → 流式 → AI 回复 → TTS / 动作 / 插件钩子。
- 手机 WebSocket 聊天 → 电脑端完整对话流水线 → `ai_reply` 回传手机。
- 错误 Token → HTTP 403；端口 8080 占用 → 自动 8081；退出 → 端口释放。
- 多角色添加 / 切换 / 删除，Prompt 与模型同步。
- 插件加载 / 拦截 / 动作 / `emit()` 广播。

### Fixed in v1.0.0

- 极短输入（「行」「在吗」「嗯」）触发的空回复不再抛
  `[aiService] AI 没有返回任何内容`。服务层现在同时兜底两种模型行为：
  整条 SSE 为空，以及返回 `{"text":"","action":{"type":"none"}}`；
  两者都会得到一句可播报的「收到，主人。」，TTS / 记忆 / LAN 回传链路继续执行。

### Finance control center

- 新增总预算 / 分类预算、KPI 预算进度、饼图渐变色盘与底部图例、趋势图预算红线、深色毛玻璃 Tooltip。
- 新增攒钱目标：设定目标、+50/+100 快捷存入、目标达成撒花与 Happy 动作。
- AI 新增 `create_saving_goal` / `deposit_saving` 动作；对话前注入当前预算与攒钱目标，
  超支时触发 Surprised/Sad + 语音警告。

---

## ⚠️ Known Limitations

- 离线 TTS 尚未接入，仍依赖系统 `speechSynthesis` 音色。
- Sherpa-ONNX 模型需手动下载；原生库只认纯 ASCII 路径。
- 手机遥控是局域网 HTTP/WS，不适合公共 Wi-Fi 长期开启。
- Windows 安装包未签名，SmartScreen 可能提示「未知发布者」。
- Linux / macOS 尚未提供安装包。

---

## 🙏 Credits

Live2D Cubism SDK · PixiJS · three.js / three-vrm · Sherpa-ONNX · MediaPipe ·
`@xenova/transformers` · voy-search · Electron · React · Vite · Zustand ·
Express · ws · qrcode

> 「主人，我已经准备好了。」
