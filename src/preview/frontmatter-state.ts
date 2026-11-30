// Per-tab frontmatter visibility and the toggle. Each tab has its own
// EditorState, so a field here is per tab for free. The state travels with undo
// history, so undoing the toggle's insert or removal restores visibility too.

import { invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { findFrontmatter, isBlankContent } from "./frontmatter";

export interface FrontmatterView {
  visible: boolean;
  /** The toggle inserted the block and it hasn't been saved since. */
  inserted: boolean;
}

/** The empty block toggle-on inserts when the file has none. */
const EMPTY_BLOCK = "---\n\n---\n";

export const setFrontmatter = StateEffect.define<FrontmatterView>();

const HIDDEN: FrontmatterView = { visible: false, inserted: false };

export const frontmatterView = StateField.define<FrontmatterView>({
  create: () => HIDDEN,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFrontmatter)) return e.value;
    if (!tr.docChanged) return value;
    const userEdit = tr.annotation(Transaction.userEvent) !== undefined;
    // A block shown because nothing follows it (`end === to`) stays shown when the
    // user types after it, instead of hiding under the cursor.
    const before = findFrontmatter(tr.startState.doc);
    if (!value.visible && userEdit && before && before.end === before.to) return { ...value, visible: true };
    // A block the user types into existence shows, so it doesn't vanish under the cursor.
    if (!value.visible && userEdit && !before && findFrontmatter(tr.newDoc)) {
      return { visible: true, inserted: false };
    }
    if (value.inserted && !findFrontmatter(tr.newDoc)) return { ...value, inserted: false };
    return value;
  },
});

/** Shown when toggled on, or when no line break follows the block (hiding it would trap the cursor). */
export function frontmatterShown(state: EditorState): boolean {
  if (state.field(frontmatterView, false)?.visible) return true;
  const block = findFrontmatter(state.doc);
  return block !== null && block.end === block.to;
}

const noHistory = Transaction.addToHistory.of(false);
// The toggle's insert and removal are undo steps of their own, never merged with typing.
const ownStep = isolateHistory.of("full");

export function toggleFrontmatter(state: EditorState): TransactionSpec {
  const value = state.field(frontmatterView);
  const block = findFrontmatter(state.doc);
  // No block (also when shown but its fence was deleted): start one.
  if (!block) {
    return {
      changes: { from: 0, insert: EMPTY_BLOCK },
      selection: { anchor: 4 },
      effects: setFrontmatter.of({ visible: true, inserted: true }),
      scrollIntoView: true,
      userEvent: "input",
      annotations: ownStep,
    };
  }
  if (!value.visible) {
    return {
      effects: [setFrontmatter.of({ ...value, visible: true }), EditorView.scrollIntoView(0, { y: "start" })],
      annotations: noHistory,
    };
  }
  if (value.inserted && isBlankContent(state.doc, block)) {
    return { changes: { from: 0, to: block.end }, effects: setFrontmatter.of(HIDDEN), userEvent: "delete", annotations: ownStep };
  }
  return { effects: setFrontmatter.of({ ...value, visible: false }), annotations: noHistory };
}

/** Shows frontmatter without an edit or undo step (a reloaded tab keeps its visibility). */
export function showFrontmatter(): TransactionSpec {
  return { effects: setFrontmatter.of({ visible: true, inserted: false }), annotations: noHistory };
}

/** After a save the inserted block is part of the file: toggling off only hides it. */
export function frontmatterSaved(state: EditorState): TransactionSpec | null {
  const value = state.field(frontmatterView, false);
  if (!value?.inserted) return null;
  return { effects: setFrontmatter.of({ ...value, inserted: false }), annotations: noHistory };
}

export function frontmatterStateExtensions(): Extension {
  return [
    frontmatterView,
    invertedEffects.of((tr) =>
      tr.effects.some((e) => e.is(setFrontmatter)) ? [setFrontmatter.of(tr.startState.field(frontmatterView))] : [],
    ),
  ];
}
