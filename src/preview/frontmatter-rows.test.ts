import { describe, expect, it } from "vitest";
import { buildDecorations } from "./decorations";
import { frontmatterExtensions } from "./frontmatter-hide";
import { toggleFrontmatter } from "./frontmatter-state";
import { describeDecorations, mdState } from "./test-helpers";

// "---" 0-3 | "title: My note" 4-18 | "tags:" 19-24 | "  - a" 25-30 | "---" 31-34 | "body" 35-39
const DOC = "---\ntitle: My note\ntags:\n  - a\n---\nbody";

function decos(doc: string, opts: { show?: boolean; reveal?: boolean; cursor?: number } = {}): string[] {
  let s = mdState(doc, { reveal: opts.reveal, extensions: [frontmatterExtensions()] });
  if (opts.show ?? true) s = s.update(toggleFrontmatter(s)).state;
  // Placed after showing: while hidden, the cursor is kept below the block.
  s = s.update({ selection: { anchor: opts.cursor ?? doc.length } }).state;
  return describeDecorations(buildDecorations(s, 0, s.doc.length));
}
const at = (out: string[], from: number, to: number) =>
  out.filter((l) => {
    const m = /(\d+)(?:-(\d+))?$/.exec(l)!;
    return +m[1] >= from && +(m[2] ?? m[1]) <= to;
  });

describe("frontmatter rows", () => {
  it("hidden: no row decorations", () => {
    expect(at(decos(DOC, { show: false }), 0, 34)).toEqual([]);
  });

  it("fences become edges", () => {
    const out = decos(DOC);
    expect(out).toContain("line cm-ld-fm cm-ld-fm-fence 0");
    expect(out).toContain("hide 0-3");
    expect(out).toContain("line cm-ld-fm cm-ld-fm-fence 31");
    expect(out).toContain("hide 31-34");
  });

  it("a key line is a row", () => {
    expect(at(decos(DOC), 4, 18).sort()).toEqual(
      ["line cm-ld-fm cm-ld-fm-row 4", "mark cm-ld-fm-key 4-11", "hide 9-11", "mark cm-ld-fm-value 11-18"].sort(),
    );
  });

  it("a key with no value", () => {
    expect(at(decos(DOC), 19, 24).sort()).toEqual(
      ["line cm-ld-fm cm-ld-fm-row 19", "mark cm-ld-fm-key 19-24", "hide 23-24"].sort(),
    );
  });

  it("other lines sit in the value column", () => {
    expect(at(decos(DOC), 25, 30).sort()).toEqual(
      ["line cm-ld-fm cm-ld-fm-row cm-ld-fm-cont 25", "mark cm-ld-fm-value 25-30"].sort(),
    );
  });

  it("the cursor line is raw", () => {
    const out = decos(DOC, { reveal: true, cursor: 6 });
    expect(at(out, 4, 18)).toEqual(["line cm-ld-fm cm-ld-fm-raw 4"]);
    expect(out).toContain("mark cm-ld-fm-key 19-24");
  });

  it("a fence under the cursor shows as raw text", () => {
    const out = decos(DOC, { reveal: true, cursor: 1 });
    expect(at(out, 0, 3)).toEqual(["line cm-ld-fm cm-ld-fm-raw 0"]);
    expect(out).toContain("line cm-ld-fm cm-ld-fm-fence 31");
  });

  it("values are not markdown", () => {
    expect(decos("---\ntags: [a, b]\n---\n").some((l) => l.includes("cm-ld-link"))).toBe(false);
  });
});
