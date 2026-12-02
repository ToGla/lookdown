# Frontmatter: design

Status: approved 2026-11-30. Size: small project.

## Intent

Many Markdown files start with a YAML frontmatter block (`---` … `---`) of
metadata: title, tags, dates. Today lookdown doesn't recognise it. The opening
`---` renders as a horizontal rule, and the YAML lines plus the closing `---`
render as one big level-2 heading (a setext heading), with `tags: [a, b]` even
styled as a link.

The user mostly *reads* frontmatter and occasionally edits simple values like
`title` or `tags`. So frontmatter should stay out of the way by default, be one
keystroke away, and look like a tidy property list when shown, while editing
stays plain typing.

## Goals

- **Recognise frontmatter** at the very start of the document and stop
  rendering it as a rule plus a heading.
- **Hidden by default.** Every tab opens with its frontmatter hidden, including
  at launch. The rest of the document starts at the top of the editor.
- **Toggle per tab.** "Toggle Frontmatter" shows or hides the frontmatter of the
  active tab only. Other tabs keep their own state. The state lives as long as
  the tab and is never saved.
- **Shortcut and menu.** `Mod-Shift-m` (Ctrl+Shift+M / ⌘⇧M) on both platforms,
  plus **View › Toggle Frontmatter** in a new View menu in the macOS menu bar.
- **Property view when shown.** Each `key: value` line renders as a row with
  the key in a label column and the value beside it. The line with the cursor
  shows its raw YAML, like every other line in the live preview.
- **Starting frontmatter.** Toggling on in a file with no frontmatter inserts an
  empty block at the top, with the cursor in it, ready to type.
- **Peeking never dirties a file.** Toggling off removes a block that the toggle
  inserted, as long as it's still empty, so the tab is clean again.

## Non-goals

- Form controls: text boxes, tag chips, add/remove-key buttons, date pickers.
  This is approach B below; it could come later on top of this.
- YAML validation or error messages. Invalid YAML still shows and edits as
  text.
- TOML (`+++`) or other frontmatter formats.
- Remembering visibility across launches, or a global (all tabs) toggle.
- A menu bar on Windows (Windows stays menu-less; it gets the shortcut).
- A check mark or changing title on the macOS menu item. It is a plain item.

## Anti-goals

- Changing any bytes except what the user types, and the toggle's own
  insertion and removal of an empty block. Showing, hiding and rendering
  frontmatter never touches the text.
- Typing that lands inside hidden frontmatter, where the user can't see it.
- A block hiding while the user is typing in it.

## Approaches

- **A. Rows over the real text (chosen by the user).** The frontmatter lines
  stay ordinary editor lines. Decorations draw them as two columns, the way
  grid tables already work. Editing is plain typing, so byte-exact saving holds
  by construction. Lists, nested keys and multi-line values still show and edit
  as indented text. Least code, and consistent with the rest of the editor.
- **B. A form, like Obsidian's Properties.** A widget with text boxes, tag
  chips and add/remove buttons, writing values back into the text. Nicest to
  look at, but undo, focus and YAML quoting must be handled by hand (typing
  `: ` or `#` into a plain value can break the YAML), and it is the most code.
  Rejected for now: risks the byte-exact promise and the lightweight priority.
- **C. Read-only view, click to edit raw.** Simpler than B, but A already gives
  a raw line under the cursor, so C adds nothing.

## Design

### What counts as frontmatter

- The document's first line is `---` (trailing spaces or tabs allowed). A BOM
  is already removed by the codec, so it doesn't interfere.
- The block ends at the first later line that is `---` or `...` (trailing
  spaces or tabs allowed). The block runs from the start of the document to the
  end of that closing line.
- No closing line: it isn't frontmatter, and the text renders as ordinary
  Markdown, as today.
- An empty block (`---` directly followed by `---`) is frontmatter.
- The Markdown parser gets a small block extension (a `@lezer/markdown`
  `BlockParser`, no new dependency) that produces a frontmatter node only at
  document position 0. Its content isn't parsed as Markdown, so nothing inside
  it renders as a link, heading or emphasis.

### Hidden (default)

- The whole block, including the closing line's line break, is replaced by
  nothing. It comes from a `StateField` (block decorations must come from one,
  as with images) and is atomic.
- **No selection end may sit inside a hidden block.** Any cursor or selection
  position before the block's end moves to the block's end. So the cursor of a
  newly opened tab starts on the first visible line, typing never lands inside
  the block, and Select All followed by Delete leaves the frontmatter alone.
