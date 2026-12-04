// Shown frontmatter: each line is a table row over the raw text, the grid-table
// technique. A `key: value` line has a key cell (the key plus its hidden colon)
// and a value cell; other lines (list items, nested keys, comments) leave the key
// cell empty (CSS) and sit in the value column. The cursor line shows raw YAML.

import type { Handler } from "./decorations";
import { frontmatterShown } from "./frontmatter-state";

export const KEY = /^([^\s#:][^:]*):(?=[ \t]|$)[ \t]*/;

export const frontmatterHandlers: Record<string, Handler> = {
  Frontmatter(node, state, emit) {
    if (!frontmatterShown(state)) return false;
    const doc = state.doc;
    const first = doc.lineAt(node.from).number;
    const last = doc.lineAt(node.to).number;
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      if (line.to < emit.range.from || line.from > emit.range.to) continue;
      if (emit.revealed(line.from, line.to)) {
        emit.line("cm-ld-fm cm-ld-fm-raw", line.from);
        continue;
      }
      if (n === first || n === last) {
        emit.line("cm-ld-fm cm-ld-fm-fence", line.from);
        emit.hide(line.from, line.to);
        continue;
      }
      const key = KEY.exec(line.text);
      if (!key) {
        emit.line("cm-ld-fm cm-ld-fm-row cm-ld-fm-cont", line.from);
        emit.mark("cm-ld-fm-value", line.from, line.to);
        continue;
      }
      const colon = line.from + key[1].length;
      const value = line.from + key[0].length;
      emit.line("cm-ld-fm cm-ld-fm-row", line.from);
      // The hidden colon and spaces stay inside the key cell, so the row has no stray children.
      emit.mark("cm-ld-fm-key", line.from, value, true);
      emit.hide(colon, value);
      emit.mark("cm-ld-fm-value", value, line.to);
    }
    return false;
  },
};
