// An in-memory Host for unit tests (node, no DOM) and the dev harness:
// fake files with settable stamps, scripted dialogs, and callable OS events.

import type { Host } from "./host";
import type { DirEntry } from "./bundle/tree";
import type { Stamp } from "./tabs/disk";
import { isInside, parentPath } from "./tabs/paths";

export interface AskCall {
  message: string;
  buttons: [string, string, string?];
}

export class FakeHost implements Host {
  isMac = false;
  caseInsensitivePaths = false;

  readonly files = new Map<string, Uint8Array>();
  readonly stamps = new Map<string, Stamp>();
  /** Paths waiting for `takePaths` (startup arguments, second instances). */
  queued: string[] = [];
  /** Answers for `pickFiles`, used in order; empty = dialog cancelled. */
  picks: string[][] = [];
  /** Answers for `pickNewFile`, used in order; empty = dialog cancelled. */
  newPicks: (string | null)[] = [];
  /** Every `defaultPath` `pickNewFile` received. */
  readonly newDefaults: string[] = [];
  /** Make `pickNewFile` throw this error. */
  pickNewError: string | null = null;
  /** Make `createFile` fail with this error. */
  createErrors = new Map<string, string>();
  /** Answers for `ask`, used in order; when empty, the last button (Cancel). */
  answers: (0 | 1 | 2)[] = [];
  readonly asked: AskCall[] = [];
  readonly titles: string[] = [];
  readonly writes: { path: string; bytes: Uint8Array }[] = [];
  readonly opened: string[] = [];
  /** The last text `writeClipboard` received; null until then. */
  clipboard: string | null = null;
  /** Make `writeClipboard` throw this error. */
  clipboardError: string | null = null;
  /** Every `setUnsaved` call, in order. */
  readonly unsavedCalls: boolean[] = [];
  /** Host calls in order, e.g. to check the queue listener comes before takePaths. */
  readonly calls: string[] = [];
  /** Make reads or writes fail with this error. */
  readErrors = new Map<string, string>();
  writeErrors = new Map<string, string>();
  /** Other spellings of a path (case, symlinks) and the file they resolve to, for `canonicalPath`. */
  readonly aliases = new Map<string, string>();
  /** Paths `canonicalPath` fails on. */
  readonly canonicalErrors = new Set<string>();
  /** Runs after `readFile` took its bytes, before it returns (another program writing meanwhile). */
  afterRead: ((path: string) => void) | null = null;

  /** Extra empty folders, besides the ones implied by `files`. */
  readonly dirs = new Set<string>();
  /** Answers for `pickFolder`, used in order; empty = dialog cancelled. */
  folderPicks: (string | null)[] = [];
  readonly settings = new Map<string, string>();
  /** The folder `watchBundle` is watching, if any. */
  watching: string | null = null;
  /** Make `watchBundle` reject with this error. */
  watchError: string | null = null;

  private clock = 1000;
  private bundleListeners: ((change: { root: string; dirs: string[] }) => void)[] = [];
  private queuedListeners: (() => void)[] = [];
  private dropListeners: ((paths: string[]) => void)[] = [];
  private focusListeners: (() => void)[] = [];
  private closeListeners: (() => Promise<boolean>)[] = [];
  private menuListeners: ((payload: unknown) => void)[] = [];

  get title(): string | undefined {
    return this.titles[this.titles.length - 1];
  }

  // ---- test controls ----

  /** Create or change a file; bumps its stamp like a write on disk would. */
  setFile(path: string, content: string | Uint8Array): void {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    this.files.set(path, bytes);
    this.stamps.set(path, { modifiedMs: (this.clock += 1000), size: bytes.length });
    this.notifyBundle(path);
  }

  deleteFile(path: string): void {
    this.files.delete(path);
    this.stamps.delete(path);
    this.notifyBundle(path);
  }

  private notifyBundle(path: string): void {
    if (this.watching !== null && isInside(path, this.watching, this.caseInsensitivePaths)) {
      this.changeBundle(this.watching, parentPath(path));
    }
  }

  /** Simulate the bundle watcher reporting changed folders. */
  changeBundle(root: string, ...dirs: string[]): void {
    for (const cb of this.bundleListeners) cb({ root, dirs });
  }

  text(path: string): string | undefined {
    const bytes = this.files.get(path);
    return bytes && new TextDecoder().decode(bytes);
  }

  /** Simulate a second launch (or startup arguments) queueing paths. */
  queuePaths(...paths: string[]): void {
    this.queued.push(...paths);
    for (const cb of this.queuedListeners) cb();
  }

  dropFiles(...paths: string[]): void {
    for (const cb of this.dropListeners) cb(paths);
  }

  focus(): void {
    for (const cb of this.focusListeners) cb();
  }

  /** Simulate a macOS menu item sending `payload`. */
  menu(payload: unknown): void {
    for (const cb of this.menuListeners) cb(payload);
  }

