# Untitled Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `Mod-n` opens an empty Untitled tab at once; the first save asks where to write it, and from then on it is an ordinary file tab.

**Architecture:** A tab's path becomes `string | null` in `OpenDocument`, `Workspace` and `App`'s `Tab`; every path-keyed feature gets an explicit null case. The first save of a null-path tab runs the existing save dialog, writes with `OpenDocument.saveAs`, then gives the tab its path and reconfigures the editor's `docPath` in place (a `Compartment`), so undo history survives.

**Tech Stack:** TypeScript, CodeMirror 6, Vitest (node, no DOM), Tauri 2 (menu label only).

**Spec:** `docs/superpowers/specs/2026-12-04-untitled-tabs-design.md`

## Global Constraints

- No new dependencies; nothing that slows startup.
- An Untitled tab (path `null`) must never reach a filesystem call (`fileStamp`, `readFile`, `writeFile`, `createFile`).
- Never re-serialize: saving writes the buffer via `rebuild`; an Untitled document starts LF, no BOM.
- Labels: `Untitled`, then `Untitled 2`, `Untitled 3`, … (lowest number not taken by an open Untitled tab, fixed at creation).
- Status copy, exact: `Save this file first to follow relative links.` / `<name> already exists. Replace it?` (buttons `Replace`, `Cancel`) / `<name> is open in another tab.` / `Could not save <label>: <error>` (existing) / `Could not show the save dialog: <error>` (existing).
- Keys the page handles call `preventDefault` (macOS menu accelerator rule); `Mod-n` already does.
- Cross-platform paths: build paths with the helpers in `src/tabs/paths.ts`.

## Review Focus

1. `Mod-s` pressed twice fast on an Untitled tab: one dialog, one file; the second save runs as a normal save of the now-named file. (Task 5 test.)
2. A failed first write (permission error): the tab stays Untitled and dirty, and the next `Mod-s` asks again. (Task 5 test.)
3. Pasted CRLF text in an Untitled tab is written with LF. (Task 5 test.)
4. Toggling frontmatter on and off in an empty Untitled tab leaves it clean, so it still closes without a prompt. (Task 4 test.)
5. Saving an Untitled tab into the open bundle's folder: the tree highlights it right after the save. (Task 5 test.)

---

### Task 1: `OpenDocument` without a path

**Files:**
- Modify: `src/document.ts`
- Test: `src/document.test.ts`

**Interfaces:**
- Produces: `OpenDocument.path: string | null` (getter; no longer `readonly` field), `static OpenDocument.untitled(): OpenDocument`, `OpenDocument.saveAs(path: string, write: Writer): Promise<"saved">`.

- [ ] **Step 1: Write the failing tests** in a `describe("untitled", …)`:
  - `untitled()` has `path === null`, `initialText === ""`, `isDirty() === false`.
  - After tracking an insert of `"x"` it is dirty; after tracking its removal it is clean again.
  - `saveAs("/p/a.md", write)` with text `"# A\nb"` calls `write` once with `"/p/a.md"` and bytes of `"# A\nb"` (no BOM), resolves `"saved"`, then `path === "/p/a.md"` and `isDirty() === false`.
  - `saveAs` on a clean, empty untitled document still writes 0 bytes and sets the path.
  - `saveAs` with a rejecting writer rejects, leaves `path === null` and the document dirty; a later `saveAs` with a working writer writes the full text.
  - `save(write)` after a successful `saveAs` writes to the new path.
- [ ] **Step 2: Run** `pnpm test src/document.test.ts` — expected FAIL (`untitled` is not a function).
- [ ] **Step 3: Implement.** `untitled()` is `new OpenDocument(null, makeBase(""), false)`. `saveAs` queues on `running` exactly like `save` and calls a `saveNow` variant that writes even when clean, writing to the given path and assigning `this.path` only after the write resolves. `save` on a null path throws (callers in `App` never do that; Task 5 routes it to `saveAs`).
- [ ] **Step 4: Run** `pnpm test src/document.test.ts` — PASS. Run `pnpm exec tsc` — expect errors only in `app.ts`/`workspace.ts` about `string | null` (fixed in Tasks 2 and 4); note them, do not fix here.
- [ ] **Step 5: Commit** `feat: untitled documents and saveAs`.

