import { history, undo, undoDepth } from "@codemirror/commands";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  frontmatterSaved,
  frontmatterShown,
  frontmatterStateExtensions,
  frontmatterView,
  setFrontmatter,
  toggleFrontmatter,
} from "./frontmatter-state";
import { mdState } from "./test-helpers";

const state = (doc: string) => mdState(doc, { extensions: [frontmatterStateExtensions(), history()] });
const apply = (s: EditorState, spec: TransactionSpec) => s.update(spec).state;
const toggle = (s: EditorState) => apply(s, toggleFrontmatter(s));
const view = (s: EditorState) => s.field(frontmatterView);
function undone(s: EditorState): EditorState {
  let out = s;
  undo({ state: s, dispatch: (tr) => (out = tr.state) });
  return out;
}

describe("visibility", () => {
  it("starts hidden", () => {
    expect(frontmatterShown(state("---\nk: v\n---\nx"))).toBe(false);
    expect(view(state("x"))).toEqual({ visible: false, inserted: false });
  });

  it("no line break after the block: always shown", () => {
    expect(frontmatterShown(state("---\nk: v\n---"))).toBe(true);
  });
});

describe("toggleFrontmatter", () => {
  it("toggle shows existing frontmatter without an edit", () => {
    const doc = "---\nk: v\n---\nx";
    const s0 = state(doc);
    const tr = s0.update(toggleFrontmatter(s0));
    expect(tr.docChanged).toBe(false);
    expect(tr.effects.some((e) => !e.is(setFrontmatter))).toBe(true); // scrolls the block into view
    const s1 = tr.state;
    expect(view(s1).visible).toBe(true);
    expect(frontmatterShown(s1)).toBe(true);
    expect(undoDepth(s1)).toBe(0);
    const s2 = toggle(s1);
    expect(s2.doc.toString()).toBe(doc);
    expect(view(s2).visible).toBe(false);
    expect(undoDepth(s2)).toBe(0);
  });

  it("toggle inserts an empty block when there is none", () => {
    const s = toggle(state("x\n"));
    expect(s.doc.toString()).toBe("---\n\n---\nx\n");
    expect(s.selection.main.head).toBe(4);
    expect(view(s)).toEqual({ visible: true, inserted: true });
  });

  it("toggle off removes a still-empty inserted block", () => {
    const s = toggle(toggle(state("x\n")));
    expect(s.doc.toString()).toBe("x\n");
    expect(view(s)).toEqual({ visible: false, inserted: false });

    const on = toggle(state("x\n"));
    const spaced = apply(on, { changes: { from: 4, insert: "  " }, userEvent: "input" });
    expect(toggle(spaced).doc.toString()).toBe("x\n");
  });

  it("toggle off keeps an inserted block with content", () => {
    const on = toggle(state("x\n"));
    const typed = apply(on, { changes: { from: 4, insert: "t: 1" }, userEvent: "input" });
    const off = toggle(typed);
    expect(off.doc.toString()).toBe("---\nt: 1\n---\nx\n");
    expect(view(off).visible).toBe(false);
  });

  it("toggle inserts a block when shown but the block is gone", () => {
    const s0 = state("x\n");
    const s = apply(s0, { effects: setFrontmatter.of({ visible: true, inserted: false }) });
    expect(toggle(s).doc.toString()).toBe("---\n\n---\nx\n");
    expect(view(toggle(s)).visible).toBe(true);
  });

  it("undo of the insert hides again", () => {
    const s = undone(toggle(state("x\n")));
    expect(s.doc.toString()).toBe("x\n");
    expect(view(s)).toEqual({ visible: false, inserted: false });
  });

  it("undo of the removal shows the block again", () => {
    const s = undone(toggle(toggle(state("x\n"))));
    expect(s.doc.toString()).toBe("---\n\n---\nx\n");
    expect(view(s).visible).toBe(true);
  });
});

describe("edits", () => {
  it("a block typed into existence becomes visible", () => {
    const s0 = state("---\nk: v\n");
    const typed = apply(s0, { changes: { from: s0.doc.length, insert: "---\n" }, userEvent: "input" });
    expect(view(typed).visible).toBe(true);
    const reloaded = apply(s0, { changes: { from: s0.doc.length, insert: "---\n" } });
    expect(view(reloaded).visible).toBe(false);
  });

  it("a block shown for lack of a line break stays shown when the user adds one", () => {
    const s0 = state("---\nk: v\n---");
    const typed = apply(s0, { changes: { from: s0.doc.length, insert: "\n" }, userEvent: "input" });
    expect(frontmatterShown(typed)).toBe(true);
  });

  it("saving clears inserted", () => {
    const on = toggle(state("x\n"));
    const saved = apply(on, frontmatterSaved(on)!);
    expect(view(saved)).toEqual({ visible: true, inserted: false });
    const off = toggle(saved);
    expect(off.doc.toString()).toBe("---\n\n---\nx\n");
    expect(view(off).visible).toBe(false);
    expect(frontmatterSaved(saved)).toBeNull();
  });

  it("inserted clears when the block is gone", () => {
    const on = toggle(state("x\n"));
    const gone = apply(on, { changes: { from: 0, to: 9 }, userEvent: "delete" });
    expect(gone.doc.toString()).toBe("x\n");
    expect(view(gone).inserted).toBe(false);
  });
});
