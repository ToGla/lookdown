# Bundle Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** lookdown can open a folder as an OKF bundle: a file tree kept current by a watcher, a "New" action, Mod+click links between `.md` files, and an OKF header line, while single-file opening stays exactly as today.

**Architecture:** Rust gains `list_dir` and one recursive `notify` watcher that emits `bundle-changed { root, dirs }`. Everything else is frontend: pure logic in `src/bundle/` (tree model, link resolution, OKF header) and `src/tabs/paths.ts` (path helpers), driven by `App` through new `Host` methods, rendered by plain-DOM `src/ui/tree.ts` and `src/ui/okf-header.ts`.

**Tech Stack:** Tauri 2, Rust (`notify-debouncer-mini`, `tempfile` in tests), TypeScript, CodeMirror 6, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-bundle-core-design.md`

## Global Constraints

- Launching never opens a bundle, starts a watcher or lists a folder before the startup files are open. The reopen offer is checked only after the first drain, and only when no tab is open.
- No file is ever written except by `create_file` (which never overwrites) and the existing save path.
- Every `Host` addition goes into `Host`, `tauriHost()` and `FakeHost` together.
- Commands (exact names): `openFolder`, `closeFolder`, `toggleTree`. Keys: `Mod-Shift-o` → `openFolder`, `Mod-Shift-e` → `toggleTree`. `closeFolder` has no key.
- macOS menu: File gets "Open Folder…" (`CmdOrCtrl+Shift+O`) under "Open…" and "Close Folder" (no accelerator); View gets "Toggle File Tree" (`CmdOrCtrl+Shift+E`).
- Settings keys (in `localStorage` behind `Host`, prefixed `lookdown.`): `lastBundle` (absolute path), `treeHidden` (`"1"` or absent).
- Tree: folders and files ending `.md` (case-insensitive) only; names starting `.` hidden; folders first, then files, each sorted case-insensitively (`localeCompare` with `sensitivity: "base"`); file labels drop `.md`.
- Status copy, exactly:
  - `No such file: <path>`
  - `<name> already exists.`
  - `A name can't contain / or \.`
  - `Could not open folder <path>: <error>`
  - `Could not list <path>: <error>`
  - `Could not create <path>: <error>`
  - `Could not show the folder dialog: <error>`
  - `Live folder updates are off: <error>`
- Empty page reopen button text: `Reopen <folder name>`.
- Paths keep their native separators: joins use the separator the base path already uses.
- Watcher drops events whose path below the root has any segment starting with `.`. Debounce 200 ms.

## Review Focus

1. **Bundle root reached through a symlink or `/var` → `/private/var` on macOS**: FSEvents reports canonical paths, the tree keys are the picked paths. Changes must still refresh the tree (Task 4 test `changed_dirs_maps_canonical_paths_back_to_the_picked_root`).
2. **A Windows bundle whose case differs between the dialog and the event** (`C:\Notes` vs `c:\notes`): changed folders are matched with `pathKey(…, caseInsensitive)` (Task 5 test `bundle-changed matches folders case-insensitively on Windows`).
3. **An expanded folder is deleted in Finder**: re-listing its parent removes it and every loaded descendant, and later events for it do not try to list it (Task 2 test `setEntries prunes vanished folders and their descendants`).
4. **Events from a previous bundle arrive after Open Folder switched bundles**: they are ignored by `root` (Task 5 test `bundle-changed for another root is ignored`).
5. **Mod+click on `[x](notes.md#part)` or `[x](my%20note.md)`**: the fragment is dropped and the name decoded, so the right file opens (Task 1 tests `drops fragment and query` and `decodes percent-encoding`).

---

### Task 1: Path helpers and link resolution

**Files:**
- Modify: `src/tabs/paths.ts`, `src/tabs/paths.test.ts`
- Create: `src/bundle/links.ts`, `src/bundle/links.test.ts`
- Modify: `src/preview/links.ts`, `src/preview/links.test.ts`

