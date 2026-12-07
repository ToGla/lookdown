# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

lookdown is a lightweight WYSIWYG Markdown viewer and editor for quickly opening and editing Markdown files. Guiding priorities, in order: lightweight, simple, quick to start, easy self-contained install.

## Commands

Tools (node, pnpm, rust) come from `mise.toml`.

- `pnpm install`: install frontend dependencies
- `pnpm tauri dev`: run the app with Vite hot reload (Vite on port 1420)
- `pnpm tauri build`: size-optimized release build and bundles
- `pnpm test`: Vitest, every `*.test.ts` (`src/` and `scripts/`); runs in node, no DOM
- `pnpm exec tsc`: type check (Vitest does not type-check; `pnpm build` runs `tsc` too)
- `cargo test --manifest-path src-tauri/Cargo.toml`: Rust tests
- `pnpm release <version>`: bumps `package.json`, `Cargo.toml`, `Cargo.lock`, commits and tags `v<version>`; never pushes

Use `pnpm run <script>` when checking whether a script exists: a bare `pnpm test` with no `test` script exits 0 silently.

Open a file in dev with `pnpm tauri dev -- -- <absolute path>` (cargo runs in `src-tauri/`, so relative paths resolve there). A debug exe (`src-tauri/target/debug/lookdown.exe <path>`) loads its frontend from the Vite server on port 1420, so it works alongside a running `pnpm tauri dev`.

## Layout

- `index.html`, `src/`: frontend (TypeScript, no UI framework), built by Vite into `dist/`
  - `src/main.ts`: entry point, `startApp` over `tauriHost()`
  - `src/app.ts`: the app shell. `App` is the controller (tabs, opening, saving, close prompts, disk polling, the `Command` list and window keys), with no DOM; `startApp` connects it to the page
  - `src/host.ts`: `Host`, everything the shell needs from the OS (dialogs, file I/O, window events), and `tauriHost()`. `src/test-host.ts`: `FakeHost`, the in-memory version for unit tests and the dev harness
  - `src/native.ts`: typed `invoke` wrappers for the Rust commands
  - `src/document.ts`: `OpenDocument`, one open file (base text, dirty state, queued saves)
  - `src/file/codec.ts`: bytes ↔ text (UTF-8 only, BOM remembered)
  - `src/file/lines.ts`: raw ↔ normalized line endings; `rebuild()` turns CodeMirror changes back into raw text, copying untouched stretches verbatim
  - `src/editor.ts`: CodeMirror setup (one `EditorView`, one `EditorState` per tab)
  - `src/preview/`: live preview. `index.ts` (`livePreview`) and `plugin.ts` (the `ViewPlugin`); `decorations.ts` walks the Lezer tree with handlers from `blocks.ts`, `inline.ts`, `tables.ts`; `reveal.ts` decides which lines show raw syntax; `table-model.ts` / `table-edit.ts` / `table-keys.ts` / `table-menu.ts` are pure table logic; `images.ts` / `image-loader.ts` / `image-path.ts` render images (a `StateField`, since block widgets need one); `markdown.ts` builds the parser with the frontmatter extension. Frontmatter: `frontmatter.ts` (parser extension, `findFrontmatter`), `frontmatter-state.ts` (per-tab visibility field, toggle, undo via `invertedEffects`), `frontmatter-hide.ts` (hidden block, selection and change filters), `frontmatter-rows.ts` (key/value rows when shown)
  - `src/bundle/`: pure bundle logic: `tree.ts` (tree model, `conceptFileName`), `links.ts` (concept link resolution), `okf.ts` (OKF header fields)
  - `src/tabs/`: pure tab logic: `workspace.ts` (tab list), `disk.ts` (stamp comparison), `closing.ts` (close prompts), `paths.ts`
  - `src/ui/`: plain-DOM tab bar, disk bar, empty page (with the Reopen button), `tree.ts` (file tree) and `okf-header.ts` (OKF header)
