import { moveLineUp } from "@codemirror/commands";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { frontmatterExtensions, hiddenFrontmatter, hiddenFrontmatterEnd } from "./frontmatter-hide";
import { setFrontmatter, toggleFrontmatter } from "./frontmatter-state";
import { mdState } from "./test-helpers";

const D = "---\nk: v\n---\nbody\n"; // to = 12, end = 13
const state = (doc = D) => mdState(doc, { selection: { anchor: doc.length }, extensions: [frontmatterExtensions()] });
const apply = (s: EditorState, spec: TransactionSpec) => s.update(spec).state;

function hidden(s: EditorState): { from: number; to: number; block: boolean }[] {
  const out: { from: number; to: number; block: boolean }[] = [];
  for (const c = s.field(hiddenFrontmatter).iter(); c.value; c.next()) {
    out.push({ from: c.from, to: c.to, block: !!c.value.spec.block });
  }
  return out;
}

describe("hidden frontmatter", () => {
  it("hides the whole block", () => {
    const s = state();
    expect(hiddenFrontmatterEnd(s)).toBe(13);
    expect(hidden(s)).toEqual([{ from: 0, to: 12, block: true }]);
    const shown = apply(s, toggleFrontmatter(s));
    expect(hidden(shown)).toEqual([]);
    expect(hiddenFrontmatterEnd(shown)).toBeNull();
    expect(hidden(state("---\nk: v\n---"))).toEqual([]);
    expect(hidden(state("body\n"))).toEqual([]);
  });

  it("selections stay below the hidden block", () => {
    const s = state();
    expect(apply(s, { selection: { anchor: 0 } }).selection.main.head).toBe(13);
    const all = apply(s, { selection: { anchor: 0, head: D.length } }).selection.main;
    expect([all.anchor, all.head]).toEqual([13, D.length]);
  });

  it("typing below the hidden block works", () => {
    const s = apply(state(), { changes: { from: 13, insert: "x" }, userEvent: "input" });
    expect(s.doc.toString()).toBe("---\nk: v\n---\nxbody\n");
  });

  it("backspace below hidden frontmatter changes nothing", () => {
    const s = state();
    expect(apply(s, { changes: { from: 12, to: 13 }, userEvent: "delete.backward" }).doc.toString()).toBe(D);
    expect(apply(s, { changes: { from: 0, to: D.length }, userEvent: "delete" }).doc.toString()).toBe(D);
  });

  it("an edit reaching into the hidden block is dropped whole", () => {
    const doc = "---\nk: v\n---\nbody\nmore\n"; // body 13-17, more 18-22
    const s = state(doc);
    let moved = s;
    moveLineUp({ state: apply(s, { selection: { anchor: 13 } }), dispatch: (tr) => (moved = tr.state) });
    expect(moved.doc.toString()).toBe(doc);
    const drop = (at: number) =>
      apply(s, { changes: [{ from: at, insert: "more" }, { from: 18, to: 22 }], userEvent: "input.drop" });
    expect(drop(0).doc.toString()).toBe(doc);
    expect(drop(12).doc.toString()).toBe(doc);
    expect(apply(s, { changes: { from: 0, insert: "x" }, userEvent: "input.paste" }).doc.toString()).toBe(doc);
  });

  it("reloads and toggles may change it", () => {
    const s = state();
    expect(apply(s, { changes: { from: 0, to: 13 } }).doc.toString()).toBe("body\n");
    const viaEffect = apply(s, {
      changes: { from: 0, to: 13 },
      userEvent: "delete",
      effects: setFrontmatter.of({ visible: false, inserted: false }),
    });
    expect(viaEffect.doc.toString()).toBe("body\n");
  });

  it("shown: no protection", () => {
    const s0 = state();
    const s = apply(s0, toggleFrontmatter(s0));
    expect(apply(s, { changes: { from: 5, insert: "x" }, userEvent: "input" }).doc.toString()).toBe(
      "---\nkx: v\n---\nbody\n",
    );
    expect(apply(s, { selection: { anchor: 0 } }).selection.main.head).toBe(0);
  });
});
