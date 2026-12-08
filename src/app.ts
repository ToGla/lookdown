// The app shell: tabs over one editor view, opening files, saving, close
// prompts, watching files on disk, keys, the empty page.
// `App` is the controller (no DOM, unit-tested with a fake host and stub view);
// `startApp` connects it to the page.

import { redo, undo } from "@codemirror/commands";
import type { EditorState, StateEffect, TransactionSpec } from "@codemirror/state";

import { OpenDocument } from "./document";
import { createTabState, createView, reloadTransaction } from "./editor";
import { markdownToCopy } from "./preview/frontmatter";
import { frontmatterSaved, frontmatterShown, showFrontmatter, toggleFrontmatter } from "./preview/frontmatter-state";
import { previewConfig, retryImages, setDocPath } from "./preview/images";
import { closeMenu } from "./preview/popup-menu";
import { insertTable } from "./preview/table-edit";
import { resolveConceptLink } from "./bundle/links";
import { type OkfHeader, okfHeader } from "./bundle/okf";
import { BundleTree, type TreeNode, conceptFileName } from "./bundle/tree";
import { isLocalMarkdownLink, isOpenableUrl } from "./preview/links";
import type { Host } from "./host";
import { closeAll } from "./tabs/closing";
import { type Stamp, compareStamp, diskAction, needsOverwriteConfirm } from "./tabs/disk";
import { baseName, childPath, parentDir, pathKey, withMarkdownExtension } from "./tabs/paths";
import { Workspace } from "./tabs/workspace";
import { type BarAction, type BarModel, barModel, createDiskBar } from "./ui/diskbar";
import { createEmptyPage } from "./ui/empty";
import { createOkfHeader } from "./ui/okf-header";
import { createTree } from "./ui/tree";
import { type TabModel, createTabBar } from "./ui/tabbar";

/** How often open files are checked for changes on disk. */
export const POLL_MS = 2000;

/** A disk change or deletion the user has not answered yet. */
export interface PendingDisk {
  kind: "changed" | "deleted";
  /** The disk stamp seen when it was noticed (null: deleted). */
  stamp: Stamp | null;
  /** Why the changed file could not be reloaded; "" when none. */
  error: string;
}

export interface Tab {
  id: number;
  /** Null for an Untitled tab, which has no file yet. */
  path: string | null;
  /** The Untitled number (1 for "Untitled"); set exactly when `path` is null. */
  untitled?: number;
  /** The file's resolved path, for spotting another spelling of it (null: Untitled). */
  identity: string | null;
  doc: OpenDocument;
  /** The tab's editor state; while the tab is shown, the view's state is newer. */
  state: EditorState;
  /** Scroll position saved when the tab was hidden. */
  scroll?: StateEffect<unknown>;
  /** Modified time and size lookdown last read or wrote (null: missing). */
  stamp: Stamp | null;
  /** Disk stamp the user chose to keep their version over. */
  dismissed: Stamp | null;
  /** Shown as the bar while active, as `!` in the tab strip otherwise. */
  pending: PendingDisk | null;
  /** Disk stamp whose bytes failed to decode; not re-read until it changes. */
  unreadable: Stamp | null;
  /** Saves started and not yet settled; disk checks skip the tab meanwhile. */
  saving: number;
  /** Bumped when a save starts; a disk check spanning a save drops its result. */
  saveGen: number;
  /** Saves run one after another, each with its own overwrite check. */
  saveChain: Promise<unknown>;
}

/** The one editor view, as the controller sees it. */
export interface ViewPort {
  readonly state: EditorState;
  setState(state: EditorState): void;
  /** CodeMirror's history undo / redo on the shown state. */
  undo(): void;
  redo(): void;
  dispatch(spec: TransactionSpec): void;
  scrollSnapshot(): StateEffect<unknown>;
  restoreScroll(snapshot: StateEffect<unknown>): void;
  focus(): void;
  destroy(): void;
}

/** The folder tree for the UI (plain data, so the render dedupe works). */
/** A folder's display name: its last segment, or the whole path for a filesystem root. */
function folderName(path: string): string {
  return baseName(path) || path;
}

export interface TreeModel {
  rootName: string;
  nodes: TreeNode[];
  activePath: string | null;
  /** `pathKey` of the active path, compared against `pathKey(node.path, caseInsensitive)`. */
  activeKey: string | null;
  caseInsensitive: boolean;
  hidden: boolean;
}

export interface AppModel {
  tabs: TabModel[];
  activeId: number | null;
  /** The disk bar for the active tab. */
  bar: BarModel | null;
  /** The open folder, if any. */
  tree: TreeModel | null;
  /** OKF header fields of the active tab's concept. */
  header: OkfHeader | null;
  /** Folder name to offer reopening (empty page), or null. */
  reopen: string | null;
}

