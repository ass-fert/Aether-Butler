---
name: Bug report
about: Something is broken — help us reproduce it
title: '[Bug] '
labels: bug
assignees: ''
---

<!--
Before you file:
1. Search open/closed issues — the answer may already be there.
2. Make sure you are on the latest commit of `main` (or say which version you run).
3. NEVER paste API keys, SMTP passwords, MQTT credentials or your whole AppData folder.
-->

## Summary

<!-- One or two sentences. What is broken? -->

## Environment

| | |
|---|---|
| AI 管家 version / commit | <!-- e.g. v0.1.0 or 4f2a1c9 --> |
| Windows version | <!-- Win + R → winver, e.g. Windows 11 23H2 (22631.4460) --> |
| Node.js (`node -v`) | |
| Install type | <!-- dev (`npm run dev`) / `npm run pack` / NSIS installer --> |
| STT engine in use | <!-- Settings → 语音识别: Offline (Sherpa-ONNX) / Online Web Speech / N/A --> |
| GPU (only for rendering issues) | |

## Steps to reproduce

1.
2.
3.

**Expected:** <!-- what should happen -->

**Actual:** <!-- what happens instead; screenshots / GIF welcome for UI bugs -->

## Logs

<!--
Renderer: View → Toggle Developer Tools → Console (or DevTools → Console).
Main process: the terminal running `npm run dev`, or the app log if packaged.
Strip any secrets before pasting.
-->

```text
<paste here>
```

## Area

<!-- Tick everything that applies — it routes the issue faster. -->

- [ ] Live2D model / rendering / lip-sync
- [ ] Voice — offline engine (Sherpa-ONNX / VAD / model loading)
- [ ] Voice — online engine (Web Speech / network errors)
- [ ] AI chat / JSON protocol / action routing
- [ ] Environment (weather / particles)
- [ ] MQTT
- [ ] SMTP / email
- [ ] Bookkeeping / charts (SQLite)
- [ ] Settings / persistence
- [ ] Packaging / installer / native modules
- [ ] Docs

## Model & voice state (only if the bug involves STT)

- [ ] The app reported “model not found” / a path — pasted path: `…`
- [ ] Model folder contents (`dir C:\ProgramData\ai-butler\voice\models\sherpa\<model>`): 
- [ ] The mic indicator in Windows stayed on after turning voice off

## Did it work before?

<!-- e.g. “worked at commit abc1234, broke after I pulled main” — this is the most useful line in the report. -->

## Additional context

<!-- Anything else: second monitor / DPI scaling / antivirus / corporate proxy / WSL ... -->
