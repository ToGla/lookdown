# Bundle core: design

Status: approved 2026-12-04. Size: project.

## Intent

lookdown grows from a single-file Markdown editor into a small, portable
alternative to Obsidian, and it is also a learning project for its author.
The base format is OKF (Open Knowledge Format, https://okf.md/, v0.3): a
folder ("bundle") of Markdown files, where a file whose frontmatter has a
`type` is a "concept". The long-term idea is a very small core, as small as
OKF itself, that plugins later shape into narrow, purpose-built tools (a
second brain, a project tracker, a CMS, system charts) instead of one big
general tool.

This document covers the first of two projects: the **bundle core**. The
plugin system is the second project and gets its own design later, once the
core is in use. A second brain is the first real target, and it needs little
beyond this core.

## Goals

- **Open Folder.** A new command, `Mod-Shift-o` and "Open Folder…" in the
  macOS File menu (under Open…), shows the native folder picker. The chosen
  folder becomes the window's bundle and a file tree appears on the left.
- **One bundle per window.** Opening another folder replaces the tree. Open
  tabs stay open. Files outside the bundle can still be open in tabs. A file
  arriving while a bundle is open (Finder, Explorer, second instance, drop,
  Open…) becomes another tab; the tree stays.
- **Close Folder** (macOS File menu, and a button in the tree's header; no
  key) closes the tree, stops the watcher and forgets the saved bundle.
  Tabs stay open. *(Claude's call during review; the user can veto.)*
- **File tree.**
  - Shows folders and `.md` files. Hides entries whose name starts with `.`
    and every other file type. `index.md` and `log.md` show like any file.
  - Labels are file names (without `.md`), not frontmatter titles, so the
    tree never reads file contents.
  - Folders sort before files, each alphabetically (case-insensitive).
  - Folders are collapsible; a folder's entries are listed when it is first
    expanded. The bundle root starts expanded.
  - Clicking a file opens it through the normal open path (`openPaths`),
    which already focuses a file that is open. The active tab's file is
    highlighted in the tree.
  - The panel can be hidden and shown with `Mod-Shift-e` (also a macOS View
    menu item). Hidden state is remembered.
  - The tree stays current through a file watcher (see Decided how).
- **New concept.** A "New" action in the tree (a button at the bottom, which
  creates in the root, and a per-folder action that creates in that folder)
  asks for a name inline, appends `.md` if missing, creates an empty file
  with the existing `create_file` command (which never overwrites) and opens
  it. If the name exists, it says so and does nothing.
- **Links between concepts.** Mod+click on a link whose target is a local
  `.md` file (not `http:`, `https:`, `mailto:`) opens it in a tab, or focuses
  its tab. Resolution follows OKF v0.3:
  - a leading `/` resolves from the bundle root, and only when the current
    file is inside the open bundle (otherwise the link does nothing);
  - any other path resolves from the current file's folder;
  - `#fragment` and `?query` parts are dropped; percent-encoding is decoded;
  - a target that does not exist shows a status message ("No such file:
    …"), never an error dialog. OKF says broken links are normal.
  Links to non-`.md` local files do nothing in this project.
- **OKF header.** When a tab's frontmatter has a non-empty `type`, a line
  above the text shows `type · title`, with the `description` below it in a
  muted style. It shows whether the frontmatter is hidden or shown. It is
  read-only; editing happens in the frontmatter. Without `type`, there is no
  header and the file looks exactly as today.
- **Startup: one-click reopen, never automatic.** Every launch starts as
  today: no tree, no bundle, no watcher. When a last bundle is remembered
  and its folder still exists, the empty page offers it as one click
  ("Reopen acme-brain"); if the folder is gone, the offer is not shown and
  the saved path is forgotten. Chosen by the user over automatic reopening:
  on macOS a Finder open delivers its file after startup
  (`RunEvent::Opened`), so "no file at startup" cannot be known in time, and
  guessing would either delay startup or load a tree on a plain file open.

## Non-goals

- Plugins of any kind (the next project).
- Rename, move, delete in the tree. Users do those in Finder or Explorer;
  the watcher picks them up. Rename with link rewriting is its own later
  decision.
- A `type:` stub or templates for new concepts.
- Detecting a bundle automatically when a single file is opened. Possible
  later for bundles whose root `index.md` declares `okf_version`.
- OKF validation, index generation, `log.md` handling, graph views, search.
- Several bundles in one window, or several windows.
- Showing frontmatter titles in the tree.
- Replacing the 2-second poll that detects changes to open files.

## Anti-goals

- **The single-file editor must stay as fast and simple as it is.** Opening
  a file from Finder must not load a tree, start a watcher, or wait for
  anything bundle-related.
- **Never re-serialize or touch files the user did not edit.** Nothing in
  this project writes to a file except creating an empty new one.
- **Never require OKF.** A folder of plain Markdown with no frontmatter is a
  fine bundle.
- **Not Obsidian.** No feature goes in because "Obsidian has it"; the core
  stays small enough that plugins carry specific uses.

## Constraints

- Existing hard constraints in CLAUDE.md stay: byte-exact saves, encoding
  preserved, cross-platform (Windows and macOS), `Mod-` keybindings, keys the
  page handles call `preventDefault` on macOS.
- Rust stays a thin file layer. New Rust: listing a folder and the watcher.
- New OS needs go into `Host`, `tauriHost()` and `FakeHost` together, and
  are unit-tested through `App` with `FakeHost`.
- CLAUDE.md changes with this project: the out-of-scope line about file
  tree, sidebar and workspaces is replaced by "keep it light and flexible:
  push back on additions that hurt startup time, binary size or
  simplicity"; the architecture line "there is no Rust file watcher" is
  rewritten to say the watcher serves the bundle tree only.
- Tauri config changes (capabilities for the folder picker, if needed) mean
  updating the config tests in `src-tauri/src/lib.rs`.

## Approaches

How the tree stays current with the disk:

- **A. List one folder at a time, poll expanded folders** on the existing
  2-second poll. Thinnest Rust, no new dependency, changes show within 2 s.
- **B. File watcher in Rust** (`notify`). Instant updates; adds a
  dependency, some binary size, and platform differences in events.
- **C. Read the whole tree recursively** and re-read on each poll. Simplest
  code, slow on large bundles, reads folders never opened.

**Chosen: B**, by the user. Folders are still listed lazily (as in A); the
watcher tells the frontend which folders changed.

## Decided how

- **Rust**
  - `list_dir(path) -> Vec<Entry>` with `{ name, isDir }`, unfiltered and
    unsorted; filtering and sorting are frontend logic (pure, tested).
  - `watch_bundle(root)` starts one recursive watcher (replacing any
    previous one); `unwatch_bundle()` stops it. Events are debounced
    (about 200 ms, e.g. `notify-debouncer-mini`) and sent to the frontend as
    a `bundle-changed` event carrying the set of parent folders that
    changed. Events under any path segment starting with `.` (such as
    `.git`) are dropped in Rust, so `git` activity does not flood the
    frontend.
  - If the watcher fails to start, the tree still works and refreshes on
    window focus; a status message says live updates are off.
- **Frontend**
  - Pure logic in `src/bundle/` (tree model: expanded set, entries per
    folder, filtering, sorting; link resolution; OKF header fields), plain
    DOM in `src/ui/tree.ts` and the header next to the editor.
  - On `bundle-changed`, re-list only the changed folders that are loaded.
  - The OKF header reads `type`, `title`, `description` from the
    frontmatter that `findFrontmatter` already locates; it updates as the
    frontmatter is edited.
  - The last bundle path and the panel's hidden state are kept in the
    webview's `localStorage`, behind `Host` (`FakeHost` keeps them in
    memory).
- **Dev harness:** `FakeHost` gains folders, so `/dev/app.html?bundle=/dev`
  opens a fake bundle; `window.__devHost` can add and remove files and
  fires `bundle-changed`.

## Left to the builder

- Exact layout, widths and styling of the tree and header, within the
  existing look.
- Tree keyboard navigation beyond what the browser gives for free.
- The inline name prompt's look, and the error text wording.
- Whether `Mod-Shift-e` needs a different key if it clashes on a platform.
- Splitting into tasks and the order of work.