  /** Simulate the window's close button; true when the window may close. */
  async requestClose(): Promise<boolean> {
    for (const cb of this.closeListeners) if (!(await cb())) return false;
    return true;
  }

  // ---- Host ----

  async takePaths(): Promise<string[]> {
    this.calls.push("takePaths");
    const paths = this.queued;
    this.queued = [];
    return paths;
  }

  onPathsQueued(cb: () => void): void {
    this.calls.push("onPathsQueued");
    this.queuedListeners.push(cb);
  }

  onFilesDropped(cb: (paths: string[]) => void): void {
    this.dropListeners.push(cb);
  }

  async pickFiles(): Promise<string[]> {
    this.calls.push("pickFiles");
    return this.picks.shift() ?? [];
  }

  async pickNewFile(defaultPath: string): Promise<string | null> {
    this.newDefaults.push(defaultPath);
    if (this.pickNewError !== null) throw new Error(this.pickNewError);
    return this.newPicks.shift() ?? null;
  }

  async createFile(path: string): Promise<boolean> {
    this.calls.push(`createFile ${path}`);
    const error = this.createErrors.get(path);
    if (error) throw new Error(error);
    if (this.files.has(path)) return false;
    this.setFile(path, "");
    return true;
  }

  async readFile(path: string): Promise<Uint8Array> {
    this.calls.push(`readFile ${path}`);
    const error = this.readErrors.get(path);
    if (error) throw new Error(error);
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`file not found: ${path}`);
    const copy = bytes.slice();
    this.afterRead?.(path);
    return copy;
  }

  async writeFile(path: string, bytes: Uint8Array): Promise<void> {
    const error = this.writeErrors.get(path);
    if (error) throw new Error(error);
    this.writes.push({ path, bytes: bytes.slice() });
    this.setFile(path, bytes.slice());
  }

  async fileSize(path: string): Promise<number> {
    return (await this.readFile(path)).length;
  }

  async canonicalPath(path: string): Promise<string> {
    if (this.canonicalErrors.has(path)) throw new Error(`cannot resolve ${path}`);
    return this.aliases.get(path) ?? path;
  }

  async fileStamp(path: string): Promise<Stamp | null> {
    const stamp = this.stamps.get(path);
    return stamp ? { ...stamp } : null;
  }

  setTitle(title: string): void {
    this.titles.push(title);
  }

  async openUrl(url: string): Promise<void> {
    this.opened.push(url);
  }

  async writeClipboard(text: string): Promise<void> {
    if (this.clipboardError !== null) throw new Error(this.clipboardError);
    this.clipboard = text;
  }

  async ask(message: string, buttons: [string, string, string?]): Promise<0 | 1 | 2> {
    this.asked.push({ message, buttons });
    const last = (buttons[2] === undefined ? 1 : 2) as 1 | 2;
    return this.answers.shift() ?? last;
  }

  onCloseRequested(cb: () => Promise<boolean>): void {
    this.closeListeners.push(cb);
  }

  onFocus(cb: () => void): void {
    this.focusListeners.push(cb);
  }

  setUnsaved(unsaved: boolean): void {
    this.unsavedCalls.push(unsaved);
  }

  onMenuCommand(cb: (payload: unknown) => void): void {
    this.menuListeners.push(cb);
  }

  async pickFolder(): Promise<string | null> {
    this.calls.push("pickFolder");
    return this.folderPicks.shift() ?? null;
  }

  async listDir(path: string): Promise<DirEntry[]> {
    this.calls.push(`listDir ${path}`);
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const found = new Map<string, boolean>();
    let any = this.dirs.has(path);
    for (const p of [...this.files.keys(), ...this.dirs]) {
      if (!p.startsWith(prefix)) continue;
      any = true;
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf("/");
      const isDir = slash >= 0 || this.dirs.has(p);
      const name = slash >= 0 ? rest.slice(0, slash) : rest;
      found.set(name, (found.get(name) ?? false) || isDir);
    }
    if (!any) throw new Error(`no such folder: ${path}`);
    return [...found].map(([name, isDir]) => ({ name, isDir }));
  }

  async watchBundle(root: string): Promise<void> {
    this.calls.push(`watchBundle ${root}`);
    this.watching = null; // like the real command, the old watcher goes first
    if (this.watchError !== null) throw new Error(this.watchError);
    this.watching = root;
  }

  async unwatchBundle(): Promise<void> {
    this.calls.push("unwatchBundle");
    this.watching = null;
  }

  onBundleChanged(cb: (change: { root: string; dirs: string[] }) => void): void {
    this.bundleListeners.push(cb);
  }

  loadSetting(key: string): string | null {
    return this.settings.get(key) ?? null;
  }

  saveSetting(key: string, value: string | null): void {
    if (value === null) this.settings.delete(key);
    else this.settings.set(key, value);
  }
}
