import { describe, expect, it } from "vitest";
import { BundleTree, conceptFileName, visibleEntries } from "./tree";
import { childPath } from "../tabs/paths";

describe("visibleEntries", () => {
  it("filters and sorts", () => {
    const out = visibleEntries([
      { name: "b.md", isDir: false },
      { name: ".git", isDir: true },
      { name: "Zeta", isDir: true },
      { name: "a.MD", isDir: false },
      { name: "img.png", isDir: false },
      { name: "alpha", isDir: true },
      { name: ".hidden.md", isDir: false },
    ]);
    expect(out.map((e) => e.name)).toEqual(["alpha", "Zeta", "a.MD", "b.md"]);
  });
});

describe("BundleTree", () => {
  const root = "/r";
  it("root starts expanded, others collapsed", () => {
    const t = new BundleTree(root, false);
    expect(t.isExpanded(root)).toBe(true);
    expect(t.isExpanded("/r/notes")).toBe(false);
  });

  it("nodes nests expanded loaded folders", () => {
    const t = new BundleTree(root, false);
    t.setEntries(root, [
      { name: "a.md", isDir: false },
      { name: "notes", isDir: true },
    ]);
    t.setEntries("/r/notes", [{ name: "b.md", isDir: false }]);
    let n = t.nodes();
    expect(n.map((x) => x.label)).toEqual(["notes", "a"]);
    expect(n[0].children).toEqual([]);
    expect(n[0].expanded).toBe(false);
    t.setExpanded("/r/notes", true);
    n = t.nodes();
    expect(n[0].path).toBe(childPath(root, "notes"));
    expect(n[0].children.map((x) => x.label)).toEqual(["b"]);
    expect(n[0].children[0].path).toBe(childPath("/r/notes", "b.md"));
    expect(n[1].path).toBe(childPath(root, "a.md"));
  });

  it("setEntries prunes vanished folders and their descendants", () => {
    const t = new BundleTree(root, false);
    t.setEntries(root, [{ name: "x", isDir: true }]);
    t.setEntries("/r/x", [{ name: "y", isDir: true }]);
    t.setEntries("/r/x/y", []);
    t.setExpanded("/r/x", true);
    t.setExpanded("/r/x/y", true);
    t.setEntries(root, []);
    expect(t.isLoaded("/r/x")).toBe(false);
    expect(t.isLoaded("/r/x/y")).toBe(false);
    expect(t.isExpanded("/r/x")).toBe(false);
    expect(t.loadedDirs()).toEqual([root]);
  });

  it("loadedAmong matches by pathKey", () => {
    const t = new BundleTree("C:\\Notes", true);
    t.setEntries("C:\\Notes", [{ name: "a", isDir: true }]);
    t.setEntries("C:\\Notes\\a", []);
    expect(t.loadedAmong(["c:\\notes\\A"])).toEqual(["C:\\Notes\\a"]);
  });
});

describe("conceptFileName", () => {
  it("trims, adds .md, rejects empty and separators", () => {
    expect(conceptFileName(" idea ")).toEqual({ name: "idea.md" });
    expect(conceptFileName("a.md")).toEqual({ name: "a.md" });
    expect(conceptFileName("v1.2 notes")).toEqual({ name: "v1.2 notes.md" });
    expect(conceptFileName("Meeting 2026.12.04")).toEqual({ name: "Meeting 2026.12.04.md" });
    expect(conceptFileName("a.txt")).toEqual({ name: "a.txt.md" });
    expect(conceptFileName("A.MD")).toEqual({ name: "A.MD" });
    expect(conceptFileName("  ")).toEqual({ error: "empty" });
    expect(conceptFileName("x/y")).toEqual({ error: "separator" });
    expect(conceptFileName("x\\y")).toEqual({ error: "separator" });
  });
});
