// YAML frontmatter: a `---` line at the very start of the document, closed by a
// later `---` or `...` line. Recognised by a small parser extension (so the block
// is not parsed as a rule and a setext heading) and by `findFrontmatter`.

import type { Text } from "@codemirror/state";
import type { Input } from "@lezer/common";
import type { BlockContext, Line, MarkdownConfig } from "@lezer/markdown";

const OPEN = /^---[ \t]*$/;
const CLOSE = /^(?:---|\.\.\.)[ \t]*$/;

/** A frontmatter block. It always starts at 0. */
export interface FrontmatterBlock {
  /** End of the closing fence line. */
  to: number;
  /** `to + 1` when a line break follows the closing fence, else `to`. */
  end: number;
  /** The text between the fence lines (equal when empty). */
  contentFrom: number;
  contentTo: number;
}

export function findFrontmatter(doc: Text): FrontmatterBlock | null {
  if (!OPEN.test(doc.line(1).text)) return null;
  for (let n = 2; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (!CLOSE.test(line.text)) continue;
    const contentFrom = doc.line(2).from;
    return {
      to: line.to,
      end: n < doc.lines ? line.to + 1 : line.to,
      contentFrom,
      contentTo: Math.max(contentFrom, line.from - 1),
    };
  }
  return null;
}

/** The block's content is empty or whitespace only. */
export function isBlankContent(doc: Text, b: FrontmatterBlock): boolean {
  return doc.sliceString(b.contentFrom, b.contentTo).trim() === "";
}

/** The text to copy for a chat: all of it, minus frontmatter and the blank lines after it. */
export function markdownToCopy(doc: Text): string {
  const block = findFrontmatter(doc);
  if (!block) return doc.toString();
  return doc.sliceString(block.end).replace(/^(?:[ \t]*(?:\n|$))+/, "");
}

/**
 * End offset of the closing fence line, scanning the raw input after the opening
 * line. The scan must come before consuming lines: a block parser can't go back.
 * `input` is internal in the typings (only `peekLine` is public, one line ahead);
 * the parser tests catch it if a @lezer/markdown update removes it.
 */
function closingEnd(cx: BlockContext, openEnd: number): number | null {
  const input = (cx as unknown as { input: Input }).input;
  const start = openEnd + 1;
  if (start > input.length) return null;
  const rest = input.read(start, input.length);
  let pos = 0;
  for (;;) {
    const nl = rest.indexOf("\n", pos);
    const lineText = rest.slice(pos, nl < 0 ? rest.length : nl);
    if (CLOSE.test(lineText)) return start + pos + lineText.length;
    if (nl < 0) return null;
    pos = nl + 1;
  }
}

export const frontmatterSyntax: MarkdownConfig = {
  defineNodes: [{ name: "Frontmatter", block: true }, "FrontmatterMark"],
  parseBlock: [
    {
      name: "Frontmatter",
      before: "HorizontalRule",
      parse(cx: BlockContext, line: Line): boolean {
        if (cx.lineStart !== 0 || !OPEN.test(line.text)) return false;
        const openEnd = line.text.length;
        const end = closingEnd(cx, openEnd);
        if (end === null) return false;
        // `line` is updated in place by nextLine; stop on the closing fence line.
        while (cx.nextLine() && cx.lineStart + line.text.length < end) {}
        const marks = [cx.elt("FrontmatterMark", 0, 3), cx.elt("FrontmatterMark", cx.lineStart, cx.lineStart + 3)];
        cx.nextLine();
        cx.addElement(cx.elt("Frontmatter", 0, end, marks));
        return true;
      },
    },
  ],
};
