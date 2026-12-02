import { markdownLanguage } from "@codemirror/lang-markdown";
import { Language, LanguageSupport } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import type { MarkdownParser } from "@lezer/markdown";
import { frontmatterSyntax } from "./frontmatter";

// markdown() would pull in lang-html, css and javascript (and autoCloseTags).
const language = new Language(
  markdownLanguage.data,
  (markdownLanguage.parser as MarkdownParser).configure([frontmatterSyntax]),
  [],
  "markdown",
);

export function markdownSupport(): Extension {
  return new LanguageSupport(language);
}