**Interfaces:**
- Produces (`src/tabs/paths.ts`):
  - `childPath(dir: string, name: string): string`: joins with `\` when `dir` contains `\` and no `/`, else `/`; no doubled separator when `dir` ends with one.
  - `resolvePath(base: string, relative: string): string`: `relative` against directory `base`, `.`/`..` collapsed (via the existing `parse`), joined with `base`'s separator (same rule as `childPath`).
  - `isInside(path: string, root: string, caseInsensitive: boolean): boolean`: true for `root` itself and anything below it, compared by `pathKey`, never by plain prefix (`/a/bc` is not inside `/a/b`).
- Produces (`src/preview/links.ts`): `isLocalMarkdownLink(url: string): boolean`: no URL scheme (a drive letter `C:` is not a scheme) and the path part before `?`/`#` ends with `.md` (case-insensitive). `followableUrl(url: string): boolean` = `isOpenableUrl(url) || isLocalMarkdownLink(url)`.
- Produces (`src/bundle/links.ts`): `resolveConceptLink(docPath: string, url: string, bundleRoot: string | null, caseInsensitive: boolean): string | null`.

- [ ] **Step 1: Write the failing tests**

`paths.test.ts`:
```ts
it("childPath keeps the directory's separator", () => {
  expect(childPath("/b/notes", "a.md")).toBe("/b/notes/a.md");
  expect(childPath("/b/notes/", "a.md")).toBe("/b/notes/a.md");
  expect(childPath("C:\\b\\notes", "a.md")).toBe("C:\\b\\notes\\a.md");
});
it("resolvePath collapses dots with the base's separator", () => {
  expect(resolvePath("/b/x", "../y/z.md")).toBe("/b/y/z.md");
  expect(resolvePath("C:\\b\\x", "./z.md")).toBe("C:\\b\\x\\z.md");
});
it("isInside compares whole segments", () => {
  expect(isInside("/a/b/c.md", "/a/b", false)).toBe(true);
  expect(isInside("/a/b", "/a/b", false)).toBe(true);
  expect(isInside("/a/bc/x.md", "/a/b", false)).toBe(false);
  expect(isInside("C:\\A\\b.md", "c:\\a", true)).toBe(true);
});
```

`preview/links.test.ts`:
```ts
it("local .md links are followable, others are not", () => {
  expect(followableUrl("notes.md")).toBe(true);
  expect(followableUrl("/tables/users.MD#cols")).toBe(true);
  expect(followableUrl("C:\\x\\a.md")).toBe(true);
  expect(followableUrl("https://x.dev/a.md")).toBe(true); // web, via isOpenableUrl
  expect(followableUrl("image.png")).toBe(false);
  expect(followableUrl("ftp://x/a.md")).toBe(false);
  expect(followableUrl("")).toBe(false);
});
```

`bundle/links.test.ts` (`describe("resolveConceptLink")`):
```ts
const doc = "/b/tables/orders.md";
it("relative paths resolve from the file's folder", () =>
  expect(resolveConceptLink(doc, "customers.md", "/b", false)).toBe("/b/tables/customers.md"));
it("../ climbs", () => expect(resolveConceptLink(doc, "../metrics/m.md", "/b", false)).toBe("/b/metrics/m.md"));
it("/ resolves from the bundle root", () =>
  expect(resolveConceptLink(doc, "/metrics/m.md", "/b", false)).toBe("/b/metrics/m.md"));
it("/ outside a bundle gives null", () => expect(resolveConceptLink(doc, "/m.md", null, false)).toBeNull());
it("/ from a file outside the open bundle gives null", () =>
  expect(resolveConceptLink("/other/a.md", "/m.md", "/b", false)).toBeNull());
it("drops fragment and query", () => expect(resolveConceptLink(doc, "c.md?x=1#part", "/b", false)).toBe("/b/tables/c.md"));
it("decodes percent-encoding", () => expect(resolveConceptLink(doc, "my%20note.md", "/b", false)).toBe("/b/tables/my note.md"));
it("keeps Windows separators", () =>
  expect(resolveConceptLink("C:\\b\\t\\o.md", "/m/x.md", "C:\\b", true)).toBe("C:\\b\\m\\x.md"));
it("non-.md and web links give null", () => {
  expect(resolveConceptLink(doc, "a.png", "/b", false)).toBeNull();
  expect(resolveConceptLink(doc, "https://x/a.md", "/b", false)).toBeNull();
});
it("a UNC document gives null", () => expect(resolveConceptLink("//host/s/a.md", "b.md", null, false)).toBeNull());
```

