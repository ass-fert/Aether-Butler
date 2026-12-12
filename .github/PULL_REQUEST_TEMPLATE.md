## What & why

<!--
One paragraph: what changes, and what problem it solves.
Link the issue: Closes #123
-->

## How it was tested

<!--
Commands you ran and what you observed. "It builds" is not a test for anything that
owns a device, a native module or IPC.
-->

```bash
npm run typecheck
npm run build
```

- [ ] Ran the app (`npm run dev`) and manually exercised the change
- [ ] Ran `npm run pack` (only if packaging / native / asar config changed)

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactor (no behaviour change)
- [ ] Docs / tooling
- [ ] Chore / dependency bump

## Security checklist (required for shell / IPC / storage changes)

- [ ] `contextIsolation` is still `true`, `nodeIntegration` still `false`
- [ ] No new raw `ipcRenderer` usage in the renderer — went through `window.electronAPI`
- [ ] New/changed IPC channels are typed in `shared/ipc.ts` **and** validated in both preload and main
- [ ] No credential, API key or token is sent to the renderer or written to `localStorage`
- [ ] External URLs go through the `openExternal` allow-list (no relaxed navigation)
- [ ] Untrusted persisted state still passes through a `merge*` validator

## Quality checklist

- [ ] No `any`; type-only imports use `import type`
- [ ] `npm run typecheck` passes for both TS projects
- [ ] Public hooks/types have comments; domain reasoning is documented
- [ ] Docs updated in this PR if setup/steps changed (`README.md` / `CONTRIBUTING.md`)
- [ ] Diff contains no unrelated reformatting, no build output, no models

## Screenshots / recordings

<!-- For UI changes: before / after. Delete this section otherwise. -->