- `dev/`: browser harness (see Verifying), with `sample.md` (tables, images), `frontmatter.md` and images
- `scripts/`: `pnpm release` (`release-lib.mjs` holds the tested pure parts)
- `src-tauri/`: Rust shell (`src/lib.rs` holds `run()` and the config tests, `src/files.rs` the file commands and path queue, `src/bundle.rs` `list_dir` and the bundle watcher, `src/menu.rs` and `src/quit.rs` macOS only, `tauri.conf.json` + `tauri.macos.conf.json`, `capabilities/`, `icons/`)
- `tests/fixtures/`: byte-exact test files (see Hard constraints)
- `docs/superpowers/`: specs and plans, one pair per feature. They are dated records of what was decided then: plans keep their unchecked boxes, and later fixes can supersede details. The code and this file are current.

## Verifying

- **Browser harness, no Tauri needed.** With Vite running (`pnpm dev`, or the `vite` entry in `.claude/launch.json`), open `/dev/app.html` for the whole app over `FakeHost`, or `/dev/preview.html` for just the editor on `dev/sample.md`. `/dev/app.html?open=a,b` sets the startup files (`?open=` gives the empty window, `?open=/dev/frontmatter.md` a file with frontmatter); `window.__devHost` drives it (`files()`, `read`, `edit`, `remove`, `focus`, `queue`, `drop`, `requestClose`, `failWrites`, `change(...dirs)`; the header of `dev/app.ts` lists them). `?bundle=/dev` opens that folder as a bundle (file tree); `change` simulates the watcher reporting folders. This runs in Chromium only; WebKit still needs the real app on a Mac.
- **Shell logic** is unit-tested through `App` with `FakeHost` and a stub view (`src/app.test.ts`); add new OS needs to `Host`, `tauriHost()` and `FakeHost` together.
- **Rust tests pin the config:** identifier, version sync with `package.json`, release profile, CSP, capabilities, opener URL scopes, bundle targets and file associations are asserted in `src-tauri/src/lib.rs`. Changing `tauri.conf.json`, `tauri.macos.conf.json` or `capabilities/` means updating those tests.

## Workflow

