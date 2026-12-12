# Contributing to AI 管家 · Aether Butler

Thanks for being here. This project is a **local-first Windows desktop app**, which means
the bar is a bit different from a web app: a careless `import` can crash the main process, a
missing native rebuild can make the app white-screen, and a second microphone consumer can
make the voice pipeline fight itself. Read this before you open a PR.

- [Ways to contribute](#ways-to-contribute)
- [1. Code standards — Zustand + strict TypeScript](#1-code-standards--zustand--strict-typescript)
- [2. Electron security rules](#2-electron-security-rules)
- [3. Pull request flow](#3-pull-request-flow)
- [Testing checklist](#testing-checklist)
- [Commit messages](#commit-messages)
- [What not to commit](#what-not-to-commit)

---

## Ways to contribute

- 🐛 **Bug reports** — use the issue template, include the app version, Windows build and the
  console output. “It doesn't work” costs a full round-trip.
- 💡 **Feature ideas** — open a feature request first; for anything touching IPC, storage
  layout or the AI protocol, discuss the design in the issue before writing code.
- 🧩 **Code** — `good first issue` labels are real. Small, focused PRs get merged faster than
  rewrites.
- 🌍 **Docs / i18n** — the engineering notes are Chinese; an English translation pass is
  very welcome.

---

## 1. Code standards — Zustand + strict TypeScript

### TypeScript

`tsconfig.json` runs with `strict`, `noUnusedLocals`, `noUnusedParameters`,
`noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`.
Your PR must pass `npm run typecheck` for **both** projects (`tsconfig.json` and
`tsconfig.node.json` — the latter covers `electron/` and `shared/`).

**No `any`.** Not in application code, not in “temporary” helpers, not in tests.

```ts
// ❌ rejected
function handle(raw: any) { return raw.data }

// ✅ do this instead
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function handle(raw: unknown) {
  if (!isRecord(raw)) return null
  const data = raw['data']
  return typeof data === 'string' ? data : null
}
```

- `unknown` + narrowing at every boundary (IPC payloads, `localStorage`, `JSON.parse`,
  `postMessage`, fetch bodies). Types are compile-time only; the runtime is hostile.
- **`import type` is mandatory** for type-only imports (`verbatimModuleSyntax` enforces it):

  ```ts
  import { useState } from 'react'
  import type { ReactElement } from 'react'
  import type { ButlerApi } from '../shared/ipc'
  ```

- Prefer `satisfies` over `as` when you want checking *and* inference:

  ```ts
  const api = { … } satisfies ButlerApi
  ```

- Exported functions get explicit return types. `const enum` is not allowed (isolatedModules).
- Discriminated unions for state machines (`{ ok: true } | { ok: false, error: string }`), not
  optional-field soup.
- Comments: Chinese is fine and is the house style for domain reasoning; **public API**
  comments (`shared/ipc.ts`, hooks' exported types) should be English-friendly.
- The repo has no ESLint/Prettier gate yet — match the surrounding file (2-space indent, no
  semicolons, single quotes, ~100 col).

### Zustand

One store: `src/store/useAppStore.ts`. Keep it that way.

1. **Persist only configuration.** Transient state (current voice phase, open panels, toasts)
   must stay out of `partialize`. If you add a persisted slice, add it to
   `PersistedAppState` + `partialize` + `merge`, all three.
2. **Re-validate on rehydrate.** Every persisted field goes through a `pick*/merge*` helper
   that type-checks and clamps it. Never trust `localStorage`:

   ```ts
   // the pattern to copy
   function mergeVoiceModel(persisted: unknown): VoiceModelConfig {
     if (!isRecord(persisted)) return { ...DEFAULT_VOICE_MODEL }
     const rawId = persisted['modelId']
     const modelId = typeof rawId === 'string' && SAFE_ID.test(rawId) ? rawId : DEFAULT_VOICE_MODEL.modelId
     return { modelId, /* … */ }
   }
   ```

3. **Select narrowly.** Subscribe to the smallest slice; never select the whole store in a
   component that re-renders on every keystroke.
4. **Actions live in the store, side effects live in hooks/components.** `updateVoice(...)`
   mutates; the hook that owns the mic reacts.
5. **Never mutate state in place** — always `set((state) => ({ slice: { ...state.slice, ...payload } }))`.

### React

- Hooks rules, no conditional hooks. Callbacks that change identity every render go into a
  `ref` if a long-lived effect needs them (`callbacksRef.current = options` is the pattern
  used by both voice engines).
- Dumb components stay dumb: `ChatArea` renders props, it does not fetch.
- Anything that owns a device (mic, audio context, SQLite handle, MQTT client) **must** have
  a cleanup path that runs on unmount and on config change.

---

## 2. Electron security rules

These are non-negotiable. A PR that weakens them will be rejected.

1. **`contextIsolation` stays `true`.** Always. Page code never touches Node.

2. **`nodeIntegration` stays `false`** and `webviewTag` stays `false`.

3. **`sandbox` is `false` on purpose** — `electron/preload.ts` requires
   `@runanywhere/electron/preload`, which pulls in `node:fs`/`node:path`. Sandboxing a preload
   that requires Node modules fails with `Cannot find module 'fs'`. If you can remove that
   dependency, turning `sandbox` back on is a very welcome PR — otherwise **do not “fix” it**.

4. **No raw `ipcRenderer` in the renderer.** Everything goes through the whitelisted
   `window.electronAPI` built in `electron/preload.ts`:

   ```ts
   contextBridge.exposeInMainWorld('electronAPI', api satisfies ButlerApi)
   ```

5. **Validate twice.** The preload validates what the page passes in; the main handler
   validates again and never trusts the sender:

   ```ts
   ipcMain.handle(IPC_CHANNELS.openExternal, async (_event, raw: unknown) => {
     if (typeof raw !== 'string') return false
     const parsed = new URL(raw)                    // throws → reject
     if (parsed.protocol !== 'https:') return false // no file:, no javascript:
     if (!ALLOWED_HOSTS.has(parsed.hostname)) return false
     await shell.openExternal(parsed.toString())
     return true
   })
   ```

6. **Navigation is denied.** `will-navigate` and `setWindowOpenHandler` block everything.
   To open a link, add the host to the `openExternal` allow-list — do not relax navigation.

7. **Credentials stay in the main process** (`safeStorage` / DPAPI). Never round-trip a
   password or API key to the renderer, never write it to `localStorage`.
8. **New IPC channel = new contract.** Add the channel + payload types to `shared/ipc.ts`
   (types only, no Node imports there), implement in preload **and** main, and add the
   handler to the whitelist narrative in the PR description.

---

## 3. Pull request flow

1. **Search first** — existing issue / PR / discussion.
2. **Open an issue for anything non-trivial** (new dependency, IPC change, storage format,
   AI protocol). Design feedback up front is cheaper for everyone.
3. **Fork & branch** off `main`:

   ```bash
   git checkout -b feat/voice-model-manager      # feat/ fix/ docs/ refactor/ chore/
   ```

4. **Install and get a green baseline before you change anything**:

   ```bash
   npm install
   npm run rebuild          # better-sqlite3 → Electron ABI (needed once per Electron bump)
   npm run dev              # app boots
   npm run typecheck        # green?
   ```

5. **Write the change** following §1 and §2. Keep commits focused; a PR that renames files
   *and* rewrites the voice engine is two PRs.
6. **Verify locally** — `npm run typecheck && npm run build` must both pass, plus the manual
   checklist below for anything touching the app shell.
7. **Open the PR** against `main` with:
   - what & why (link the issue),
   - how you tested it (commands + what you observed),
   - screenshots/GIF for UI changes,
   - the security checklist ticked in the PR template,
   - and **no unrelated formatting noise** in the diff.

8. **Review** — one maintainer approval; CI (once enabled) must be green. We squash-merge,
   so the PR title becomes the commit subject: use a Conventional Commit style title
   (`fix(voice): release mic when switching engines`).

9. **After merge** — delete your branch. If your change alters setup steps, update
   `README.md` in the same PR (docs are not a follow-up).

---

## Testing checklist

Automated tests are on the roadmap; until then, a human checklist is what protects `main`.
For anything touching the shell, storage, IPC or voice, confirm:

- [ ] `npm run typecheck` and `npm run build` pass.
- [ ] App boots with a fresh profile (`%APPDATA%\AI 管家` renamed away) and with an existing one.
- [ ] Settings changes survive an app restart (persist + merge path).
- [ ] **Offline voice**: mic on → speak → text appears → auto-sent → TTS replies → mic is
      released when you toggle voice off (watch Windows' mic indicator go out).
- [ ] **Voice without a model**: clear guidance with the absolute path, no crash, no white screen.
- [ ] **Engine switch while listening**: switch offline ↔ online a few times; no leaked mic,
      no stuck “listening” state.
- [ ] **Online voice failure**: a `network` error surfaces a readable message and turns voice
      off (does not hang).
- [ ] Live2D model import (`.zip`) still works; no path traversal in extracted names.
- [ ] No new `any`, no new `require` in renderer code, no new IPC without validation.

## Commit messages

Conventional Commits, imperative mood, English subject, body explains *why*:

```text
feat(voice): add switchable offline/online STT engines

The Web Speech engine reports `network` in this Electron build, so the
offline Sherpa engine stays the default. Both engines register a mic lease
so a switch can never leave two capture graphs alive.
```

## What not to commit

- `node_modules/`, `dist/`, `dist-electron/`, `release/` — build output.
- **Models**: `public/models/`, `dist/models/`, `*.moc3`, `*.model3.json`, `*.onnx`,
  `*.tar.bz2` (the demo Live2D model is licensed separately; the repo should stay lean).
- `live2dcubismcore.min.js` (proprietary runtime).
- Logs, `.env`, screenshots of your personal `%APPDATA%`, any credential.

A tracked `.gitignore` already covers these; if you think something must be committed as a
test fixture, say so in the PR — a 5 MB binary needs a reason.

---

Questions? Open a discussion or ping us in an issue. Be kind; assume good intent.
