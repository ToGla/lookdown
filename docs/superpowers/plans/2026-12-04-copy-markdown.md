# Copy Markdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command (`Mod-Shift-c`, Edit > Copy Markdown) puts the active tab's raw Markdown, without frontmatter, on the clipboard.

**Architecture:** A pure `markdownToCopy(doc)` strips the frontmatter block (hidden or shown) and the blank lines after it. `App.run("copyMarkdown")` reads the tab's live state and writes through a new `Host.writeClipboard`, which in the real app is Tauri's clipboard-manager plugin (write-text permission only), so the menu route works in WebKit too.

**Tech Stack:** TypeScript, CodeMirror 6 (`Text`), Vitest, Tauri 2 + `tauri-plugin-clipboard-manager` / `@tauri-apps/plugin-clipboard-manager`.

**Spec:** `docs/superpowers/specs/2026-12-04-copy-markdown-design.md`

Branch `claude/copy-markdown` is stacked on the Untitled tabs branch (PR ToGla/lookdown#4); Untitled tabs must exist for the Untitled-tab test.

## Global Constraints

- The command never changes the document: no dirty marker, no undo step, selection and cursor unchanged.
- Frontmatter is left out whether hidden or shown; only a block `findFrontmatter` recognises counts (closed by `---` or `...`).
- Status copy, exact: `Copied <tab label>.` / `Nothing to copy.` / `Could not copy: <error>` (`<error>` via the existing `errorText`).
- Clipboard capability: exactly `clipboard-manager:allow-write-text`; no read permission.
- Keys the page handles call `preventDefault` (macOS menu accelerator rule); `Mod-Shift-c` goes through `keyCommand` like the other window keys.
- Text is copied as the editor holds it (LF); no line-ending conversion.
- One new dependency only (the clipboard plugin, Rust crate + its npm package); record the release binary size before and after.

## Review Focus

1. A CRLF file with frontmatter: the copy has LF and no frontmatter (`"body\n"`). (Task 2 test.)
2. Frontmatter shown with the cursor inside it: the copy still leaves it out, and the selection is unchanged. (Task 2 test.)
3. A file starting with `---` that is a rule (no closing fence): kept in full. (Task 1 test.)
4. `Mod-c` without Shift is not taken over (stays the editor's own copy). (Task 2 keyCommand test.)
5. No tab open: nothing written, no status. (Task 2 test.)

---

### Task 1: `markdownToCopy`

**Files:**
- Modify: `src/preview/frontmatter.ts`
- Test: `src/preview/frontmatter.test.ts`

**Interfaces:**
- Produces: `export function markdownToCopy(doc: Text): string` in `src/preview/frontmatter.ts`.

- [ ] **Step 1: Write the failing tests** (`describe("markdownToCopy")`, docs built with `Text.of(s.split("\n"))`):
  - `"# A\n\nb"` → `"# A\n\nb"` (no frontmatter: whole text).
  - `"---\nsrc: chat\n---\n\n\n# A\nb"` → `"# A\nb"`.
  - `"---\nsrc: chat\n...\n# A"` → `"# A"` (closed by `...`).
  - `"---\nsrc: chat\n---"` → `""` and `"---\n---\n\n"` → `""` (frontmatter only).
  - `"---\n# A\nb"` → unchanged (unclosed: not frontmatter).
  - `"# A\n\n---\n\nb"` → unchanged (a later rule is kept).
  - `"---\na: 1\n---\n   \n\t\nbody  \n"` → `"body  \n"` (whitespace-only lines after the block count as blank; trailing text kept verbatim).
- [ ] **Step 2: Run** `pnpm test src/preview/frontmatter.test.ts` — FAIL (`markdownToCopy` is not exported).
- [ ] **Step 3: Implement** using `findFrontmatter(doc)`: no block → `doc.toString()`; else slice from `block.end` and drop leading whitespace-only lines.
- [ ] **Step 4: Run** `pnpm test src/preview/frontmatter.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat: markdownToCopy strips frontmatter`.

### Task 2: `copyMarkdown` command in the frontend

**Files:**
- Modify: `src/host.ts` (`Host`, `tauriHost()`), `src/test-host.ts` (`FakeHost`), `src/app.ts` (`COMMANDS`, `keyCommand` + its doc comment, `run`), `package.json` / `pnpm-lock.yaml`
- Test: `src/app.test.ts`, `src/host.test.ts` if it pins the `Host` shape

**Interfaces:**
- Consumes: `markdownToCopy(doc: Text): string` (Task 1).
- Produces: `Host.writeClipboard(text: string): Promise<void>`; `Command` `"copyMarkdown"`; `FakeHost.clipboard: string | null` (last text written) and `FakeHost.clipboardError: string | null` (makes `writeClipboard` throw `new Error(clipboardError)`).

- [ ] **Step 1: Write the failing tests** (`describe("copy markdown")` in `app.test.ts`):
  - `/docs/fm.md` = `"---\nsrc: chat\n---\n\n# A\nb\n"` open; `run("copyMarkdown")` → `host.clipboard === "# A\nb\n"`, status `"Copied fm.md."`, tab clean, `ui.view.state.selection` equal to before, `undoDepth(ui.view.state)` unchanged.
  - Same after `run("frontmatter")` (shown) and a selection placed inside the frontmatter: same clipboard text; selection unchanged.
  - Review Focus 1: file bytes `"---\r\na: 1\r\n---\r\n\r\nbody\r\n"` → `host.clipboard === "body\n"`.
  - `/docs/fmonly.md` = `"---\na: 1\n---\n"` → status `"Nothing to copy."`, `host.clipboard === null`.
  - `host.clipboardError = "denied"` → status `"Could not copy: denied"`.
  - Untitled tab (`run("new")`, type `"draft"`) → clipboard `"draft"`, status `"Copied Untitled."`.
  - Review Focus 5: no tab open → `host.clipboard === null`, no new status.
  - Unsaved edits count: type into `/docs/a.md` then copy → clipboard has the edited text.
  - `keyCommand`: `Mod-Shift-c` (`key: "C"`, shift, meta on mac / ctrl elsewhere) → `"copyMarkdown"` on both; Review Focus 4: `Mod-c` without Shift → `null`.
  - `host.menu("copyMarkdown")` runs it.
- [ ] **Step 2: Run** `pnpm test src/app.test.ts` — FAIL.
- [ ] **Step 3: Implement.** `pnpm add @tauri-apps/plugin-clipboard-manager@^2`; `tauriHost().writeClipboard` calls its `writeText`. `run("copyMarkdown")`: no active tab → return; text from `markdownToCopy(this.liveState(tab).doc)`; empty → `Nothing to copy.`; else `await host.writeClipboard(text)`, then `Copied ${workspace.label(tab)}.`; catch → `Could not copy: ${errorText(error)}`. Add `copyMarkdown` to `COMMANDS` and to `keyCommand` (shift branch, like `"m"`). Update the dev harness (`dev/app.ts`) only if it builds its own `Host`.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc` — clean.
- [ ] **Step 5: Commit** `feat: Copy Markdown command (Mod-Shift-c)`.

### Task 3: Clipboard plugin, capability, menu and docs

**Files:**
- Modify: `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/src/lib.rs` (register plugin; `capabilities_are_pinned` test), `src-tauri/capabilities/default.json`, `src-tauri/src/menu.rs` (`COMMANDS` array length 14, Edit item, `commands_map_to_events` test), `README.md` (keyboard list near the frontmatter paragraph), `CLAUDE.md` (Behavior: new bullet; Layout `src/host.ts` unchanged)

**Interfaces:**
- Consumes: `Command` `"copyMarkdown"` (Task 2).

- [ ] **Step 1: Record the size before.** `pnpm tauri build --no-bundle` (long: run in the background), note the byte size of `src-tauri/target/release/lookdown` (`.exe` on Windows) in the report.
- [ ] **Step 2: Update the failing Rust tests:** `capabilities_are_pinned` expects `"clipboard-manager:allow-write-text"` appended after `"opener:allow-open-url"`; `commands_map_to_events` includes `"copyMarkdown"`.
- [ ] **Step 3: Run** `cargo test --manifest-path src-tauri/Cargo.toml` — FAIL on both.
- [ ] **Step 4: Implement.** `cargo add tauri-plugin-clipboard-manager@2 --manifest-path src-tauri/Cargo.toml`; `.plugin(tauri_plugin_clipboard_manager::init())` beside the others in `run()`; add the permission string at the end of `default.json`'s list; in `menu.rs` add `"copyMarkdown"` to `COMMANDS` and `&item("copyMarkdown", "Copy Markdown", "CmdOrCtrl+Shift+C")?` right after `PredefinedMenuItem::copy` in Edit. README: `Ctrl+Shift+C` (`Cmd+Shift+C`) copies the tab's Markdown without frontmatter. CLAUDE.md Behavior: "**Copy Markdown:** `Mod-Shift-c` copies the active tab's raw text without the frontmatter block (hidden or shown) through `Host.writeClipboard` (clipboard-manager plugin, write-text only); it never changes the document."
- [ ] **Step 5: Run** `cargo test --manifest-path src-tauri/Cargo.toml`, `pnpm test`, `pnpm exec tsc` — all pass.
- [ ] **Step 6: Record the size after** with the same build command; put both sizes and the difference in the report (and later the PR).
- [ ] **Step 7: Manual check** (if a Mac session is available; otherwise list as not done): `pnpm tauri dev`, Edit > Copy Markdown and `Cmd+Shift+C` each copy once and paste into another app without frontmatter. Windows: `Ctrl+Shift+C` copies (devtools are off in release).
- [ ] **Step 8: Commit** `feat: clipboard plugin, Copy Markdown menu item and docs`.
