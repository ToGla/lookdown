import { childPath, isInside, pathKey, withMarkdownExtension } from "../tabs/paths";

export interface DirEntry {
  name: string;
  isDir: boolean;
}
export interface TreeNode {
  path: string;
  label: string;
  isDir: boolean;
  expanded: boolean;
  children: TreeNode[];
}

const MD = /\.md$/i;

/** A new concept's file name from what the user typed. */
export function conceptFileName(input: string): { name: string } | { error: "empty" | "separator" } {
  const name = input.trim();
  if (name === "") return { error: "empty" };
  if (/[/\\]/.test(name)) return { error: "separator" };
  return { name: withMarkdownExtension(name) };
}

export function visibleEntries(entries: readonly DirEntry[]): DirEntry[] {
  return entries
    .filter((e) => !e.name.startsWith(".") && (e.isDir || MD.test(e.name)))
    .sort(
      (a, b) =>
        Number(b.isDir) - Number(a.isDir) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
}

export class BundleTree {
  private entries = new Map<string, { path: string; list: DirEntry[] }>();
  private expanded = new Set<string>();

  constructor(
    readonly root: string,
    private readonly ci: boolean,
  ) {
    this.expanded.add(this.key(root));
  }

  private key(p: string): string {
    return pathKey(p, this.ci);
  }

  isExpanded(dir: string): boolean {
    return this.expanded.has(this.key(dir));
  }

  setExpanded(dir: string, expanded: boolean): void {
    if (expanded) this.expanded.add(this.key(dir));
    else this.expanded.delete(this.key(dir));
  }

  setEntries(dir: string, entries: readonly DirEntry[]): void {
    const k = this.key(dir);
    const next = visibleEntries(entries);
    const nextDirs = new Set(
      next.filter((e) => e.isDir).map((e) => this.key(childPath(dir, e.name))),
    );
    const prev = this.entries.get(k)?.list ?? [];
    for (const e of prev) {
      if (!e.isDir) continue;
      const cp = childPath(dir, e.name);
      if (nextDirs.has(this.key(cp))) continue;
      this.drop(cp);
    }
    this.entries.set(k, { path: dir, list: next });
  }

  private drop(folder: string): void {
    for (const [k, v] of [...this.entries]) {
      if (isInside(v.path, folder, this.ci)) this.entries.delete(k);
    }
    this.entries.delete(this.key(folder));
    for (const k of [...this.expanded]) {
      if (k === this.key(folder) || isInside(k, this.key(folder), false)) {
        this.expanded.delete(k);
      }
    }
  }

  isLoaded(dir: string): boolean {
    return this.entries.has(this.key(dir));
  }

  loadedAmong(dirs: readonly string[]): string[] {
    const want = new Set(dirs.map((d) => this.key(d)));
    return [...this.entries].filter(([k]) => want.has(k)).map(([, v]) => v.path);
  }

  loadedDirs(): string[] {
    return [...this.entries.values()].map((v) => v.path);
  }

  nodes(): TreeNode[] {
    return this.build(this.root);
  }

  private build(dir: string): TreeNode[] {
    const list = this.entries.get(this.key(dir))?.list ?? [];
    return list.map((e) => {
      const path = childPath(dir, e.name);
      const expanded = e.isDir && this.isExpanded(path);
      return {
        path,
        label: e.isDir ? e.name : e.name.replace(MD, ""),
        isDir: e.isDir,
        expanded,
        children: e.isDir && expanded ? this.build(path) : [],
      };
    });
  }
}