The project uses the [superpowers](https://github.com/obra/superpowers) plugin, enabled in `.claude/settings.json` (official marketplace `claude-plugins-official`). Follow its skills: brainstorming → writing-plans → executing-plans / subagent-driven-development, with test-driven-development and requesting-code-review along the way.

## Decided architecture

- **Shell: Tauri 2.** Ships as a single self-contained executable (frontend embedded) using the system webview (WebView2 on Windows, WebKit on macOS). Offer both a portable exe and a small installer; the installer exists only to register the `.md` file association.
- **Editor: CodeMirror 6 in live-preview mode** (Obsidian-style). The buffer is always the raw Markdown text: syntax is rendered/hidden via decorations and shown on the line being edited.
- **Frontend: TypeScript + Vite, no UI framework.** The UI is the editor plus a tab bar and minimal chrome.
- **Rust side stays thin:** file read/write/create (saves write a dot temp file and rename it over the original; hard-linked files, and files the rename can't replace, are written in place), file size and stamps, canonical paths (tabs keep the path they were opened with; `Tab.identity` holds the resolved one so two spellings of a file share a tab), queueing incoming file paths, and on macOS the menu bar and quit hook. Everything else is frontend: dialogs and close prompts (via `tauri-plugin-dialog`), and change detection, which polls `file_stamp` every 2 s and on window focus (`POLL_MS` in `src/app.ts`); open files are polled, not watched. The one Rust watcher (`notify-debouncer-mini` in `src-tauri/src/bundle.rs`, 200 ms debounce, dot-segments dropped) serves only the open bundle's tree and emits `bundle-changed { root, dirs }`. Logic belongs in the frontend unless it needs the OS.

## Hard constraints

- **Never re-serialize the document.** No parse-to-model-and-write-back (ProseMirror/Milkdown/TipTap style). Saving writes the buffer text; untouched bytes must stay identical so saves produce minimal git diffs.
- **Preserve file encoding details:** line endings (CRLF/LF) and BOM are detected on open and written back unchanged. Put byte-exact test files (CRLF, LF, mixed, BOM) under `tests/fixtures/`: `.gitattributes` marks that path `-text` so git never converts them. Everything else is normalized to LF.
- **Keep it light and flexible:** push back on additions that hurt startup time, binary size or simplicity. Plugins (later) carry specific uses.

## Behavior

- **One window, tabs, single instance.** Opening a file while lookdown runs adds a tab to the existing window (`tauri-plugin-single-instance`). Opening a file that is already open focuses its tab.
- **Saving:** explicit save (`Mod-s`), per-tab dirty marker, no autosave. `Mod-n` opens an Untitled tab (no file yet); its first save asks for a path. An Untitled tab with text counts as unsaved; an empty one closes silently. Closing a dirty tab prompts; closing the window prompts once listing all unsaved tabs.
- **External changes:** an open file changed on disk reloads silently if its tab is clean; otherwise warn and let the user choose.
- **Markdown flavor:** CommonMark + GFM (tables, task lists, strikethrough, autolinks). No math or Mermaid in v1.
- **Images:** local relative image paths render inline, resolved against the file's directory.
- **Bundles (folders):** `Mod-Shift-o` (Open Folder) opens a folder as an OKF bundle with a file tree (`Mod-Shift-e` toggles it); Close Folder is a command too; New concept is a tree action (`App.newConcept`, via the tree's "+" and "+ New"). Mod+click on a local `.md` link opens it (OKF v0.3: `/` = bundle root, else the file's folder). Concept files show an OKF header. The last folder is offered as a one-click Reopen on the empty page, never opened automatically (macOS delivers Finder files after startup). Opening a single file works as before, with no tree. New `Host` methods: `pickFolder`, `listDir`, `watchBundle`, `unwatchBundle`, `onBundleChanged`, `loadSetting`/`saveSetting` (localStorage `lookdown.*`).
- **Frontmatter:** a leading `---` YAML block (closed by `---` or `...`) is hidden by default; `Mod-Shift-m` toggles it per tab, shown as key/value rows over the raw text. While hidden, the cursor stays below it and a user edit that would touch it is dropped as a whole. Toggling on in a file without one inserts an empty block (a real edit), removed again if hidden while still empty and unsaved.
- **Copy Markdown:** `Mod-Shift-c` copies the active tab's raw text without the frontmatter block (hidden or shown) through `Host.writeClipboard` (clipboard-manager plugin, write-text only); it never changes the document.

## Platforms

Windows and macOS (Apple Silicon) are both built; write cross-platform code:

- No Windows-only APIs or path assumptions.
- Keybindings use CodeMirror `Mod-` (Ctrl on Windows, Cmd on macOS); a native menu bar on macOS only (`src-tauri/src/menu.rs`; Windows keeps a menu-less window). Menu items emit `menu-command` events that run the frontend's `Command`s.
- macOS shortcuts reach the webview first; the menu item with the same accelerator fires only if the page does not call `preventDefault`. A key the page handles must call `preventDefault`, or it runs twice.
- Every quit route on macOS (menu, `Cmd+Q`, Dock, logout) prompts for unsaved tabs. Menu and `Cmd+Q` send the window a close request; Dock and logout go through `applicationShouldTerminate:`, which `src-tauri/src/quit.rs` adds to tao's delegate class: it waits and sends the close request only while the frontend reports unsaved tabs (`set_unsaved`), so a clean lookdown never interrupts logout.
- Files arrive two ways and both must feed the same open-file path: command-line args (Windows, and second instances via the single-instance plugin) and the macOS open-file event (`RunEvent::Opened`).
- Test rendering on both WebView2 (Chromium) and WebKit.
- macOS builds are made locally on an Apple Silicon Mac (`app` + `dmg` targets and an ad-hoc signature in `tauri.macos.conf.json`); signing/notarization is deferred.
