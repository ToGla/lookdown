# Frontmatter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** YAML frontmatter is recognised, hidden by default per tab, toggled with `Mod-Shift-m` (and View › Toggle Frontmatter on macOS), and shown as `label: value` rows over the real text.

**Architecture:** A small `@lezer/markdown` block extension turns a leading `---` … `---`/`...` block into a `Frontmatter` node, so it no longer parses as a rule plus setext heading. A per-tab `StateField` holds `{ visible, inserted }`; it travels with undo history through `invertedEffects`. While hidden, a block-replace decoration hides the lines, a transaction filter keeps selections below it and a change filter stops user edits from reaching it. While shown, a decoration handler draws each line as a table row (the grid-table technique). The app gets a `"frontmatter"` command, routed by keys and the macOS menu like `"table"`.

**Tech Stack:** TypeScript, CodeMirror 6 (`@codemirror/state`, `view`, `language`, `commands`), `@lezer/markdown`, Vitest; Rust/Tauri for the menu.

**Spec:** `docs/superpowers/specs/2026-11-30-frontmatter-design.md`

## Global Constraints

- Never change bytes the user didn't type, except the toggle's insert of `---\n\n---\n` at position 0 and its removal of that block while still empty.
- No new dependencies.
- Opening fence: line 1 matches `/^---[ \t]*$/`. Closing fence: the first later line matching `/^(?:---|\.\.\.)[ \t]*$/`. No closing fence → not frontmatter.
- Shortcut `Mod-Shift-m` on both platforms (`keyCommand` must return `"frontmatter"` so the page calls `preventDefault`).
- macOS: a "View" submenu between Edit and Window with one item, id `"frontmatter"`, text `"Toggle Frontmatter"`, accelerator `"CmdOrCtrl+Shift+M"`. Windows gets no menu.
- Every tab starts hidden; visibility is per tab, never saved.
- Cross-platform code only; `Mod-` keybindings.

## Review Focus

- A file whose first line is `---` used as a horizontal rule, with no closing fence: renders exactly as before, nothing hidden (Task 1 test `an unclosed fence is ordinary markdown`).
- Backspace at the start of the first visible line while hidden: frontmatter untouched (Task 3 test `backspace below hidden frontmatter changes nothing`).
- A CRLF file: toggle on then off leaves the tab clean and saving writes the original bytes (Task 5 test `peeking at a CRLF file leaves it clean`).
- Switching tabs keeps each tab's own visibility (Task 5 test `visibility is per tab`).
- Undo right after toggle-on removes the block and hides again, tab clean (Task 2 test `undo of the insert hides again`).

> **After the final review:** the change filter now drops a user transaction that touches `[0, end)` as a whole instead of returning `[0, end]` as suppressed ranges (Task 3). Also added: a block shown for lack of a trailing line break stays shown when the user types after it, and the toggle starts a block whenever none exists, even while shown (Task 2). Key cells span the key plus its hidden `: `, and continuation lines use a CSS `::before` cell instead of empty-cell widgets (Task 4). The spec records the current behaviour.

---

### Task 1: Recognise frontmatter

**Files:**
- Create: `src/preview/frontmatter.ts`
- Modify: `src/preview/markdown.ts`
- Test: `src/preview/frontmatter.test.ts`

**Interfaces:**
- Produces:
  - `interface FrontmatterBlock { to: number; end: number; contentFrom: number; contentTo: number }` — block runs from 0; `to` = end of the closing fence line; `end` = `to + 1` when a line break follows, else `to`; `contentFrom`/`contentTo` = the text between the fence lines (equal when empty).
  - `findFrontmatter(doc: Text): FrontmatterBlock | null` — scans lines only when line 1 is an opening fence.
  - `isBlankContent(doc: Text, b: FrontmatterBlock): boolean` — content is empty or whitespace only.
  - `frontmatterSyntax: MarkdownConfig` — defines block node `Frontmatter` and node `FrontmatterMark` (each fence line).
  - `markdownSupport()` now uses the extended parser.

