import type { Text } from "@codemirror/state";
import { findFrontmatter } from "../preview/frontmatter";
import { KEY } from "../preview/frontmatter-rows";

export interface OkfHeader {
  type: string;
  title: string;
  description: string;
}

function unquote(v: string): string {
  if (v.length >= 2) {
    const q = v[0];
    if ((q === '"' || q === "'") && v[v.length - 1] === q) {
      const inner = v.slice(1, -1);
      return q === "'" ? inner.replace(/''/g, "'") : inner;
    }
  }
  return v;
}

const indentOf = (s: string) => /^[ \t]*/.exec(s)![0].length;

/** Top-level scalar fields of the frontmatter block. Not a YAML parser. */
function topLevel(lines: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    const m = KEY.exec(lines[i]);
    if (!m) continue;
    const key = m[1].trim();
    const value = lines[i].slice(m[0].length).trim();
    if (/^[>|][-+]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (next.trim() !== "" && indentOf(next) === 0) break;
        if (next.trim() !== "") parts.push(next.trim());
        i++;
      }
      if (!out.has(key)) out.set(key, parts.join(" "));
    } else if (!out.has(key)) {
      out.set(key, unquote(value));
    }
  }
  return out;
}

export function okfHeader(doc: Text): OkfHeader | null {
  const fm = findFrontmatter(doc);
  if (!fm) return null;
  const lines: string[] = [];
  if (fm.contentTo > fm.contentFrom) {
    lines.push(...doc.sliceString(fm.contentFrom, fm.contentTo).split("\n"));
  }
  const f = topLevel(lines);
  const type = f.get("type") ?? "";
  if (!type) return null;
  return { type, title: f.get("title") ?? "", description: f.get("description") ?? "" };
}