/** What the controller needs from the page. */
export interface AppUi {
  createView(state: EditorState): ViewPort;
  render(model: AppModel): void;
  status(message: string): void;
  /** Called when "some tab is unsaved" changes: guards against page unload. */
  setUnsaved(unsaved: boolean): void;
}

const COMMANDS = ["new", "open", "close", "next", "previous", "save", "undo", "redo", "table",
  "frontmatter",
  "openFolder",
  "closeFolder",
  "toggleTree",
  "copyMarkdown",
] as const;

/** Frontend commands, run by window-level keys and the macOS menu bar. */
export type Command = (typeof COMMANDS)[number];

export function isCommand(value: unknown): value is Command {
  return typeof value === "string" && (COMMANDS as readonly string[]).includes(value);
}

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** Window-level keys: `Mod-n`, `Mod-o`, `Mod-w`, `Mod-s`, `Mod-Shift-t`, `Mod-Shift-m`, `Mod-Shift-c`, `Ctrl+(Shift+)Tab`, `Ctrl+PageDown/PageUp`. */
export function keyCommand(e: KeyLike, isMac: boolean): Command | null {
  if (e.altKey) return null;
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (mod && !e.shiftKey) {
    const key = e.key.toLowerCase();
    if (key === "n") return "new";
    if (key === "o") return "open";
    if (key === "w") return "close";
    if (key === "s") return "save";
  }
  if (mod && e.shiftKey && e.key.toLowerCase() === "t") return "table";
  if (mod && e.shiftKey && e.key.toLowerCase() === "m") return "frontmatter";
  if (mod && e.shiftKey && e.key.toLowerCase() === "o") return "openFolder";
  if (mod && e.shiftKey && e.key.toLowerCase() === "e") return "toggleTree";
  if (mod && e.shiftKey && e.key.toLowerCase() === "c") return "copyMarkdown";
  if (e.ctrlKey && !e.metaKey) {
    if (e.key === "Tab") return e.shiftKey ? "previous" : "next";
    if (!e.shiftKey && e.key === "PageDown") return "next";
    if (!e.shiftKey && e.key === "PageUp") return "previous";
  }
  return null;
}

/**
 * Keys that reload the page and would drop every tab: F5 (also with Ctrl or
 * Shift), the BrowserRefresh key, `Mod-r` and `Mod-Shift-r`.
 */
