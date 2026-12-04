import { describe, expect, it } from "vitest";
import { resolveConceptLink } from "./links";

describe("resolveConceptLink", () => {
  const doc = "/b/tables/orders.md";
  it("relative paths resolve from the file's folder", () =>
    expect(resolveConceptLink(doc, "customers.md", "/b", false)).toBe("/b/tables/customers.md"));
  it("a document at a drive root keeps the root", () =>
    expect(resolveConceptLink("C:\\a.md", "x.md", "C:\\", true)).toBe("C:\\x.md"));
  it("../ climbs", () => expect(resolveConceptLink(doc, "../metrics/m.md", "/b", false)).toBe("/b/metrics/m.md"));
  it("/ resolves from the bundle root", () =>
    expect(resolveConceptLink(doc, "/metrics/m.md", "/b", false)).toBe("/b/metrics/m.md"));
  it("/ outside a bundle gives null", () => expect(resolveConceptLink(doc, "/m.md", null, false)).toBeNull());
  it("/ from a file outside the open bundle gives null", () =>
    expect(resolveConceptLink("/other/a.md", "/m.md", "/b", false)).toBeNull());
  it("drops fragment and query", () => expect(resolveConceptLink(doc, "c.md?x=1#part", "/b", false)).toBe("/b/tables/c.md"));
  it("decodes percent-encoding", () => expect(resolveConceptLink(doc, "my%20note.md", "/b", false)).toBe("/b/tables/my note.md"));
  it("keeps Windows separators", () =>
    expect(resolveConceptLink("C:\\b\\t\\o.md", "/m/x.md", "C:\\b", true)).toBe("C:\\b\\m\\x.md"));
  it("keeps Windows separators for relative links", () =>
    expect(resolveConceptLink("C:\\b\\t\\o.md", "../m/x.md", "C:\\b", true)).toBe("C:\\b\\m\\x.md"));
  it("non-.md and web links give null", () => {
    expect(resolveConceptLink(doc, "a.png", "/b", false)).toBeNull();
    expect(resolveConceptLink(doc, "https://x/a.md", "/b", false)).toBeNull();
  });
  it("a UNC document gives null", () => expect(resolveConceptLink("//host/s/a.md", "b.md", null, false)).toBeNull());
  it("a root link cannot climb out of the bundle", () =>
    expect(resolveConceptLink(doc, "/../x.md", "/b", false)).toBeNull());
});
