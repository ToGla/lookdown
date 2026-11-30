// Hidden frontmatter: its lines are replaced by nothing, selections stay below
// it, and user edits can't reach into it (Backspace at the first visible line,
// Select All + Delete). Reloads, undo/redo and the toggle itself may change it.

import { EditorSelection, EditorState, type Extension, StateField, Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { findFrontmatter } from "./frontmatter";
import { frontmatterShown, frontmatterStateExtensions, setFrontmatter } from "./frontmatter-state";

/** Where the visible document starts while frontmatter is hidden; null when nothing is hidden. */
export function hiddenFrontmatterEnd(state: EditorState): number | null {
  const block = findFrontmatter(state.doc);
  if (!block || frontmatterShown(state)) return null;
  return block.end;
}

function build(state: EditorState): DecorationSet {
  if (hiddenFrontmatterEnd(state) === null) return Decoration.none;
  const block = findFrontmatter(state.doc)!;
  return Decoration.set([Decoration.replace({ block: true }).range(0, block.to)]);
}

export const hiddenFrontmatter = StateField.define<DecorationSet>({
  create: build,
  update(value, tr) {
    if (tr.docChanged || tr.effects.some((e) => e.is(setFrontmatter))) return build(tr.state);
    return value;
  },
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))],
});

const keepSelectionBelow = EditorState.transactionFilter.of((tr) => {
  const end = hiddenFrontmatterEnd(tr.state);
  if (end === null) return tr;
  const sel = tr.newSelection;
  if (sel.ranges.every((r) => r.anchor >= end && r.head >= end)) return tr;
  const ranges = sel.ranges.map((r) => EditorSelection.range(Math.max(r.anchor, end), Math.max(r.head, end)));
  return [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }];
});

const protectHidden = EditorState.changeFilter.of((tr) => {
  if (tr.annotation(Transaction.userEvent) === undefined) return true;
  if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) return true;
  if (tr.effects.some((e) => e.is(setFrontmatter))) return true;
  const end = hiddenFrontmatterEnd(tr.startState);
  if (end === null) return true;
  // Drop the whole transaction, not just its hidden part: keeping half of a
  // compound edit (Alt-Up, drag and drop) would add bytes the user never typed.
  let touches = false;
  tr.changes.iterChangedRanges((from) => {
    if (from < end) touches = true;
  });
  return !touches;
});

export function frontmatterExtensions(): Extension {
  return [frontmatterStateExtensions(), hiddenFrontmatter, keepSelectionBelow, protectHidden];
}