export function isReloadKey(e: KeyLike, isMac: boolean): boolean {
  if (e.altKey) return false;
  if (e.key === "F5" || e.key === "BrowserRefresh") return true;
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  return mod && e.key.toLowerCase() === "r";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameStamp(a: Stamp | null, b: Stamp | null): boolean {
  return a !== null && b !== null && a.modifiedMs === b.modifiedMs && a.size === b.size;
}

export class App {
  private readonly workspace: Workspace<Tab>;
  private view: ViewPort | null = null;
  /** The tab whose state is in the view. */
  private shown: Tab | null = null;
  private nextId = 1;
  /** Opens run one after another, so their order and "already open" checks hold. */
  private opening: Promise<void> = Promise.resolve();
  private lastTitle: string | null = null;
  private lastModel: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  /** A disk check is running; another one is skipped. */
  private checking = false;
  /** A tab-close prompt is open; another one is not stacked on top. */
  private prompting = false;
  /** A window close is being confirmed; another close request is refused. */
  private closingWindow = false;
  /** The window may close; unsaved tabs no longer guard against unload. */
  private closeApproved = false;
  private lastUnsaved = false;
  private tree: BundleTree | null = null;
  private treeHidden = false;
  /** Bumped by every openFolder/closeFolder, so stale opens drop their result. */
  private bundleGen = 0;
  private reopenName: string | null = null;

  constructor(
    private readonly host: Host,
    private readonly ui: AppUi,
  ) {
    this.workspace = new Workspace<Tab>(host.caseInsensitivePaths);
  }

  get tabs(): readonly Tab[] {
    return this.workspace.tabs;
  }

  get active(): Tab | null {
    return this.workspace.active;
  }

  get bundleRoot(): string | null {
    return this.tree?.root ?? null;
  }

  /** Hook up the host's events, start watching files, then open the startup paths. */
  start(): Promise<void> {
    // Listen before the first drain, so paths queued in between are not missed.
    this.host.onPathsQueued(() => void this.drain());
    this.host.onFilesDropped((paths) => void this.openPaths(paths));
    this.host.onCloseRequested(() => this.confirmWindowClose());
    this.host.onMenuCommand((payload) => {
      if (isCommand(payload)) void this.run(payload);
    });
    this.host.onBundleChanged(({ root, dirs }) => {
      const tree = this.tree;
      const ci = this.host.caseInsensitivePaths;
      if (this.stopped || !tree || pathKey(root, ci) !== pathKey(tree.root, ci)) return;
      void this.relist(tree, tree.loadedAmong(dirs));
    });
    this.host.onFocus(() => {
      if (this.stopped) return;
      this.retryImages();
      void this.checkDisk();
      if (this.tree) void this.relist(this.tree, this.tree.loadedDirs());
    });
    this.timer = setInterval(() => void this.checkDisk(), POLL_MS);
    this.refresh();
    return this.drain().then(() => this.checkReopen());
  }

  /** After the startup files: offer the last folder when nothing else is open. */
  private async checkReopen(): Promise<void> {
    const last = this.host.loadSetting("lastBundle");
    if (last === null || this.stopped || this.tree || this.workspace.tabs.length > 0) return;
    const gen = this.bundleGen;
    try {
      await this.host.listDir(last);
    } catch {
      this.host.saveSetting("lastBundle", null);
      return;
    }
    if (this.stopped || this.tree || gen !== this.bundleGen || this.workspace.tabs.length > 0) return;
    this.reopenName = folderName(last);
    this.refresh();
  }

  async reopenBundle(): Promise<void> {
    const last = this.host.loadSetting("lastBundle");
    if (last !== null) await this.openFolder(last);
  }

  /** Create `<input>.md` in a folder (never overwriting), expand the folder and open the file. */
  async newConcept(dir: string, input: string): Promise<void> {
    const parsed = conceptFileName(input);
    if ("error" in parsed) {
      if (parsed.error === "separator") this.ui.status("A name can't contain / or \\.");
      return;
    }
    const tree = this.tree;
    const path = childPath(dir, parsed.name);
    let created: boolean;
    try {
      created = await this.host.createFile(path);
    } catch (error) {
      this.ui.status(`Could not create ${path}: ${errorText(error)}`);
      return;
    }
    if (!created) {
      this.ui.status(`${parsed.name} already exists.`);
      return;
    }
    if (tree && this.tree === tree) {
      await this.relist(tree, [dir]);
      if (this.tree === tree && tree.isLoaded(dir)) {
        tree.setExpanded(dir, true);
        this.refresh();
      }
    }
    await this.openPaths([path]);
  }

  /** Follow a link clicked in a tab: web and mail to the host, `.md` links to a tab. */
  async followLink(tab: Tab, url: string): Promise<void> {
    if (isOpenableUrl(url)) {
      try {
        await this.host.openUrl(url);
      } catch (error) {
        this.ui.status(`Could not open ${url}: ${errorText(error)}`);
      }
      return;
    }
    if (tab.path === null) {
      if (isLocalMarkdownLink(url)) this.ui.status("Save this file first to follow relative links.");
      return;
    }
    const path = resolveConceptLink(tab.path, url, this.bundleRoot, this.host.caseInsensitivePaths);
    if (path === null) return;
    let stamp: Stamp | null;
    try {
      stamp = await this.host.fileStamp(path);
    } catch {
      stamp = null;
    }
    if (stamp === null) {
      this.ui.status(`No such file: ${path}`);
      return;
    }
    await this.openPaths([path]);
  }

  /** Stop watching files (tests, teardown). */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Resolves once every open started so far has finished. */
  idle(): Promise<void> {
    return this.opening;
  }

  /** The one open path: command line, second instance, drop and the open dialog. */
  openPaths(paths: readonly string[]): Promise<void> {
    return this.enqueue(() => this.openNow(paths));
  }

  select(id: number): void {
    this.workspace.activate(id);
    this.sync();
  }

  async run(command: Command): Promise<void> {
    switch (command) {
      case "new":
        this.newUntitled();
        return;
      case "open": {
        let paths: string[];
        try {
          paths = await this.host.pickFiles();
        } catch (error) {
          this.ui.status(`Could not show the open dialog: ${errorText(error)}`);
          return;
        }
        return this.openPaths(paths);
      }
      case "close": {
        const active = this.workspace.active;
        if (active) await this.closeTab(active.id);
        return;
      }
      case "next":
        this.workspace.next();
        return this.sync();
      case "previous":
        this.workspace.previous();
        return this.sync();
      case "save":
        await this.save();
        return;
      case "undo":
        if (this.shown) this.view?.undo();
        return;
      case "redo":
        if (this.shown) this.view?.redo();
        return;
      case "table": {
        const view = this.shown ? this.view : null;
        if (!view) return;
        const spec = insertTable(view.state);
        if (spec) view.dispatch({ ...spec, scrollIntoView: true, userEvent: "input" });
        view.focus();
        return;
      }
      case "openFolder": {
        let root: string | null;
        try {
          root = await this.host.pickFolder();
        } catch (error) {
          this.ui.status(`Could not show the folder dialog: ${errorText(error)}`);
          return;
        }
        if (root !== null) await this.openFolder(root);
        return;
      }
      case "closeFolder":
        return this.closeFolder();
      case "copyMarkdown":
        return this.copyMarkdown();
      case "toggleTree":
        if (!this.tree) return;
        this.treeHidden = !this.treeHidden;
        this.host.saveSetting("treeHidden", this.treeHidden ? "1" : null);
        this.refresh();
        return;
      case "frontmatter": {
        const view = this.shown ? this.view : null;
        if (!view) return;
        view.dispatch(toggleFrontmatter(view.state));
        view.focus();
        return;
      }
    }
  }

  /**
   * Show a folder as a tree and watch it; tabs are untouched. The new root is
   * listed first, so a failure leaves the current bundle as it was. Of
   * overlapping opens/closes the last one wins (`bundleGen`).
   */
  async openFolder(root: string): Promise<void> {
    const gen = ++this.bundleGen;
    let entries;
    try {
      entries = await this.host.listDir(root);
    } catch (error) {
      if (gen === this.bundleGen) this.ui.status(`Could not open folder ${root}: ${errorText(error)}`);
      return;
    }
    if (gen !== this.bundleGen) return;
    await this.stopWatching();
    if (gen !== this.bundleGen) return;
    const tree = new BundleTree(root, this.host.caseInsensitivePaths);
    tree.setEntries(root, entries);
    this.tree = tree;
    this.reopenName = null;
    this.treeHidden = this.host.loadSetting("treeHidden") === "1";
    this.host.saveSetting("lastBundle", root);
    this.refresh();
    try {
      await this.host.watchBundle(root);
    } catch (error) {
      if (gen === this.bundleGen) this.ui.status(`Live folder updates are off: ${errorText(error)}`);
    }
  }

  async closeFolder(): Promise<void> {
    this.bundleGen++;
    if (!this.tree) return;
    this.tree = null;
    this.host.saveSetting("lastBundle", null);
    this.refresh();
    await this.stopWatching();
  }

  /** Collapse an expanded folder; otherwise list it if needed, then expand. */
  async toggleDir(dir: string): Promise<void> {
    const tree = this.tree;
    if (!tree) return;
    if (tree.isExpanded(dir)) {
      tree.setExpanded(dir, false);
    } else {
      if (!tree.isLoaded(dir)) await this.relist(tree, [dir]);
      if (this.tree !== tree || !tree.isLoaded(dir)) return;
      tree.setExpanded(dir, true);
    }
    this.refresh();
  }

  private async stopWatching(): Promise<void> {
    try {
      await this.host.unwatchBundle();
    } catch {
      // nothing watched, or the watcher is already gone
    }
  }

  /**
   * Re-read folders into the tree. A folder that cannot be listed (deleted
   * since the event) is skipped and its parent is listed instead, which prunes
   * it; only the root reports an error.
   */
  private async relist(tree: BundleTree, dirs: readonly string[]): Promise<void> {
    const ci = this.host.caseInsensitivePaths;
    const todo = [...dirs];
    const seen = new Set<string>();
    for (let dir = todo.shift(); dir !== undefined; dir = todo.shift()) {
      const k = pathKey(dir, ci);
      if (seen.has(k)) continue;
      seen.add(k);
      try {
        const entries = await this.host.listDir(dir);
        if (this.tree === tree) tree.setEntries(dir, entries);
      } catch (error) {
        if (k === pathKey(tree.root, ci)) this.ui.status(`Could not list ${dir}: ${errorText(error)}`);
        else todo.push(parentDir(dir));
      }
    }
    if (this.tree === tree) this.refresh();
  }

  /** A tab with no file yet; its first save asks for a path. */
  private newUntitled(): void {
    const tab = this.newTab(null, OpenDocument.untitled(), null, null);
    tab.untitled = this.workspace.nextUntitled();
    this.workspace.add(tab);
    this.sync();
  }

  /** Copy the active tab's Markdown, without frontmatter, to the clipboard. Changes nothing. */
  private async copyMarkdown(): Promise<void> {
    const tab = this.workspace.active;
    if (!tab) return;
    const text = markdownToCopy(this.liveState(tab).doc);
    if (text.trim() === "") {
      this.ui.status("Nothing to copy.");
      return;
    }
    const label = this.workspace.label(tab);
    try {
      await this.host.writeClipboard(text);
    } catch (error) {
      this.ui.status(`Could not copy: ${errorText(error)}`);
      return;
    }
    this.ui.status(`Copied ${label}.`);
  }

  /** Close a tab; an unsaved one asks Save / Don't save / Cancel first. */
  async closeTab(id: number): Promise<void> {
    const tab = this.tabById(id);
    if (!tab) return;
    if (tab.doc.isDirty()) {
      if (this.prompting) return;
      this.prompting = true;
      let choice: 0 | 1 | 2;
      try {
        choice = await this.host.ask(`Save changes to ${this.workspace.label(tab)}?`, ["Save", "Don't save", "Cancel"]);
      } catch (error) {
        this.ui.status(`Could not ask about ${this.workspace.label(tab)}: ${errorText(error)}`);
        return;
      } finally {
        this.prompting = false;
      }
      if (choice === 2) return;
      if (choice === 0 && !(await this.save(tab))) {
        this.select(tab.id);
        return;
      }
    }
    this.workspace.remove(tab.id);
    this.sync();
  }

  /**
   * Save a tab (the active one by default); false when the save failed or the
   * user declined to overwrite a change on disk.
   */
  save(tab: Tab | null = this.workspace.active): Promise<boolean> {
    if (!tab) return Promise.resolve(false);
    // Counted at once, so a disk check starting now already skips the tab.
    tab.saving++;
    tab.saveGen++;
    const run = tab.saveChain.then(() => this.saveNow(tab));
    tab.saveChain = run;
    void run.finally(() => tab.saving--);
    return run;
  }

  /** Answer one of the disk bar's buttons for the active tab. */
  async barAction(action: BarAction): Promise<void> {
    const tab = this.workspace.active;
    if (!tab?.pending) return;
    switch (action) {
      case "keep-yours":
        tab.dismissed = tab.pending.stamp;
        tab.pending = null;
        break;
      case "keep":
        // The document stays missing (unsaved); saving writes it back.
        tab.pending = null;
        break;
      case "close":
        // A deleted file's tab counts as unsaved: same prompt as Mod-w and ×.
        return this.closeTab(tab.id);
      case "reload":
        await this.reloadDiscarding(tab);
        break;
    }
    this.refresh();
  }

  /** Check every open file once; skipped while a check is still running. */
  async checkDisk(): Promise<void> {
    if (this.checking || this.stopped) return;
    this.checking = true;
    try {
      for (const tab of [...this.workspace.tabs]) {
        if (tab.path === null) continue;
        try {
          await this.checkTab(tab);
        } catch {
          // An unreadable stamp or file: try again on the next check.
        }
      }
    } finally {
      this.checking = false;
      this.refresh();
    }
  }

  private async saveNow(tab: Tab): Promise<boolean> {
    const name = () => this.workspace.label(tab);
    const path = tab.path;
    // Before the dirty check: an empty Untitled tab saves too.
    if (path === null) return this.saveUntitled(tab);
    try {
      if (!tab.doc.isDirty()) return true;
      let now: Stamp | null = null;
      let unknown = false;
      try {
        now = await this.host.fileStamp(path);
      } catch {
        // Not "missing": the disk state is unknown, so the user decides.
        unknown = true;
      }
      // A change the user accepted with Keep yours does not ask again.
      if (unknown || needsOverwriteConfirm(tab.dismissed ?? tab.stamp, now)) {
        const answer = await this.host.ask(`${name()} changed on disk. Overwrite it?`, ["Overwrite", "Cancel"]);
        if (answer !== 0) return false;
      }
      const result = await tab.doc.save((path, bytes) => this.host.writeFile(path, bytes));
      if (result === "saved") {
        this.updateTab(tab, frontmatterSaved);
        tab.stamp = await this.host.fileStamp(path).catch(() => tab.stamp);
        tab.dismissed = null;
        tab.pending = null;
        tab.unreadable = null;
      }
      this.ui.status("");
      return true;
    } catch (error) {
      this.ui.status(`Could not save ${name()}: ${errorText(error)}`);
      return false;
    } finally {
      this.refresh();
    }
  }

  /**
   * First save of an Untitled tab: ask where, write the buffer there and make
   * it an ordinary file tab. Anything short of a written file leaves the tab
   * Untitled and dirty, so the next save asks again.
   */
  private async saveUntitled(tab: Tab): Promise<boolean> {
    const name = this.workspace.label(tab);
    // The dialog must open for a tab the user can see (window close, quit).
    if (this.isOpen(tab) && this.active !== tab) this.select(tab.id);
    try {
      let picked: string | null;
      try {
        const root = this.bundleRoot;
        picked = await this.host.pickNewFile(root ? childPath(root, "untitled.md") : "untitled.md");
      } catch (error) {
        this.ui.status(`Could not show the save dialog: ${errorText(error)}`);
        return false;
      }
      // Cancelled, or the tab was closed while the dialog was open.
      if (picked === null || !this.isOpen(tab)) return false;
      const path = withMarkdownExtension(picked);
      const identity = await this.identityOf(path);
      if (!this.isOpen(tab)) return false;
      if (this.workspace.find(identity)) {
        this.ui.status(`${baseName(path)} is open in another tab.`);
        return false;
      }
      // The dialog confirmed overwriting only the name it was given.
      if (path !== picked) {
        const exists = await this.host.fileStamp(path).then(
          (stamp) => stamp !== null,
          () => true,
        );
        if (exists) {
          const answer = await this.host.ask(`${baseName(path)} already exists. Replace it?`, ["Replace", "Cancel"]);
          if (answer !== 0 || !this.isOpen(tab)) return false;
        }
      }
      if (!this.isOpen(tab)) return false;
      await tab.doc.saveAs(path, (target, bytes) => this.host.writeFile(target, bytes));
      tab.path = path;
      tab.identity = identity;
      tab.untitled = undefined;
      this.updateTab(tab, (s) => setDocPath(s, path));
      this.updateTab(tab, frontmatterSaved);
      tab.stamp = await this.host.fileStamp(path).catch(() => null);
      tab.dismissed = null;
      tab.pending = null;
      tab.unreadable = null;
      this.ui.status("");
      return true;
    } catch (error) {
      this.ui.status(`Could not save ${name}: ${errorText(error)}`);
      return false;
    } finally {
      this.refresh();
    }
  }

  private async checkTab(tab: Tab): Promise<void> {
    if (tab.saving > 0) return;
    const path = tab.path;
    if (path === null) return;
    const gen = tab.saveGen;
    // A save started (and maybe finished) or the tab closed during an await.
    const stale = () => tab.saving > 0 || tab.saveGen !== gen || !this.isOpen(tab);
    const now = await this.host.fileStamp(path);
    if (stale()) return;
    const action = diskAction(compareStamp(tab.stamp, now), tab.doc.isDirty(), tab.dismissed, now);
    switch (action) {
      case "none":
        return;
      case "show-deleted":
        tab.doc.markMissing();
        // Known as missing now, so this shows once; a file that comes back is "returned".
        tab.stamp = null;
        tab.dismissed = null;
        tab.pending = { kind: "deleted", stamp: null, error: "" };
        return;
      case "show-changed":
        if (tab.pending?.kind === "changed" && sameStamp(tab.pending.stamp, now)) return;
        tab.pending = { kind: "changed", stamp: now, error: "" };
        return;
      case "reload": {
        if (sameStamp(tab.unreadable, now)) return;
        const bytes = await this.host.readFile(path);
        if (stale() || tab.doc.isDirty()) return;
        const result = tab.doc.reload(bytes);
        if ("busy" in result) return;
        if ("error" in result) {
          tab.unreadable = now;
          tab.pending = { kind: "changed", stamp: now, error: result.error };
          return;
        }
        tab.stamp = now;
        tab.dismissed = null;
        tab.pending = null;
        tab.unreadable = null;
        // Silent reload: cursor and history map through, not an undo step.
        if (tab === this.shown && this.view) this.view.dispatch(reloadTransaction(this.view.state, result.text));
        else tab.state = tab.state.update(reloadTransaction(tab.state, result.text)).state;
        this.retryImages();
        return;
      }
    }
  }

  /** The tab's current state: the view's while it is shown. */
  private liveState(tab: Tab): EditorState {
    return tab === this.shown && this.view ? this.view.state : tab.state;
  }

  /** Apply a spec to a tab's state, through the view when the tab is shown. */
  private updateTab(tab: Tab, make: (state: EditorState) => TransactionSpec | null): void {
    const live = tab === this.shown ? this.view : null;
    const spec = make(live ? live.state : tab.state);
    if (!spec) return;
    if (live) live.dispatch(spec);
    else tab.state = tab.state.update(spec).state;
  }

  /**
   * Failed images may be loadable now (a file appeared): forget the failures
   * and redraw only the images at those paths, in every tab. Nothing is
   * dispatched when nothing failed. Hidden tabs get the effect in their saved
   * state, so they are right when next shown.
   */
  private retryImages(): void {
    for (const tab of this.workspace.tabs) {
      const live = tab === this.shown && this.view;
      const state = live ? live.state : tab.state;
      const failed = state.facet(previewConfig).images?.forgetFailures() ?? [];
      if (failed.length === 0) continue;
      if (live) live.dispatch({ effects: retryImages.of(failed) });
      else tab.state = tab.state.update({ effects: retryImages.of(failed) }).state;
    }
  }

  /** "Reload (discard your changes)": the disk text in a fresh state, no undo back. */
  private async reloadDiscarding(tab: Tab): Promise<void> {
    const name = this.workspace.label(tab);
    const path = tab.path;
    if (path === null) return;
    let now: Stamp | null;
    let bytes: Uint8Array;
    try {
      now = await this.host.fileStamp(path);
      bytes = await this.host.readFile(path);
    } catch (error) {
      this.ui.status(`Could not reload ${name}: ${errorText(error)}`);
      return;
    }
    if (!this.isOpen(tab)) return;
    const result = tab.doc.reload(bytes);
    if ("busy" in result) {
      this.ui.status(`Could not reload ${name}: a save is running.`);
      return;
    }
    if ("error" in result) {
      tab.unreadable = now;
      tab.pending = { kind: "changed", stamp: now, error: result.error };
      return;
    }
    tab.stamp = now;
    tab.dismissed = null;
    tab.pending = null;
    tab.unreadable = null;
    const wasShown = frontmatterShown(this.liveState(tab));
    tab.state = this.tabState(tab, result.text);
    if (wasShown) tab.state = tab.state.update(showFrontmatter()).state;
    if (tab === this.shown && this.view) this.view.setState(tab.state);
    this.ui.status("");
  }

  /**
   * The window's close button: one prompt listing every unsaved tab. A close
   * request while one is being answered is refused. Running saves finish
   * first, so the list is accurate and no write is cut off by the window
   * closing.
   */
  private async confirmWindowClose(): Promise<boolean> {
    if (this.closingWindow) return false;
    this.closingWindow = true;
    try {
      await Promise.all(this.workspace.tabs.map((t) => t.saveChain.catch(() => undefined)));
      const result = await closeAll(
        this.workspace.tabs.map((t) => ({ id: t.id, dirty: t.doc.isDirty() })),
        async (ids) => {
          const names = ids.map((id) => {
            const tab = this.tabById(id);
            return tab ? this.workspace.label(tab) : "";
          });
          const answer = await this.host.ask(`Save changes to these files?\n${names.join("\n")}`, [
            "Save all",
            "Discard all",
            "Cancel",
          ]);
          return answer === 0 ? "save" : answer === 1 ? "discard" : "cancel";
        },
        (id) => {
          const tab = this.tabById(id);
          return tab ? this.save(tab) : Promise.resolve(true);
        },
      );
      if (!result.close && result.activate !== null) this.select(result.activate);
      if (result.close) {
        this.closeApproved = true;
        this.refresh();
      }
      return result.close;
    } catch {
      return false;
    } finally {
      this.closingWindow = false;
    }
  }

  private tabById(id: number): Tab | null {
    return this.workspace.tabs.find((t) => t.id === id) ?? null;
  }

  private isOpen(tab: Tab): boolean {
    return this.workspace.tabs.includes(tab);
  }

  private drain(): Promise<void> {
    return this.enqueue(async () => this.openNow(await this.host.takePaths())).catch((error) =>
      this.ui.status(`Could not read startup files: ${errorText(error)}`),
    );
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.opening.then(task);
    this.opening = run.catch(() => undefined);
    return run;
  }

  private async openNow(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    const errors: string[] = [];
    for (const path of paths) {
      const identity = await this.identityOf(path);
      const open = this.workspace.find(identity);
      if (open) {
        this.workspace.activate(open.id);
        continue;
      }
      // Stamp first: a write landing between the two then reads as a change
      // on the next check, instead of being taken for the text we hold.
      const stamp = await this.host.fileStamp(path).catch(() => null);
      let bytes: Uint8Array;
      try {
        bytes = await this.host.readFile(path);
      } catch (error) {
        errors.push(`Could not open ${path}: ${errorText(error)}`);
        continue;
      }
      const doc = OpenDocument.fromBytes(path, bytes);
      if ("error" in doc) {
        errors.push(`${baseName(path)}: ${doc.error}`);
        continue;
      }
      this.workspace.add(this.newTab(path, doc, stamp, identity));
    }
    this.ui.status(errors.join(" "));
    this.sync();
  }

  /** The resolved path that identifies a file; the path as given when it cannot be resolved. */
  private identityOf(path: string): Promise<string> {
    return this.host.canonicalPath(path).catch(() => path);
  }

  private newTab(path: string | null, doc: OpenDocument, stamp: Stamp | null, identity: string | null): Tab {
    const tab = {
      id: this.nextId++,
      path,
      identity,
      doc,
      stamp,
      dismissed: null,
      pending: null,
      unreadable: null,
      saving: 0,
      saveGen: 0,
      saveChain: Promise.resolve(),
    } as unknown as Tab;
    tab.state = this.tabState(tab, doc.initialText);
    return tab;
  }

  /**
   * A fresh editor state for a tab. It carries callbacks bound to that tab, so
   * edits always reach the right document whichever tab the view shows.
   * Mod-s is a window-level command (`keyCommand`), not bound here.
   */
  private tabState(tab: Tab, text: string): EditorState {
    return createTabState(text, {
      onUpdate: (update) => {
        for (const tr of update.transactions) tab.doc.track(tr);
        if (update.docChanged) this.refresh();
      },
      openUrl: (url) => void this.followLink(tab, url),
      docPath: tab.path,
      imageIO: { size: (p) => this.host.fileSize(p), read: (p) => this.host.readFile(p) },
    });
  }

  /**
   * Show the workspace's active tab in the view, then refresh title and tab bar.
   * An open table menu acts on the shown view, so it closes when the tab changes.
   */
  private sync(): void {
    const next = this.workspace.active;
    if (next !== this.shown) {
      closeMenu();
      if (this.shown && this.view) {
        this.shown.state = this.view.state;
        this.shown.scroll = this.view.scrollSnapshot();
      }
      if (!next) {
        this.view?.destroy();
        this.view = null;
      } else if (!this.view) {
        this.view = this.ui.createView(next.state);
      } else {
        this.view.setState(next.state);
      }
      if (next?.scroll) this.view?.restoreScroll(next.scroll);
      this.shown = next;
      this.view?.focus();
    }
    this.refresh();
  }

  private refresh(): void {
    const ws = this.workspace;
    const active = ws.active;
    const title = active ? `${active.doc.isDirty() ? "• " : ""}${ws.label(active)} — lookdown` : "lookdown";
    if (title !== this.lastTitle) {
      this.lastTitle = title;
      this.host.setTitle(title);
    }
    const marker = (t: Tab): TabModel["marker"] => (t !== active && t.pending ? "!" : t.doc.isDirty() ? "•" : "");
    const pending = active?.pending;
    const model: AppModel = {
      tabs: ws.tabs.map((t) => ({ id: t.id, label: ws.label(t), path: t.path, marker: marker(t) })),
      activeId: active?.id ?? null,
      bar: active && pending ? barModel(pending.kind, ws.label(active), pending.error) : null,
      tree: this.tree && {
        rootName: folderName(this.tree.root),
        nodes: this.tree.nodes(),
        activePath: active?.path ?? null,
        activeKey: active?.path != null ? pathKey(active.path, this.host.caseInsensitivePaths) : null,
        caseInsensitive: this.host.caseInsensitivePaths,
        hidden: this.treeHidden,
      },
      header: active ? okfHeader(this.liveState(active).doc) : null,
      reopen: this.tree || this.workspace.tabs.length > 0 ? null : this.reopenName,
    };
    const key = JSON.stringify(model);
    if (key !== this.lastModel) {
      this.lastModel = key;
      this.ui.render(model);
    }
    const unsaved = !this.closeApproved && ws.tabs.some((t) => t.doc.isDirty());
    if (unsaved !== this.lastUnsaved) {
      this.lastUnsaved = unsaved;
      this.ui.setUnsaved(unsaved);
      this.host.setUnsaved(unsaved);
    }
  }
}

/** Asks before the page unloads (a reload from the context menu, say). */
function blockUnload(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = true; // legacy browsers need a truthy value
}

function editorPort(parent: HTMLElement, state: EditorState): ViewPort {
  const view = createView(parent, state);
  return {
    get state() {
      return view.state;
    },
    setState: (s) => view.setState(s),
    undo: () => void undo(view),
    redo: () => void redo(view),
    dispatch: (spec) => view.dispatch(spec),
    scrollSnapshot: () => view.scrollSnapshot(),
    restoreScroll: (snapshot) => view.dispatch({ effects: snapshot }),
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}

export function startApp(
  root: { tabs: HTMLElement; tree: HTMLElement; app: HTMLElement; status: HTMLElement },
  host: Host,
): App {
  const empty = createEmptyPage(root.app, host.isMac, () => void app.reopenBundle());
  const tree = createTree(root.tree, {
    toggle: (dir) => void app.toggleDir(dir),
    open: (path) => void app.openPaths([path]),
    create: (dir, name) => {
      const target = dir || app.bundleRoot;
      if (target) void app.newConcept(target, name);
    },
    close: () => void app.closeFolder(),
  });
  const tabBar = createTabBar(root.tabs, {
    select: (id) => app.select(id),
    close: (id) => void app.closeTab(id),
  });
  const diskBar = createDiskBar(root.app, (action) => void app.barAction(action));
  const okfHeader = createOkfHeader(root.app);
  const ui: AppUi = {
    createView: (state) => editorPort(root.app, state),
    render(model) {
      tabBar.render(model.tabs, model.activeId);
      diskBar.render(model.bar);
      tree.render(model.tree);
      okfHeader.render(model.header);
      empty.show(model.tabs.length === 0, model.reopen);
    },
    status(message) {
      root.status.textContent = message;
      root.status.hidden = message === "";
    },
    setUnsaved(unsaved) {
      if (unsaved) window.addEventListener("beforeunload", blockUnload);
      else window.removeEventListener("beforeunload", blockUnload);
    },
  };
  const app = new App(host, ui);

  // Capture phase: works in the empty window and before CodeMirror's keymap.
  window.addEventListener(
    "keydown",
    (e) => {
      // A reload drops every tab; the dev build keeps it for Vite's reloads.
      if (import.meta.env.PROD && isReloadKey(e, host.isMac)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const command = keyCommand(e, host.isMac);
      if (!command) return;
      e.preventDefault();
      e.stopPropagation();
      // Holding Mod-w must not close tab after tab; holding Ctrl+Tab may cycle.
      if (e.repeat && command !== "next" && command !== "previous") return;
      void app.run(command);
    },
    true,
  );

  ui.status("");
  void app.start();
  return app;
}
