import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { okfHeader } from "./okf";

const doc = (s: string) => Text.of(s.split("\n"));

describe("okfHeader", () => {
  it("reads type, title and description", () => {
    expect(
      okfHeader(doc("---\ntype: Metric\ntitle: Revenue\ndescription: Monthly revenue\n---\n# x")),
    ).toEqual({ type: "Metric", title: "Revenue", description: "Monthly revenue" });
  });
  it("no type gives null", () => {
    expect(okfHeader(doc("---\ntitle: A\n---"))).toBeNull();
  });
  it("empty type gives null", () => {
    expect(okfHeader(doc("---\ntype:\n---"))).toBeNull();
  });
  it("strips matching quotes", () => {
    const h = okfHeader(doc("---\ntype: \"BigQuery Table\"\ntitle: 'It''s'\n---"));
    expect(h?.type).toBe("BigQuery Table");
    expect(h?.title).toBe("It's");
  });
  it("ignores nested and list lines", () => {
    expect(okfHeader(doc("---\nmeta:\n  type: Nested\n---"))).toBeNull();
    expect(okfHeader(doc("---\ntype: A\ntags:\n  - title: x\n---"))?.title).toBe("");
  });
  it("folded description joins indented lines", () => {
    const h = okfHeader(doc("---\ntype: A\ndescription: >\n  one\n  two\ntitle: T\n---"));
    expect(h?.description).toBe("one two");
    expect(h?.title).toBe("T");
  });
  it("no frontmatter gives null", () => {
    expect(okfHeader(doc("# x"))).toBeNull();
  });
});
