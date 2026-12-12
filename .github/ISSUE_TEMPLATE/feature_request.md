---
name: Feature request
about: Propose a capability — please describe the problem, not only the solution
title: '[Feature] '
labels: enhancement
assignees: ''
---

## Problem / motivation

<!--
What can't you do today? Describe the situation, not the implementation.
"A butler that can't be woken by voice is useless while I'm cooking; pressing the mic
button with greasy hands is not an option" beats "add a wake word".
-->

## Proposed solution

<!-- What you would like to happen. Rough UI sketches / API shapes are welcome. -->

## Alternatives considered

<!-- Workarounds you tried, and why they are not good enough. -->

## Scope check

<!-- Tick what this would touch — it tells maintainers how big the PR is. -->

- [ ] UI only (renderer component / styles)
- [ ] New Zustand state (persisted? → needs `merge` + migration)
- [ ] New IPC channel (→ `shared/ipc.ts` + preload + main, both sides validated)
- [ ] Main process capability (filesystem / network / native module)
- [ ] New npm dependency (justify size, license, and whether it must run in main)
- [ ] AI JSON protocol change (→ `shared/` contract + `actionRouter` + system prompt)
- [ ] Voice pipeline (mic ownership, VAD, STT engine)
- [ ] Packaging (asar / native prebuilds / installer)

## Which engine/feature area

- [ ] Live2D & expressions
- [ ] Voice / STT (offline, online)
- [ ] TTS / lip-sync
- [ ] AI chat & action routing
- [ ] Environment (weather, particles)
- [ ] MQTT / SMTP
- [ ] Bookkeeping / charts
- [ ] Settings / configuration
- [ ] Developer experience / tooling / docs

## Why this belongs in *this* project

<!--
This app is deliberately local-first, offline-capable and privacy-respecting.
Requests that require sending audio or chat to a third-party service need a strong
argument and must be opt-in.
-->

## Are you willing to work on it?

- [ ] Yes, I can open a PR
- [ ] Yes, with guidance
- [ ] No, just suggesting

## Additional context

<!-- Mockups, links to how other apps solve it, related issues. -->
