# Copy Markdown: design

Status: approved 2026-12-04. Size: small change.

## Intent

The user stages prompts in lookdown and pastes them into AI chats. Today that
takes `Mod-a`, `Mod-c`: it moves the cursor, and once frontmatter is shown
(`Mod-Shift-m`) it copies the frontmatter too. Frontmatter holds the user's
own notes (where a snippet came from), never part of the prompt. One command
should put the tab's Markdown, without frontmatter, on the clipboard.

## Goals

- **Copy Markdown** command: `Mod-Shift-c`, and Edit > Copy Markdown in the
  macOS menu (after the predefined Copy). Works on any tab, Untitled ones
  (see `2026-12-04-untitled-tabs-design.md`) included.
- Copies the whole tab's raw Markdown text, never rendered text.
- Leaves out the frontmatter block whether it is hidden or shown, and the
  blank lines directly after it.
- Does not move the cursor, change the selection or touch the document (no
  dirty marker, no undo step).
- Status line: "Copied <tab label>." On an empty result: "Nothing to copy."
  On an error: "Could not copy: <error>".

## Non-goals

- Copying a section (the part under a heading) or the selection. The user
  keeps one prompt per file; plain `Mod-c` covers selections.
- Copying rendered text or HTML.
- Converting line endings for the clipboard: the text is copied with LF, as
  the editor holds it.
- A toolbar button.

## Anti-goals

- Changing the document in any way.
- A clipboard route that only works from some entry points (key vs. menu).

## Approaches

1. **Browser clipboard API (`navigator.clipboard.writeText`).** No new
   dependency, but WebKit may refuse a write that comes from a macOS menu
   click, since it is not a user action inside the page.
2. **Tauri's clipboard plugin (`tauri-plugin-clipboard-manager`), write-text
   only (chosen).** Works from every route on both platforms. Costs a Rust
   dependency, some binary size, and one capability.
3. **Select all and `execCommand('copy')`.** Deprecated, same WebKit limit as
   1, disturbs the selection. Rejected.

The user picked 2: one reliable route over the smaller dependency footprint.

## Design

- **Text (pure, frontend).** `markdownToCopy(doc: Text): string`: if
  `findFrontmatter(doc)` finds a block, drop everything up to its `end`, then
  any blank lines that follow; otherwise the whole text. Lives next to the
  frontmatter code (e.g. `src/preview/frontmatter.ts` or a small module of
  its own). Reads the tab's live state (`liveState`), so unsaved edits count.
- **Rust.** Add `tauri-plugin-clipboard-manager`, register it in `run()`.
  Add only `clipboard-manager:allow-write-text` to
  `capabilities/default.json` (no read). Update the config tests in
  `src-tauri/src/lib.rs` that pin capabilities. Note the release binary size
  before and after in the PR.
- **Host.** `writeClipboard(text: string): Promise<void>` in `Host`, in
  `tauriHost()` (the plugin's `writeText`), and in `FakeHost` (records the
  last text, can be told to fail).
- **App.** Add `"copyMarkdown"` to `COMMANDS` / `Command`; `keyCommand` maps
  `Mod-Shift-c` and calls `preventDefault` (macOS menu accelerator rule).
  With no tab open the command does nothing.
- **Menu (`menu.rs`).** Add `"copyMarkdown"` to `COMMANDS` and an item
  "Copy Markdown" with `CmdOrCtrl+Shift+C` in Edit, right after the
  predefined Copy.

## Left to the builder

- Whether the frontend calls the plugin through its npm package
  (`@tauri-apps/plugin-clipboard-manager`) or a typed `invoke` wrapper in
  `src/native.ts`. Prefer whichever adds less.
- Exact status wording.

## Testing

- `markdownToCopy`: no frontmatter → whole text; frontmatter closed by `---`
  and by `...` → removed with following blank lines; frontmatter only →
  empty; an unclosed `---` block is not frontmatter and is kept; a `---`
  later in the file (a rule) is kept.
- `App` over `FakeHost`: `Mod-Shift-c` writes the text without frontmatter,
  both while hidden and shown; the document stays clean and the selection
  unchanged; empty tab → "Nothing to copy." and no write; a failing write →
  error status; works on an Untitled tab; `keyCommand` mapping on mac and
  non-mac.
- Rust: capability test includes `clipboard-manager:allow-write-text` and no
  clipboard read permission; menu command list includes `copyMarkdown`.
- Manual, WebView2 and WebKit: the shortcut and the macOS menu item both
  copy, the menu item fires once, and pasting into another app gives the
  Markdown. On Windows, check `Ctrl+Shift+C` is not taken by WebView2
  (devtools are off in release builds).