- [ ] **Step 1: Write the failing tests** in `frontmatter.test.ts` (build docs with `Text.of(s.split("\n"))`; parse with `mdState` from `test-helpers.ts` and `syntaxTree`):
  - `finds a closed block`: `"---\ntitle: A\n---\n# H\n"` → `{ to: 16, end: 17, contentFrom: 4, contentTo: 12 }`.
  - `accepts ... and trailing whitespace`: `"--- \nk: v\n...\t\nx"` → found, `to` = end of `"...\t"`.
  - `empty block`: `"---\n---\n"` → `{ to: 7, end: 8, contentFrom: 4, contentTo: 4 }`; `isBlankContent` true; `"---\n \n---"` blank too; `"---\nk: v\n---"` not blank.
  - `no line break after the closing fence`: `"---\nk: v\n---"` → `end === to`.
  - `an unclosed fence is ordinary markdown`: `"---\ntitle: A\n"` → null, and the tree still has `HorizontalRule` at 0.
  - `--- not on line 1`: `"\n---\nk: v\n---\n"` → null.
  - `parses as one Frontmatter node`: for `"---\ntitle: A\ntags: [a, b]\n---\n\n# Body\n"`, top-level nodes are `Frontmatter` (0–29) then `ATXHeading1`; no `HorizontalRule`, `SetextHeading2` or `Link` inside 0–29; two `FrontmatterMark` children at the fences.
  - `parser and finder agree`: for each doc above, the `Frontmatter` node's `to` equals `findFrontmatter(...)?.to` (or both absent).
- [ ] **Step 2: Run** `pnpm test src/preview/frontmatter.test.ts` — expect failures (module missing).
- [ ] **Step 3: Implement** `frontmatter.ts`. Share the two fence regexes between `findFrontmatter` and the parser. The `BlockParser` (`name: "Frontmatter"`, `before: "HorizontalRule"`) acts only when `cx.lineStart === 0` and the line is an opening fence; it looks ahead in `cx.input` for the closing fence *before* consuming lines, returns `false` when there is none, else consumes through the closing line and adds the `Frontmatter` element with its two `FrontmatterMark` children (content is not parsed). In `markdown.ts`: `new LanguageSupport(new Language(markdownLanguage.data, (markdownLanguage.parser as MarkdownParser).configure([frontmatterSyntax]), [], "markdown"))`.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc` — all pass.
- [ ] **Step 5: Commit** `feat: recognise YAML frontmatter`.

### Task 2: Per-tab visibility and the toggle

**Files:**
- Create: `src/preview/frontmatter-state.ts`
- Test: `src/preview/frontmatter-state.test.ts`

**Interfaces:**
- Consumes: `findFrontmatter`, `isBlankContent` (Task 1).
- Produces:
  - `interface FrontmatterView { visible: boolean; inserted: boolean }`
  - `setFrontmatter: StateEffectType<FrontmatterView>`
  - `frontmatterView: StateField<FrontmatterView>` — default `{ visible: false, inserted: false }`.
  - `frontmatterShown(state: EditorState): boolean` — `visible`, or a block exists whose `end === to` (no line break after it: always shown).
  - `toggleFrontmatter(state: EditorState): TransactionSpec`
  - `frontmatterSaved(state: EditorState): TransactionSpec | null` — clears `inserted` (null when already clear).
  - `frontmatterStateExtensions(): Extension` — the field plus its `invertedEffects`.

- [ ] **Step 1: Write the failing tests** (state from `mdState(doc, { extensions: [frontmatterStateExtensions(), history()] })`, apply specs with `state.update(spec).state`, undo with `undo` from `@codemirror/commands`):
  - `starts hidden`: `frontmatterShown` false for `"---\nk: v\n---\nx"`.
  - `no line break after the block: always shown`: true for `"---\nk: v\n---"`.
  - `toggle shows existing frontmatter without an edit`: doc unchanged, `visible` true, the spec carries `Transaction.addToHistory.of(false)` and an `EditorView.scrollIntoView` effect; toggling again hides, doc unchanged.
  - `toggle inserts an empty block when there is none`: `"x\n"` → `"---\n\n---\nx\n"`, head 4, `{ visible: true, inserted: true }`.
  - `toggle off removes a still-empty inserted block`: back to `"x\n"`, `{ visible: false, inserted: false }`. Same when the content is only spaces.
  - `toggle off keeps an inserted block with content`: after typing `"t: 1"` at 4, toggle off → doc keeps the block, `visible` false.
  - `undo of the insert hides again`: toggle on, `undo` → `"x\n"`, `visible` false, `inserted` false.
  - `undo of the removal shows the block again`: toggle on, toggle off, `undo` → `"---\n\n---\nx\n"`, `visible` true.
  - `a block typed into existence becomes visible`: doc `"---\nk: v\n"`, a transaction inserting `"---\n"` at the end with `userEvent: "input"` → `visible` true. The same change with no user event (a reload) leaves it false.
  - `saving clears inserted`: after toggle on, applying `frontmatterSaved(state)` → `inserted` false; then toggle off only hides (doc keeps the block). `frontmatterSaved` returns null when `inserted` is already false.
  - `inserted clears when the block is gone`: after toggle on, deleting the whole block by hand → `inserted` false.
- [ ] **Step 2: Run** `pnpm test src/preview/frontmatter-state.test.ts` — expect failures.
- [ ] **Step 3: Implement.** Field `update`: an explicit `setFrontmatter` wins; otherwise on `docChanged`, if hidden, the transaction has a `userEvent`, and the block exists in `tr.newDoc` but not in `tr.startState.doc`, become `{ visible: true, inserted: false }`; if `inserted` and `findFrontmatter(tr.newDoc)` is null, clear `inserted`. `invertedEffects` maps each `setFrontmatter` in a transaction to `setFrontmatter.of(<value before it>)`. The no-edit toggle and `frontmatterSaved` use `addToHistory: false` so they are not undo steps. The insert uses `userEvent: "input"`, the removal `userEvent: "delete"`.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc` — all pass.
- [ ] **Step 5: Commit** `feat: per-tab frontmatter visibility and toggle`.