- **A block with no line break after its closing line** (the file ends right
  after the closing `---`) is always shown, whatever the toggle says. Hiding it
  would leave the cursor only at the end of the hidden closing line, where the
  first keystroke would break the fence. Such a file has nothing else to show
  anyway. *(Builder-check answer; my call.)*
- **A user edit that would touch the hidden block is dropped as a whole**, not
  just its hidden part: keeping half of a compound edit (Alt-Up, drag and
  drop) would add bytes the user never typed. Reloads, undo/redo and the
  toggle itself may still change it. *(Final review.)*
- **A block shown only because no line break follows it stays shown** when the
  user types after it (for example presses Enter at the end of the file).
  *(Final review.)*
- A file reloaded from disk keeps its tab's visibility. Undo or a reload that
  changes the frontmatter is fine: the field recomputes the block.
- **A block the user types into existence becomes visible.** If a user edit
  turns the top of the document into frontmatter (for example typing the
  closing `---`), that tab switches to visible, so the block doesn't vanish
  under the cursor. Opening and reloading files never do this.

### Shown

- The section sits above the document, set apart by a subtle frame or
  background. The fence lines draw as its top and bottom edges, their `---`
  hidden unless the cursor is on them.
- A **top-level key line** (`key: value`, the key starting at column 0) renders
  as a row: the key in a muted label column, the `:` and the space after it
  hidden, the value in the value column. The label column is as wide as the
  longest key (laid out like grid table rows).
- **Every other line** (indented list items like `  - a`, nested keys,
  comments, continuation lines of multi-line values, blank lines) renders in
  the value column as its raw text, with an empty label.
- The line with the cursor shows its raw YAML, as elsewhere. Each frontmatter
  line reveals on its own; the block is not revealed as a whole.
- Values aren't styled as Markdown.

### Toggle

- A new app command `"frontmatter"`. `keyCommand` maps `Mod-Shift-m` to it
  (calling `preventDefault`, so the macOS menu doesn't fire it twice). With no
  tab open it does nothing.
- Visibility is a boolean `StateField` in each tab's `EditorState`, default
  hidden. Because every tab already has its own state, per-tab behaviour comes
  for free.
- **Toggle on, frontmatter exists:** show it and scroll it into view. The
  cursor stays where it is.
- **No frontmatter (also when shown but its closing fence was deleted):** insert `---\n\n---\n` at the start of the
  document in one undoable transaction, put the cursor on the empty middle line
  and show it. The tab remembers that the toggle inserted this block. Saving
  writes the file's usual line ending, as for any typed line break.
- **Toggle off:** if the toggle inserted the block and its content is still
  empty or whitespace only, remove the whole block in one transaction. The tab
  is then clean again if it was clean before, because dirty state compares the
  text with the saved text. Otherwise just hide it.
- **The inserted block is a real edit (user's decision).** While it's there the
  tab shows the unsaved dot, closing asks Save or Don't save, a change on disk
  warns instead of reloading, and `Mod-s` writes the block to the file.
  `OpenDocument`, the close prompts and the disk logic don't change. Saving
  clears the "inserted by the toggle" flag, so toggling off after a save only
  hides the block.
- **Undo:** the toggle's insert and remove are ordinary undoable edits, and
  the visibility and "inserted by the toggle" state travel with the history
  (CodeMirror `invertedEffects`). Undo after toggle-on removes the block and
  hides again; undo after toggle-off's removal brings the block back shown. A
  plain toggle with no edit (show or hide an existing block) is not an undo
  step. *(Builder-check answer; my call.)*
- **macOS menu:** `menu.rs` gets a `"frontmatter"` command and a View menu
  between Edit and Window with one item, "Toggle Frontmatter"
  (`CmdOrCtrl+Shift+M`). The existing Rust tests for the menu commands are
  extended.

### Docs

- README: a line next to the other shortcuts, and View in the macOS menu list.
- CLAUDE.md, Behavior: one line on frontmatter (hidden by default, per-tab
  toggle).
- `dev/sample.md`, or a second sample opened by the harness, gets a frontmatter
  block so the browser harness can show it.

## Left to the builder

- Node names and the exact split between parser extension, `StateField` and
  the live-preview plugin.
- Exact styling: colours, frame, spacing, label alignment. Match the existing
  table and code-block look; check light and dark if the app has both.
- How "the toggle inserted this block" is tracked (for example, a flag in the
  visibility field cleared when the block is removed or no longer at the start).
- Tests: parser recognition cases (closed, unclosed, empty, `...` fence,
  trailing whitespace, `---` not on line 1), hidden-block selection clamping,
  toggle insert and remove, the typed-into-existence case, and the menu command
  in Rust.