- [ ] **Step 2: Run `pnpm test src/tabs/paths.test.ts src/preview/links.test.ts src/bundle/links.test.ts`.** Expected: FAIL, the functions are not exported.

- [ ] **Step 3: Implement the three path helpers, `isLocalMarkdownLink` and `followableUrl`, then `resolveConceptLink`.** `resolveConceptLink` returns null unless `isLocalMarkdownLink(url)`. It strips `?…`/`#…` and decodes with `decodeURIComponent`, keeping the raw text if decoding throws. A leading `/` or `\` uses `childPath`-style joining of `bundleRoot` with the rest, and only when `isInside(docPath, bundleRoot, …)`. Otherwise it uses `resolvePath(parentPath-of-docPath, url)`. Return null when `docPath` starts with two separators, the same rule as `image-path.ts`.

- [ ] **Step 4: Run the same tests and `pnpm exec tsc`.** Expected: PASS, no type errors.

- [ ] **Step 5: Commit** `feat: path helpers and concept link resolution`.

---

### Task 2: Tree model

**Files:**
- Create: `src/bundle/tree.ts`, `src/bundle/tree.test.ts`

**Interfaces:**
- Consumes: `childPath`, `pathKey` (Task 1 / existing).
- Produces:
```ts
export interface DirEntry { name: string; isDir: boolean }
export interface TreeNode { path: string; label: string; isDir: boolean; expanded: boolean; children: TreeNode[] }
export function visibleEntries(entries: readonly DirEntry[]): DirEntry[];
export class BundleTree {
  constructor(root: string, caseInsensitive: boolean);
  readonly root: string;
  /** Root starts expanded. */
  isExpanded(dir: string): boolean;
  setExpanded(dir: string, expanded: boolean): void;
  /** Filtered + sorted; folders that vanished lose their loaded entries and expanded state, recursively. */
  setEntries(dir: string, entries: readonly DirEntry[]): void;
  isLoaded(dir: string): boolean;
  /** Loaded folders whose key matches one of `dirs` (pathKey comparison). */
  loadedAmong(dirs: readonly string[]): string[];
  loadedDirs(): string[];
  /** The root's children, nested through expanded and loaded folders. */
  nodes(): TreeNode[];
}
```

- [ ] **Step 1: Write the failing tests**
  - `visibleEntries filters and sorts`: input `[{b.md,f},{.git,d},{Zeta,d},{a.MD,f},{img.png,f},{alpha,d},{.hidden.md,f}]` gives names `["alpha","Zeta","a.MD","b.md"]`.
  - `root starts expanded, others collapsed`.
  - `nodes nests expanded loaded folders`: root has `notes/` and `a.md`, `notes/` loaded with `b.md`. Collapsed gives `[notes (children []), a]`. Expanded gives `notes.children` `[b]`, with labels `a` and `b` (no `.md`) and paths built with `childPath`.
  - `setEntries prunes vanished folders and their descendants`: load root `[x/]`, load `x` `[y/]`, load `y`, expand both, then `setEntries(root, [])`. `isLoaded(x)` and `isLoaded(y)` are false, `isExpanded(x)` is false, and `loadedDirs()` equals `[root]`.
  - `loadedAmong matches by pathKey`: with `caseInsensitive=true`, a loaded `C:\Notes\a` is matched by `c:\notes\A`.
- [ ] **Step 2: Run `pnpm test src/bundle/tree.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement** `tree.ts`. Store entries and the expanded set in `Map`s keyed by `pathKey`, and keep the original path for output.
- [ ] **Step 4: Run the tests and `pnpm exec tsc`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: bundle tree model`.

---

### Task 3: OKF header fields

**Files:**
- Create: `src/bundle/okf.ts`, `src/bundle/okf.test.ts`

**Interfaces:**
- Consumes: `findFrontmatter(doc: Text): FrontmatterBlock | null` (`src/preview/frontmatter.ts`).
- Produces: `export interface OkfHeader { type: string; title: string; description: string }` and `export function okfHeader(doc: Text): OkfHeader | null`. It returns null when there's no frontmatter or `type` is missing or empty. `title` and `description` are `""` when absent.

- [ ] **Step 1: Write the failing tests** (build docs with `Text.of(str.split("\n"))`):
  - `reads type, title and description`: `---\ntype: Metric\ntitle: Revenue\ndescription: Monthly revenue\n---\n# x` gives `{type:"Metric", title:"Revenue", description:"Monthly revenue"}`.
  - `no type gives null`: `---\ntitle: A\n---`.
  - `empty type gives null`: `---\ntype:\n---`.
  - `strips matching quotes`: `type: "BigQuery Table"` and `title: 'It''s'` give `BigQuery Table` and `It's`.
  - `ignores nested and list lines`: `  type: Nested` under a `meta:` key is not the top-level type.
  - `folded description joins indented lines`: `description: >\n  one\n  two` gives `one two`.
  - `no frontmatter gives null`.
