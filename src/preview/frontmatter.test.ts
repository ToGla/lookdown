import { syntaxTree } from "@codemirror/language";
import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { findFrontmatter, isBlankContent, markdownToCopy } from "./frontmatter";
import { mdState } from "./test-helpers";

const text = (s: string) => Text.of(s.split("\n"));

/** Node names (with ranges) the parser produces for `doc`. */
function nodes(doc: string): { name: string; from: number; to: number }[] {
  const out: { name: string; from: number; to: number }[] = [];
  syntaxTree(mdState(doc)).iterate({
    enter(n) {
      out.push({ name: n.name, from: n.from, to: n.to });
    },
  });
  return out;
}

describe("findFrontmatter", () => {
  it("finds a closed block", () => {
    expect(findFrontmatter(text("---\ntitle: A\n---\n# H\n"))).toEqual({
      to: 16,
      end: 17,
      contentFrom: 4,
      contentTo: 12,
    });
  });

  it("accepts ... and trailing whitespace", () => {
    const doc = "--- \nk: v\n...\t\nx";
    const b = findFrontmatter(text(doc));
    expect(b).not.toBeNull();
    expect(b?.to).toBe(doc.indexOf("...\t") + 4);
  });

  it("empty block", () => {
    const b = findFrontmatter(text("---\n---\n"));
    expect(b).toEqual({ to: 7, end: 8, contentFrom: 4, contentTo: 4 });
    expect(isBlankContent(text("---\n---\n"), b!)).toBe(true);
    const spaces = text("---\n \n---");
    expect(isBlankContent(spaces, findFrontmatter(spaces)!)).toBe(true);
    const full = text("---\nk: v\n---");
    expect(isBlankContent(full, findFrontmatter(full)!)).toBe(false);
  });

  it("no line break after the closing fence", () => {
    const b = findFrontmatter(text("---\nk: v\n---"));
    expect(b?.end).toBe(b?.to);
  });

  it("an unclosed fence is ordinary markdown", () => {
    expect(findFrontmatter(text("---\ntitle: A\n"))).toBeNull();
    expect(nodes("---\ntitle: A\n").some((n) => n.name === "HorizontalRule" && n.from === 0)).toBe(true);
    expect(nodes("---\ntitle: A\n").some((n) => n.name === "Frontmatter")).toBe(false);
  });

  it("--- not on line 1", () => {
    expect(findFrontmatter(text("\n---\nk: v\n---\n"))).toBeNull();
    expect(nodes("\n---\nk: v\n---\n").some((n) => n.name === "Frontmatter")).toBe(false);
  });
});

describe("frontmatter syntax", () => {
  it("parses as one Frontmatter node", () => {
    const doc = "---\ntitle: A\ntags: [a, b]\n---\n\n# Body\n";
    const all = nodes(doc);
    const top = all.filter((n) => n.name !== "Document" && !all.some((p) => p !== n && p.name !== "Document" && p.from <= n.from && p.to >= n.to && (p.from !== n.from || p.to !== n.to)));
    expect(top.map((n) => n.name)).toEqual(["Frontmatter", "ATXHeading1"]);
    expect(top[0]).toMatchObject({ from: 0, to: 29 });
    const inside = all.filter((n) => n.from >= 0 && n.to <= 29);
    for (const bad of ["HorizontalRule", "SetextHeading2", "Link"]) {
      expect(inside.some((n) => n.name === bad)).toBe(false);
    }
    expect(all.filter((n) => n.name === "FrontmatterMark").map((n) => [n.from, n.to])).toEqual([
      [0, 3],
      [26, 29],
    ]);
  });

  it("parser and finder agree", () => {
    for (const doc of [
      "---\ntitle: A\n---\n# H\n",
      "--- \nk: v\n...\t\nx",
      "---\n---\n",
      "---\nk: v\n---",
      "---\ntitle: A\n",
      "\n---\nk: v\n---\n",
    ]) {
      const node = nodes(doc).find((n) => n.name === "Frontmatter");
      expect(node?.to, doc).toBe(findFrontmatter(text(doc))?.to);
    }
  });
});

describe("markdownToCopy", () => {
  const copy = (s: string) => markdownToCopy(text(s));

  it("copies the whole text when there is no frontmatter", () => {
    expect(copy("# A\n\nb")).toBe("# A\n\nb");
  });

  it("drops the frontmatter and the blank lines after it", () => {
    expect(copy("---\nsrc: chat\n---\n\n\n# A\nb")).toBe("# A\nb");
  });

  it("drops a block closed by ...", () => {
    expect(copy("---\nsrc: chat\n...\n# A")).toBe("# A");
  });

  it("is empty for a file holding only frontmatter", () => {
    expect(copy("---\nsrc: chat\n---")).toBe("");
    expect(copy("---\n---\n\n")).toBe("");
  });

  it("keeps an unclosed --- (not frontmatter)", () => {
    expect(copy("---\n# A\nb")).toBe("---\n# A\nb");
  });

  it("keeps a later rule", () => {
    expect(copy("# A\n\n---\n\nb")).toBe("# A\n\n---\n\nb");
  });

  it("treats whitespace-only lines after the block as blank and keeps the rest verbatim", () => {
    expect(copy("---\na: 1\n---\n   \n\t\nbody  \n")).toBe("body  \n");
  });
});