### Task 2: `Workspace` with Untitled tabs

**Files:**
- Modify: `src/tabs/workspace.ts`
- Test: `src/tabs/workspace.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `TabInfo { id: number; path: string | null; untitled?: number }`, `Workspace.nextUntitled(): number`, `find(path: string)` never returns a tab whose `path` is `null`, `label(tab)` → `"Untitled"` when `untitled === 1`, `` `Untitled ${n}` `` otherwise.

- [ ] **Step 1: Write the failing tests:**
  - `nextUntitled()` is `1` on an empty workspace; with Untitled tabs numbered 1 and 2 open it is `3`; after removing tab 1 it is `1` again.
  - `label` of Untitled tabs 1 and 2: `"Untitled"`, `"Untitled 2"`.
  - `find("/a.md")` ignores Untitled tabs; named labels' clash rule ignores Untitled tabs (two Untitled tabs plus `/x/a.md` → `"a.md"`).
- [ ] **Step 2: Run** `pnpm test src/tabs/workspace.test.ts` — FAIL.
- [ ] **Step 3: Implement** in `workspace.ts`; `label` checks `path === null` first, and the clash filter skips null paths.
- [ ] **Step 4: Run** `pnpm test src/tabs/workspace.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat: untitled tabs in the workspace`.

### Task 3: Reconfigurable `docPath` in the editor

**Files:**
- Modify: `src/preview/images.ts`, `src/preview/index.ts` (re-export)
- Test: `src/preview/images.test.ts`

**Interfaces:**
- Produces: `setDocPath(state: EditorState, path: string): TransactionSpec`, exported from `src/preview/images.ts` and `src/preview/index.ts`. The spec reconfigures a module-level `Compartment` that `imageExtensions` wraps around `previewConfig.of(config)`, keeping the current `ImageCache` (`state.facet(previewConfig).images`), and carries `Transaction.addToHistory.of(false)`.

- [ ] **Step 1: Write the failing tests:**
  - A state built with `imageExtensions({ docPath: null, images: null })` and doc `![x](pic.png)`: after `state.update(setDocPath(state, "/d/a.md")).state`, `imageBlocks(next)[0].source` equals `resolveImage("/d/a.md", "pic.png")` and `next.field(imageField)` differs from the old field value.
  - `next.facet(previewConfig).images` is the same object as before.
  - With `history()` added and one typed edit: `undoDepth(next) === 1` after `setDocPath` (no new undo step).
- [ ] **Step 2: Run** `pnpm test src/preview/images.test.ts` — FAIL.
- [ ] **Step 3: Implement.** Wrap the facet in the compartment; add `tr.startState.facet(previewConfig) !== tr.state.facet(previewConfig)` to `imageField`'s rebuild condition.
- [ ] **Step 4: Run** `pnpm test src/preview` — PASS.
- [ ] **Step 5: Commit** `feat: setDocPath reconfigures the preview path`.

### Task 4: `Mod-n` opens an Untitled tab; null-path guards

**Files:**
- Modify: `src/app.ts` (`Tab`, `run("new")`, `newFile` removed, `checkDisk`/`checkTab`, `followLink`, `refresh`, `newTab`/`tabState`), `src/ui/tabbar.ts` (`TabModel.path: string | null`; title `""` when null)
- Test: `src/app.test.ts` (replace `describe("new file")`)

**Interfaces:**
- Consumes: `OpenDocument.untitled()` (Task 1); `Workspace.nextUntitled()`, `TabInfo.untitled` (Task 2).
- Produces: `Tab extends TabInfo` with `path: string | null` and `untitled?: number`; `App` private `newUntitled(): void`. `Host.pickNewFile` and `createFile` stay (Task 5 and `newConcept` use them).

- [ ] **Step 1: Write the failing tests** (`describe("untitled tabs")`; replace the old `"new file"` tests except the macOS-menu one, adapted):
  - `run("new")` opens a tab with `path === null`, label `"Untitled"`, clean; `host.newDefaults` stays empty; window title `"Untitled — lookdown"`; the view is focused.
  - Typing makes it dirty: title `"• Untitled — lookdown"`, `ui.unsavedCalls` ends with `true`.
  - Three `run("new")` → labels `Untitled`, `Untitled 2`, `Untitled 3`; close the first (clean) → next `run("new")` is `"Untitled"`.
  - `closeTab` on a clean Untitled tab: no `host.asked`, tab gone.
  - Review Focus 4: in an empty Untitled tab, `run("frontmatter")` twice → still clean; closing it asks nothing.
  - With `vi.spyOn(host, "fileStamp")`, an Untitled tab plus `/docs/a.md` open, `await app.checkDisk()` calls `fileStamp` only with `"/docs/a.md"`.
  - `app.followLink(untitledTab, "other.md")` → status `"Save this file first to follow relative links."`, no tab opened; `followLink(untitledTab, "https://x.test")` still calls `host.openUrl`.
  - With a bundle open (`await app.openFolder("/b")`, as in the existing `"bundle"` tests) and an Untitled tab active: `ui.model.tree.activePath === null` and `activeKey === null`.
  - `host.menu("new")` opens an Untitled tab.
- [ ] **Step 2: Run** `pnpm test src/app.test.ts` — FAIL.
- [ ] **Step 3: Implement.** `newUntitled` adds `newTab(null, OpenDocument.untitled(), null)` with `untitled = workspace.nextUntitled()` and calls `sync()`. Skip null-path tabs in `checkDisk`. In `followLink`, after the web-URL branch: `tab.path === null && isLocalMarkdownLink(url)` → the status above; otherwise null path returns. `refresh`: tree `activePath`/`activeKey` null for an Untitled tab. Until Task 5, `saveNow` on a null path returns `false` without touching the host.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc` — both clean.
- [ ] **Step 5: Commit** `feat: Mod-n opens an Untitled tab`.