- [ ] **Step 2: Run `pnpm test src/bundle/okf.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement** `okfHeader`. Read only top-level `key: value` lines inside the block, using the same key pattern as `frontmatter-rows.ts`. A value of `>` or `|` (optionally with `-`) takes the following more-indented lines joined by a space. This is not a YAML parser; anything else is read as plain text.
- [ ] **Step 4: Run the tests and `pnpm exec tsc`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: OKF header fields`.

---

### Task 4: Rust folder listing and watcher, Host methods

**Files:**
- Modify: `src-tauri/Cargo.toml` (add `notify-debouncer-mini`, the latest release on crates.io, default features)
- Create: `src-tauri/src/bundle.rs` (listing, watcher state, commands, tests)
- Modify: `src-tauri/src/lib.rs` (`mod bundle;`, `.manage(bundle::BundleWatch::default())`, register commands)
- Modify: `src/native.ts`, `src/host.ts`, `src/test-host.ts`, `src/host.test.ts`

**Interfaces:**
- Produces (Rust, `bundle.rs`):
  - `#[derive(Serialize)] #[serde(rename_all = "camelCase")] pub struct Entry { name: String, is_dir: bool }`
  - `fn list(path: &Path) -> Result<Vec<Entry>, String>`: unfiltered and unsorted. Entries whose names aren't UTF-8 are skipped. Symlinks report their target's kind. Errors are `"{path}: {e}"`.
  - `#[tauri::command(async)] pub fn list_dir(path: String) -> Result<Vec<Entry>, String>`. Not gated by `check_local`, like `file_stamp`: it only gets the picked folder and paths below it.
  - `pub fn changed_dirs(root: &Path, canonical_root: &Path, paths: &[PathBuf]) -> Vec<String>`. For each event path, take its path relative to `canonical_root` (falling back to `root`). Paths outside both are dropped, as are paths with any relative segment starting with `.`. Rebuild the path on `root`, take its parent (the root's own changes give `root`), stringify, dedupe and sort.
  - `#[derive(Default)] pub struct BundleWatch(Mutex<Option<Debouncer<RecommendedWatcher>>>)`.
  - `#[tauri::command] pub fn watch_bundle(app: AppHandle, state: State<BundleWatch>, root: String) -> Result<(), String>`: replaces any existing watcher with a recursive watch on `root` (200 ms debounce). Each batch emits `bundle-changed` with `{ root, dirs }` (camelCase), skipped when `dirs` is empty. `canonical_root` comes from `std::fs::canonicalize(&root)`, or `root` if that fails.
  - `#[tauri::command] pub fn unwatch_bundle(state: State<BundleWatch>)`: drops the watcher.
- Produces (TS `Host`; `DirEntry` from Task 2):
```ts
/** Native folder picker; null when cancelled. */
pickFolder(): Promise<string | null>;
listDir(path: string): Promise<DirEntry[]>;
/** Rejects when the watcher could not start. */
watchBundle(root: string): Promise<void>;
unwatchBundle(): Promise<void>;
onBundleChanged(cb: (change: { root: string; dirs: string[] }) => void): void;
loadSetting(key: string): string | null;
saveSetting(key: string, value: string | null): void;
```
  `tauriHost`: `pickFolder` uses `open({ directory: true, multiple: false })` (already covered by `dialog:allow-open`, so capabilities don't change). Settings use `localStorage` with the `lookdown.` prefix; `null` removes the key.
- Produces (`FakeHost`): `dirs: Set<string>` (extra empty folders); `listDir` derives children from `files` and `dirs`, and throws `no such folder: <path>` when neither has anything at or below the path. Also `folderPicks: (string | null)[]`, `settings: Map<string, string>`, `watching: string | null`, `watchError: string | null`, `changeBundle(root, ...dirs)` to fire listeners, and `setFile`/`deleteFile` call `changeBundle(watching, parent)` when the file is inside `watching`.

- [ ] **Step 1: Write the failing Rust tests** in `bundle.rs` (`tempfile`):
  - `list_reports_names_and_kinds`: a dir with `a.md` and `sub/` gives both, with `is_dir` correct (compare sorted).
  - `list_of_missing_folder_is_an_error`.
  - `changed_dirs_returns_parents_once`: events `root/a.md`, `root/b.md`, `root/x/c.md` give `[root, root/x]`.
  - `changed_dirs_drops_dot_segments`: `root/.git/index` and `root/x/.cache/y` give `[]`.
  - `changed_dirs_maps_canonical_paths_back_to_the_picked_root`: `root="/var/b"`, `canonical_root="/private/var/b"`, event `/private/var/b/n/a.md` gives `["/var/b/n"]` (pure path test, no filesystem).
  - `changed_dirs_drops_paths_outside_the_root`.
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml bundle`.** Expected: FAIL (compile errors).
- [ ] **Step 3: Implement `bundle.rs`, register it in `lib.rs`, and add the dependency.**
- [ ] **Step 4: Run `cargo test --manifest-path src-tauri/Cargo.toml`.** Expected: PASS, the config tests included.
- [ ] **Step 5: Write the failing TS test** in `host.test.ts`: `FakeHost listDir derives folders from files`. With files `/b/a.md` and `/b/n/c.md` and `dirs` holding `/b/empty`, `listDir("/b")` gives (sorted) `a.md` file, `empty` dir, `n` dir. `listDir("/nope")` rejects.
- [ ] **Step 6: Implement** the native wrappers (`listDir`, `watchBundle`, `unwatchBundle`, `onBundleChanged` with `listen<{root:string;dirs:string[]}>("bundle-changed", …)`), the `Host` interface, `tauriHost` and `FakeHost`.
- [ ] **Step 7: Run `pnpm test` and `pnpm exec tsc`.** Expected: PASS.
- [ ] **Step 8: Commit** `feat: list_dir and bundle watcher`.

---

### Task 5: App opens, watches and closes a bundle

**Files:**
- Modify: `src/app.ts`, `src/app.test.ts`

**Interfaces:**
- Consumes: Task 2 `BundleTree`, Task 4 `Host` methods.
- Produces:
  - `COMMANDS` gains `"openFolder"`, `"closeFolder"`, `"toggleTree"`; `keyCommand` maps `Mod-Shift-o` to `openFolder` and `Mod-Shift-e` to `toggleTree`.
  - `export interface TreeModel { rootName: string; nodes: TreeNode[]; activePath: string | null; hidden: boolean }` and `AppModel.tree: TreeModel | null`.
  - `App.openFolder(root: string): Promise<void>`, `App.closeFolder(): Promise<void>`, `App.toggleDir(dir: string): Promise<void>` (expanding an unloaded folder lists it first).
  - `App.bundleRoot: string | null` (getter).

- [ ] **Step 1: Write the failing tests** (`describe("bundle")`, with the same setup helpers as the existing tests):
  - `keys map to folder commands`: `keyCommand({key:"O", shiftKey:true, metaKey:true,…}, true)` gives `"openFolder"`. `Ctrl+Shift+E` on Windows gives `"toggleTree"`.
  - `openFolder lists the root, watches it and saves it`: model `tree.rootName === "b"`, nodes from files, `host.watching === "/b"`, `host.settings.get("lastBundle") === "/b"`.
  - `openFolder on a missing folder shows a status and opens nothing`: status `Could not open folder /nope: …`, `tree === null`, `watching === null`.
  - `watcher failure keeps the tree with a status`: `host.watchError = "x"` gives a tree and status `Live folder updates are off: x`.
  - `run("openFolder") uses the picker; cancel does nothing`.
  - `opening another folder replaces the tree and keeps tabs`.
  - `closeFolder stops watching, forgets lastBundle, keeps tabs`.
  - `toggleDir lists and expands a folder`.
  - `bundle-changed re-lists only loaded changed folders`: after `setFile("/b/new.md")`, the nodes include `new`. A change for an unloaded folder doesn't call `listDir` for it (check `host.calls`).
  - `bundle-changed for another root is ignored`.
  - `bundle-changed matches folders case-insensitively on Windows` (`caseInsensitivePaths = true`, event dir `/B`).
  - `focus re-lists loaded folders` (covers the watcher-failed fallback).
  - `toggleTree flips hidden and saves treeHidden`. It's a no-op without a bundle. A saved `treeHidden` applies on the next `openFolder`.
  - `the active tab's path is tree.activePath`.
  - `opening a file from the queue keeps the tree` (`queuePaths` while a bundle is open).
  - `start does not touch bundles when files are queued`: no `listDir`/`watchBundle` in `host.calls`.
- [ ] **Step 2: Run `pnpm test src/app.test.ts`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the bundle state in `App`. `start()` registers `onBundleChanged`. The `onFocus` handler re-lists `tree.loadedDirs()`. `refresh()` builds `model.tree` (the JSON dedupe keeps it cheap). `run()` handles the three new commands. A listing failure on a non-root folder shows `Could not list <path>: <error>` and leaves the tree as it was.
- [ ] **Step 4: Run `pnpm test` and `pnpm exec tsc`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: open, watch and close a bundle`.

---

### Task 6: New concept, link following, OKF header model, reopen offer

**Files:**
- Modify: `src/app.ts`, `src/app.test.ts`, `src/preview/plugin.ts`, `src/editor.ts` (only if the option name changes; keep `openUrl`)

**Interfaces:**
- Consumes: Task 1 `resolveConceptLink`, `followableUrl`, `childPath`; Task 3 `okfHeader`; Task 5 bundle state.
- Produces:
  - `App.newConcept(dir: string, input: string): Promise<void>`.
  - `export function conceptFileName(input: string): { name: string } | { error: "empty" | "separator" }`, exported from `src/bundle/tree.ts`: trimmed; empty gives `{error:"empty"}` (newConcept then does nothing), a name containing `/` or `\` gives `{error:"separator"}`, otherwise `{ name: withMarkdownExtension(trimmed) }`.
  - `App.followLink(tab: Tab, url: string): Promise<void>` (public, so tests call it with `app.active!`).
  - `AppModel.header: OkfHeader | null` (active tab only).
  - `AppModel.reopen: string | null` (the folder name to offer). `App.reopenBundle(): Promise<void>`.
  - `livePreviewPlugin`'s `modLink` accepts `followableUrl(url)` instead of `isOpenableUrl(url)` for text links (image `data-ld-href` is unchanged). The `openUrl` option now receives local `.md` links too.

- [ ] **Step 1: Write the failing tests**
  - `conceptFileName`: `" idea "` gives `{name:"idea.md"}`, `"a.md"` gives `{name:"a.md"}`, `"  "` gives `{error:"empty"}`, `"x/y"` and `"x\\y"` give `{error:"separator"}` (in `tree.test.ts`).
  - `newConcept creates, expands, opens`: `newConcept("/b/n", "idea")` creates `/b/n/idea.md` (empty), the active tab is that path, and `/b/n` is expanded.
  - `newConcept on an existing name does nothing but say so`: status `idea.md already exists.`, no new tab, no write.
  - `newConcept with a separator shows the rule`: status `A name can't contain / or \.`
  - `followLink sends web URLs to host.openUrl`: `followLink(app.active!, "https://x.dev")` gives `host.opened` `["https://x.dev"]`.
  - `followLink opens a relative .md link in a tab`.
  - `followLink focuses an already open file`: no second tab.
  - `followLink on a missing file shows No such file`: `No such file: /b/tables/gone.md`, no tab.
  - `followLink with / outside a bundle does nothing`: no status, no tab.
  - `header shows for a concept and updates on edit`: open a file with `type: Metric` and the header model matches. Dispatch an edit changing `Metric` to `Table` and `model.header.type === "Table"`. A file without frontmatter gives `header === null`.
  - `reopen offer appears after start when nothing is open`: settings `lastBundle=/b` with `/b` existing gives `model.reopen === "b"`, and `watching === null` (not opened).
  - `reopen offer is not checked when files were queued`: no `listDir` in `calls`.
  - `missing last bundle is forgotten`: `lastBundle=/gone` gives `reopen === null` and the setting is removed.
  - `reopenBundle opens it`: tree present, `reopen === null`.
- [ ] **Step 2: Run `pnpm test`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `tabState` passes `openUrl: (url) => void this.followLink(tab, url)` (bound to the tab, as `docPath` is). `isOpenableUrl` goes to `host.openUrl` with the existing error status. Otherwise `resolveConceptLink`: null does nothing, `fileStamp === null` gives `No such file: <path>`, else `openPaths([path])`. Compute the header in `refresh()` from the shown view's state (`this.view.state` when the active tab is shown). The reopen check runs in `start()` after `drain()` resolves and only when `tabs.length === 0`, using `listDir(lastBundle)` to test existence.
- [ ] **Step 4: Run `pnpm test` and `pnpm exec tsc`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: new concept, concept links, OKF header, reopen offer`.

---

### Task 7: Tree, header and reopen UI

**Files:**
- Create: `src/ui/tree.ts`, `src/ui/okf-header.ts`
- Modify: `index.html` (add `<aside id="tree" hidden></aside>` beside `#app`, inside a new row container), `src/styles.css`, `src/ui/empty.ts`, `src/main.ts`, `src/app.ts` (`startApp` root gains `tree: HTMLElement`; render wiring)
- Modify: `dev/app.html` if it has its own markup, and `dev/app.ts`: `?bundle=/dev` calls `openFolder("/dev")` after start; `pickFolder` asks with `window.prompt` like `pickFiles`; `__devHost.change(...dirs)` fires `bundle-changed` for the open root; document both in its header comment

**Interfaces:**
- Consumes: `TreeModel`, `OkfHeader`, `AppModel.reopen`; `App.toggleDir`, `App.openPaths`, `App.newConcept`, `App.closeFolder`, `App.reopenBundle`.
- Produces:
  - `createTree(parent: HTMLElement, actions: { toggle(dir: string): void; open(path: string): void; create(dir: string, name: string): void; close(): void }): { render(model: TreeModel | null): void }`.
  - `createOkfHeader(parent: HTMLElement): { render(header: OkfHeader | null): void }`: `type · title` on one line (`type` alone when there's no title), the description below in a muted style, hidden when null.
  - `createEmptyPage(parent, isMac, reopen: () => void)` with `show(visible: boolean, reopenName: string | null)`: a `Reopen <name>` button under the existing text when `reopenName` is set.

- [ ] **Step 1: Build the three UI pieces.** The tree header has the folder name and a Close button (`title="Close Folder"`). Rows are buttons: a folder toggles, a file opens, and the active path gets `aria-current="true"`. Each folder row has a `+` button (visible on hover and focus). "+ New" at the bottom creates in the root. "New" shows an inline `<input>`: Enter submits through `create`, Escape or blur cancels. Hidden or null hides `#tree`. There's no DOM in Vitest, so there are no unit tests here; the logic is already tested in Tasks 2, 5 and 6.
- [ ] **Step 2: Wire `startApp`**, update `src/main.ts`, and add the harness switches listed above.
- [ ] **Step 3: Verify in the harness.** Run `pnpm dev` and open `/dev/app.html?open=&bundle=/dev`. Check that the tree shows `frontmatter` and `sample` (plus folders), that clicking opens them, that `Mod-Shift-e` hides and shows the tree, that `frontmatter.md` shows its header (add `type: Reference` to `dev/frontmatter.md` if it has no `type`), that "+ New" creates and opens a file, and that `__devHost.edit("/dev/zz.md", "x")` makes `zz` appear. Reload with `?open=` only: the empty page offers `Reopen dev`. Take a screenshot.
- [ ] **Step 4: Run `pnpm test`, `pnpm exec tsc` and `pnpm build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: file tree, OKF header and reopen UI`.

---

### Task 8: macOS menu and docs

**Files:**
- Modify: `src-tauri/src/menu.rs` (COMMANDS array to 13 entries and its test list; File items "Open Folder…" `CmdOrCtrl+Shift+O` under "Open…" and "Close Folder" with no accelerator, so `MenuItem::with_id(…, None::<&str>)`; View item `toggleTree` "Toggle File Tree" `CmdOrCtrl+Shift+E`)
- Modify: `CLAUDE.md`: replace the out-of-scope line with "**Keep it light and flexible:** push back on additions that hurt startup time, binary size or simplicity. Plugins (later) carry specific uses." Rewrite the architecture line to say the Rust `notify` watcher serves only the bundle tree, and that open files are still polled (`POLL_MS`). Add `src/bundle/` and `src-tauri/src/bundle.rs` to Layout, the folder commands to Behavior, and `?bundle=` to Verifying.

- [ ] **Step 1: Update `menu.rs` and its test** so all 13 ids map to `Emit`.
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml`.** Expected: PASS.
- [ ] **Step 3: Update CLAUDE.md.**
- [ ] **Step 4: Verify in the real app** (`pnpm tauri dev`). Open a real folder, then create a file in Finder and check it appears within about 1 s. Delete an expanded folder and check it disappears. Run `git commit` inside the bundle and check the tree doesn't flicker (`.git` is ignored). Mod+click a `/` link and a relative link. Quit and relaunch: the empty page offers Reopen. Opening a `.md` from Finder shows no tree.
- [ ] **Step 5: Run `pnpm test`, `pnpm exec tsc` and `cargo test --manifest-path src-tauri/Cargo.toml`.** Expected: all PASS.
- [ ] **Step 6: Commit** `feat: folder menu items and docs`.