### Task 3: Hide it and keep the user out

**Files:**
- Create: `src/preview/frontmatter-hide.ts`
- Modify: `src/preview/index.ts` (add to `livePreview()`), `src/editor.ts` (`createTabState` initial cursor)
- Test: `src/preview/frontmatter-hide.test.ts`, `src/editor.test.ts`

**Interfaces:**
- Consumes: Task 1 and Task 2 exports.
- Produces:
  - `hiddenFrontmatterEnd(state: EditorState): number | null` — the block's `end` when it exists and `!frontmatterShown(state)`, else null.
  - `frontmatterExtensions(): Extension` — `frontmatterStateExtensions()`, the hidden-block decoration field (with `EditorView.decorations` and `EditorView.atomicRanges`), the selection filter and the change filter. `livePreview()` includes it.

- [ ] **Step 1: Write the failing tests** (`mdState(doc, { extensions: [frontmatterExtensions()] })`; doc `D = "---\nk: v\n---\nbody\n"`, `to` = 12, `end` = 13):
  - `hides the whole block`: the field's decoration set has one `Decoration.replace` with `block: true` over 0–12 (`to`); none when shown, none for `"---\nk: v\n---"`.
  - `selections stay below the hidden block`: a transaction setting `{ anchor: 0 }` ends with head 13; `{ anchor: 0, head: D.length }` (Select All) ends as 13–`D.length`.
  - `typing below the hidden block works`: inserting `"x"` at 13 with `userEvent: "input"` → `"---\nk: v\n---\nxbody\n"`.
  - `backspace below hidden frontmatter changes nothing`: deleting 12–13 with `userEvent: "delete.backward"` → doc unchanged. Deleting 0–`D.length` with `userEvent: "delete"` → `"---\nk: v\n---\n"`.
  - `reloads and toggles may change it`: the same deletion with no user event, or carrying a `setFrontmatter` effect, applies.
  - `shown: no protection`: after `toggleFrontmatter`, a user edit at 5 applies and a selection at 0 stays at 0.
  - In `editor.test.ts`, `a new tab starts below hidden frontmatter`: `createTabState(D, …)` has head 13; `"body\n"` has head 0.