### Task 5: First save of an Untitled tab

**Files:**
- Modify: `src/app.ts` (`saveNow` branch, new private `saveUntitled(tab: Tab): Promise<boolean>`)
- Test: `src/app.test.ts` (`describe("first save of an Untitled tab")`)

**Interfaces:**
- Consumes: `OpenDocument.saveAs` (Task 1), `setDocPath` (Task 3), `withMarkdownExtension`, `childPath`, `baseName` (`src/tabs/paths.ts`), `frontmatterSaved` (already used in `saveNow`).
- Produces: nothing new outside `App`; `save(tab)`, `closeTab`, window close and `run("save")` all route through it.

- [ ] **Step 1: Write the failing tests:**
  - Typed `"# A\nb"`, `host.newPicks = ["/p/a"]`, `run("save")` → `host.newDefaults` is `["untitled.md"]`, `host.text("/p/a.md") === "# A\nb"`, tab `path === "/p/a.md"`, label `"a.md"`, clean, title `"a.md — lookdown"`, status `""`.
  - With `await app.openFolder("/b")`, the dialog default is `childPath("/b", "untitled.md")`; Review Focus 5: saving to `/b/n.md` → `ui.model.tree.activePath === "/b/n.md"`.
  - Empty Untitled tab, `run("save")` with a pick → writes an empty file and the tab takes the path.
  - Dialog cancelled → no writes, tab still Untitled and dirty; `pickNewFile` throwing → status `"Could not show the save dialog: boom"`.
  - `host.newPicks = ["/docs/a"]` where `/docs/a.md` exists → `host.asked` last message `"a.md already exists. Replace it?"` with buttons `["Replace", "Cancel"]`; answer Cancel (`1`) → no write; answer Replace (`0`) → written.
  - `host.newPicks = ["/docs/a.md"]` with `/docs/a.md` open in another tab → status `"a.md is open in another tab."`, no write, tab still Untitled.
  - Review Focus 2: `host.writeErrors.set("/p/a.md", "denied")` with pick `/p/a.md` → status `"Could not save Untitled: denied"`, tab still Untitled and dirty; clear the error, next `run("save")` asks again (`newDefaults` length 2) and writes.
  - Review Focus 1: `app.run("save")` twice without awaiting, one pick → `newDefaults` length 1, file written once with the full text, tab named.
  - Review Focus 3: dispatch insert `"a\r\nb"` → saved bytes are `"a\nb"`.
  - Undo after the first save: `ui.view.undo()` removes text typed before the save; the tab becomes dirty.
  - After the first save, `host.setFile("/p/a.md", "changed")` then `checkDisk()` reloads it (clean tab) — polling is live.
  - `closeTab` on a dirty Untitled tab: asks `"Save changes to Untitled?"`; answer Save with a cancelled dialog → tab stays; with a pick → written and closed.
  - Window close with a dirty Untitled tab, `answers = [0]` (Save all), dialog cancelled → `host.requestClose()` resolves `false` and the Untitled tab is active.
