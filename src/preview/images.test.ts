import { history, undoDepth } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { buildDecorations } from "./decorations";
import { ImageCache, type ImageIO } from "./image-loader";
import { resolveImage } from "./image-path";
import { imageBlocks, imageExtensions, imageField, previewConfig, setDocPath } from "./images";
import { markdownSupport } from "./markdown";
import { at, describeDecorations, mdState } from "./test-helpers";
import { ImageChipWidget } from "./widgets";

const D = { docPath: "/d/a.md" };

function decos(doc: string, opts: Parameters<typeof mdState>[1] = {}): string[] {
  const s = mdState(doc, { ...D, ...opts });
  return describeDecorations(buildDecorations(s, 0, s.doc.length));
}

describe("imageBlocks", () => {
  it("gives one block per image at the end of its line, in order, resolving references", () => {
    const doc = "x ![a](i.png) ![b][r]\n\n[r]: j.png";
    const s = mdState(doc, D);
    const end = s.doc.line(1).to;
    expect(imageBlocks(s)).toEqual([
      { pos: end, alt: "a", source: { kind: "local", path: "/d/i.png" }, href: null },
      { pos: end, alt: "b", source: { kind: "local", path: "/d/j.png" }, href: null },
    ]);
  });

  it("imageField holds the same blocks as block widgets", () => {
    const s = mdState("x ![a](i.png) ![b](k.png)", D);
    const out = describeDecorations(s.field(imageField));
    const end = s.doc.length;
    expect(out).toEqual([`widget image ${end}-${end}`, `widget image ${end}-${end}`]);
  });

  it("takes href from an enclosing openable link", () => {
    const [b] = imageBlocks(mdState("[![a](i.png)](https://e.com)", D));
    expect(b.href).toBe("https://e.com");
    expect(b.source).toEqual({ kind: "local", path: "/d/i.png" });
  });

  it("ignores an enclosing link that is not openable", () => {
    const [b] = imageBlocks(mdState("[![a](i.png)](other.md)", D));
    expect(b.href).toBeNull();
  });

  it("marks web images", () => {
    const [b] = imageBlocks(mdState("![w](https://e.com/p.png)", D));
    expect(b.source).toEqual({ kind: "web", url: "https://e.com/p.png" });
  });

  it("an image in a grid cell is a chip, not a block", () => {
    const doc = "| a | b |\n|---|---|\n| ![c](i.png) | d |";
    const s = mdState(doc, D);
    expect(imageBlocks(s)).toEqual([]);
    const from = at(s, "![c]");
    expect(decos(doc)).toContain(`widget image-chip ${from}-${from + "![c](i.png)".length}`);
  });

  it("image chip does not swallow clicks", () => {
    expect(new ImageChipWidget("a").ignoreEvent(new Event("mousedown"))).toBe(false);
  });

  it("hides the image syntax unless revealed", () => {
    expect(decos("![a](i.png)")).toEqual(["hide 0-11"]);
    expect(decos("![a](i.png)", { reveal: true, selection: { anchor: 3 } })).toEqual([]);
  });

  it("images in a heading, list item or quote give a block at that line's end", () => {
    for (const doc of ["# T ![a](i.png)\n\nnext", "- ![a](i.png)\n- next", "> ![a](i.png)\n> more"]) {
      const s = mdState(doc, D);
      expect(imageBlocks(s).map((b) => b.pos)).toEqual([s.doc.line(1).to]);
    }
  });

  it("an image with no destination stays plain text", () => {
    for (const doc of ["See ![note] here", "![a][nope]", "![[x.png]]"]) {
      expect(imageBlocks(mdState(doc, D))).toEqual([]);
      expect(decos(doc).filter((d) => d.startsWith("hide") || d.startsWith("widget"))).toEqual([]);
    }
  });

  it("an image with no destination in a grid cell is not a chip", () => {
    const doc = "| a |\n|---|\n| ![a][nope] |";
    expect(decos(doc).some((d) => d.includes("image-chip"))).toBe(false);
  });

  it("a defined reference image still renders", () => {
    const doc = "![b][r]\n\n[r]: j.png";
    expect(imageBlocks(mdState(doc, D)).map((b) => b.source)).toEqual([{ kind: "local", path: "/d/j.png" }]);
    expect(decos(doc)).toContain("hide 0-7");
  });
});

describe("setDocPath", () => {
  const make = () =>
    EditorState.create({
      doc: "![x](pic.png)",
      extensions: [markdownSupport(), history(), imageExtensions({ docPath: null, images: null })],
    });

  it("re-resolves images against the new path", () => {
    const s = make();
    const next = s.update(setDocPath(s, "/d/a.md")).state;
    expect(imageBlocks(next)[0].source).toEqual(resolveImage("/d/a.md", "pic.png"));
    expect(next.field(imageField)).not.toBe(s.field(imageField));
  });

  it("keeps the image cache", () => {
    const images = new ImageCache({ read: async () => null } as unknown as ImageIO);
    const s = EditorState.create({ doc: "x", extensions: [imageExtensions({ docPath: null, images })] });
    const next = s.update(setDocPath(s, "/d/a.md")).state;
    expect(next.facet(previewConfig).images).toBe(images);
    expect(next.facet(previewConfig).docPath).toBe("/d/a.md");
  });

  it("adds no undo step", () => {
    let s = make();
    s = s.update({ changes: { from: 0, insert: "a" }, userEvent: "input.type" }).state;
    const next = s.update(setDocPath(s, "/d/a.md")).state;
    expect(undoDepth(next)).toBe(1);
  });
});