- [ ] **Step 2: Run** the two test files — expect failures.
- [ ] **Step 3: Implement.** Selection filter (`EditorState.transactionFilter`): when `hiddenFrontmatterEnd(tr.state)` is a number, move every selection endpoint below it up to it (append a sequential selection spec). Change filter (`EditorState.changeFilter`): for transactions with a `userEvent` other than `undo`/`redo` and no `setFrontmatter` effect, return `[0, end]` (measured in the start state) as the suppressed range. A CodeMirror probe confirmed that this blocks a backspace at `end` and keeps the block on a delete-all, while an insertion exactly at `end` still applies. `createTabState`: after `EditorState.create`, if `hiddenFrontmatterEnd(state)` exceeds the head, return `state.update({ selection: { anchor: end }, annotations: Transaction.addToHistory.of(false) }).state`.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc` — all pass.
- [ ] **Step 5: Commit** `feat: hide frontmatter by default`.

### Task 4: Show it as property rows

**Files:**
- Create: `src/preview/frontmatter-rows.ts`
- Modify: `src/preview/decorations.ts` (handler map), `src/preview/plugin.ts` (rebuild on visibility change), `src/styles.css`
- Create: `dev/frontmatter.md`; Modify: `dev/app.ts` (register it as `/dev/frontmatter.md`)
- Test: `src/preview/frontmatter-rows.test.ts`

**Interfaces:**
- Consumes: `frontmatterShown`, `findFrontmatter`, `Emit`, `eachLine`, `EmptyCellWidget`.
- Produces: `frontmatterHandlers: Record<string, Handler>` with a `Frontmatter` handler; CSS classes `cm-ld-fm` (every frontmatter line), `cm-ld-fm-fence`, `cm-ld-fm-row`, `cm-ld-fm-key`, `cm-ld-fm-value`, `cm-ld-fm-raw`.

- [ ] **Step 1: Write the failing tests** with `buildDecorations` and `describeDecorations` on a shown state (`mdState(doc, { reveal, selection, extensions: [frontmatterExtensions()] })` + `toggleFrontmatter`), doc `"---\ntitle: My note\ntags:\n  - a\n---\nbody"`:
  - `hidden: no row decorations`: nothing between 0 and the block's `to` before toggling.
  - `fences become edges`: line class `cm-ld-fm cm-ld-fm-fence` at 0 and at the closing fence, with `hide` over each `---`.
  - `a key line is a row`: line class `cm-ld-fm cm-ld-fm-row`; mark `cm-ld-fm-key` over `title`; `hide` over `": "`; mark `cm-ld-fm-value` over `My note`.
  - `a key with no value`: `tags:` gets the key mark, the colon hidden, and an empty-cell widget for the value.
  - `other lines sit in the value column`: `  - a` gets an empty-cell widget at line start (label) and `cm-ld-fm-value` over the raw text.
  - `the cursor line is raw`: with reveal on and the cursor in `title: My note`, that line only gets `cm-ld-fm cm-ld-fm-raw` (no hides, no cell marks); other lines keep their rows.
  - `values are not markdown`: `"---\ntags: [a, b]\n---\n"` has no `cm-ld-link` mark.
- [ ] **Step 2: Run** `pnpm test src/preview/frontmatter-rows.test.ts` — expect failures.
- [ ] **Step 3: Implement.** The handler returns `false` (skip children) and emits nothing unless `frontmatterShown(state)`. A key line is one matching `/^([^\s#:][^:]*):(?=[ \t]|$)/`. Rows follow the grid-table technique: `display: table-row` lines, `cm-ld-fm-key` / `cm-ld-fm-value` as `table-cell`, the label column muted, the section framed. Raw and fence lines are `display: block`. Columns align only between consecutive rows, so they may shift while the cursor line is raw; that is acceptable. In `plugin.ts`, also rebuild when `frontmatterView` changes between `u.startState` and `u.state`. `dev/frontmatter.md` holds a frontmatter block with scalar, list and nested keys followed by a short body.
- [ ] **Step 4: Run** `pnpm test`, `pnpm exec tsc`, then check in the browser harness: start the `vite` entry from `.claude/launch.json`, open `/dev/app.html?open=/dev/frontmatter.md`, toggle with Ctrl+Shift+M (Cmd on a Mac), and confirm hidden on open, rows when shown, a raw line under the cursor, and no empty first line while hidden. Take a screenshot of the shown state.
- [ ] **Step 5: Commit** `feat: show frontmatter as property rows`.

### Task 5: Command, keys, menu, save and docs

**Files:**
- Modify: `src/app.ts`, `src-tauri/src/menu.rs`, `README.md`, `CLAUDE.md`
- Test: `src/app.test.ts`, Rust tests in `menu.rs`

**Interfaces:**
- Consumes: `toggleFrontmatter`, `frontmatterSaved`, `frontmatterView`, `setFrontmatter`.
- Produces: `"frontmatter"` in `COMMANDS` (`src/app.ts`) and in `menu.rs`'s `COMMANDS` (array length 10).

- [ ] **Step 1: Write the failing tests** in `app.test.ts` (FakeHost files as in the existing setup; add `/docs/fm.md` = `"---\nk: v\n---\nbody\n"` and `/docs/crlf.md` = `"x\r\ny\r\n"` where needed):
  - `keyCommand`: `Mod-Shift-m` → `"frontmatter"` (Ctrl on Windows, Meta on macOS, either case of `m`); `Mod-m` without Shift → null.
  - `toggles the shown tab`: open `/docs/a.md`, `run("frontmatter")` → doc `"---\n\n---\nalpha\n"`, tab dirty, view focused; run again → `"alpha\n"`, tab clean.
  - `peeking at a CRLF file leaves it clean`: toggle on and off on `/docs/crlf.md` → clean; `run("save")` writes nothing new (or the original bytes).
  - `visibility is per tab`: open `fm.md` and `a.md`; toggle `fm.md` on; switch to `a.md` → hidden there; back to `fm.md` → still shown.
  - `saving keeps the inserted block`: toggle on in `a.md`, save → file bytes are `"---\n\n---\nalpha\n"`; toggle off → block stays, hidden.
  - `reload keeps visibility`: in shown `fm.md`, a disk change plus "Reload (discard your changes)" (or a silent reload of a clean tab) leaves it shown.
  - `the macOS menu runs it` and `without a tab it does nothing`, as for `"table"`.
  - Rust: add `"frontmatter"` to `commands_map_to_events`.
- [ ] **Step 2: Run** `pnpm test src/app.test.ts` and `cargo test --manifest-path src-tauri/Cargo.toml` — expect failures.
- [ ] **Step 3: Implement.** `keyCommand`: `mod && e.shiftKey && key === "m"` → `"frontmatter"`. `run("frontmatter")`: like `"table"`, dispatch `toggleFrontmatter(view.state)` on the shown view, then focus it. After a save returns `"saved"`, apply `frontmatterSaved` to the tab (live view if shown, else `tab.state`, as `retryImages` does). In `reloadDiscarding`, when the old state was shown, apply `setFrontmatter.of({ visible: true, inserted: false })` to the fresh state (no history). `menu.rs`: add the command and a `View` submenu between Edit and Window with `item("frontmatter", "Toggle Frontmatter", "CmdOrCtrl+Shift+M")`. Update the `keyCommand` doc comment.
- [ ] **Step 4: Docs.** README "Opening files" list: a line that frontmatter is hidden by default and `Ctrl+Shift+M` (`Cmd+Shift+M`) shows it as a property list for the active tab (adding an empty block when there is none); add View: Toggle Frontmatter to the macOS menu line. CLAUDE.md, Behavior: `**Frontmatter:** hidden by default; Mod-Shift-m toggles it per tab, shown as key/value rows over the raw text.` Also add `src/preview/frontmatter*.ts` to the Layout's `src/preview/` entry if that entry exists on this branch.
- [ ] **Step 5: Run** `pnpm test`, `pnpm exec tsc`, `cargo test --manifest-path src-tauri/Cargo.toml` — all pass.
- [ ] **Step 6: Commit** `feat: Toggle Frontmatter command (Mod-Shift-m, macOS View menu)`.