- [ ] **Step 2: Run** `pnpm test src/app.test.ts` — FAIL.
- [ ] **Step 3: Implement `saveUntitled`.** Order: dialog (default `bundleRoot ? childPath(bundleRoot, "untitled.md") : "untitled.md"`) → `withMarkdownExtension` → if the extension was appended and `fileStamp(path) !== null`, ask Replace/Cancel → `workspace.find(path)` refusal → `doc.saveAs(path, writeFile)` → on success set `tab.path`, clear `tab.untitled`, `tab.stamp = fileStamp(path)`, `updateTab(tab, s => setDocPath(s, path))`, `updateTab(tab, frontmatterSaved)`, status `""`. In `saveNow`, `tab.path === null` returns `saveUntitled(tab)` before the dirty check (so empty tabs save too). The existing `save()` chain already serializes the double `Mod-s` case.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc` — clean.
- [ ] **Step 5: Commit** `feat: first save of an Untitled tab asks where`.

### Task 6: Menu, empty page and docs

**Files:**
- Modify: `src-tauri/src/menu.rs:93` (`"New…"` → `"New"`), `src/ui/empty.ts`, `src/app.test.ts:152-153`, `README.md:95-97`, `CLAUDE.md` (Behavior: Saving)

**Interfaces:**
- Consumes: Tasks 4–5 behaviour.

- [ ] **Step 1: Update the `emptyText` test** to expect `"Start a new note with Ctrl+N, open a file with Ctrl+O, or drop one here."` and the `⌘` variant.
- [ ] **Step 2: Run** `pnpm test src/app.test.ts -t "empty"` — FAIL.
- [ ] **Step 3: Implement** the new `emptyText`; change the menu label; README: `Ctrl+N` (`Cmd+N`) opens an empty Untitled tab, the first save asks where; CLAUDE.md Saving bullet: "`Mod-n` opens an Untitled tab (no file yet); its first save asks for a path. An Untitled tab with text counts as unsaved; an empty one closes silently."
- [ ] **Step 4: Run** `pnpm test`, `pnpm exec tsc`, `cargo test --manifest-path src-tauri/Cargo.toml` — all pass.
- [ ] **Step 5: Manual check** in `/dev/app.html?open=` (Chromium): `Mod-n`, type, `Mod-w` prompts, Save → FakeHost dialog. On a Mac with `pnpm tauri dev`: File > New fires once, `Cmd+Q` and Dock quit prompt for a dirty Untitled tab, an image added after the first save renders. Windows (WebView2) is checked when a Windows build is next made.
- [ ] **Step 6: Commit** `docs: untitled tabs in menu, empty page and docs`.
