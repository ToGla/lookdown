import { expect, test } from "vitest";
import { OPEN_FILTERS, buttonIndex } from "./host";
import { FakeHost } from "./test-host";

test("the open dialog filters Markdown, with an All files option", () => {
  expect(OPEN_FILTERS).toEqual([
    { name: "Markdown", extensions: ["md", "markdown"] },
    { name: "All files", extensions: ["*"] },
  ]);
});

test("dialog answers map to button indexes; anything else is the last (Cancel)", () => {
  const three: [string, string, string] = ["Save", "Don't save", "Cancel"];
  expect(buttonIndex("Save", three)).toBe(0);
  expect(buttonIndex("Don't save", three)).toBe(1);
  expect(buttonIndex("Cancel", three)).toBe(2);
  expect(buttonIndex("Yes", three)).toBe(0);
  expect(buttonIndex("No", three)).toBe(1);
  expect(buttonIndex("", three)).toBe(2);
  const two: [string, string] = ["Overwrite", "Cancel"];
  expect(buttonIndex("Overwrite", two)).toBe(0);
  expect(buttonIndex("Ok", two)).toBe(0);
  expect(buttonIndex("No", two)).toBe(1);
  expect(buttonIndex("Cancel", two)).toBe(1);
});

test("FakeHost listDir derives folders from files", async () => {
  const host = new FakeHost();
  host.setFile("/b/a.md", "a");
  host.setFile("/b/n/c.md", "c");
  host.dirs.add("/b/empty");
  const got = (await host.listDir("/b")).sort((x, y) => x.name.localeCompare(y.name));
  expect(got).toEqual([
    { name: "a.md", isDir: false },
    { name: "empty", isDir: true },
    { name: "n", isDir: true },
  ]);
  await expect(host.listDir("/nope")).rejects.toThrow("no such folder: /nope");
});

test("FakeHost reports changes inside the watched folder", async () => {
  const host = new FakeHost();
  const seen: { root: string; dirs: string[] }[] = [];
  host.onBundleChanged((c) => seen.push(c));
  host.setFile("/b/a.md", "a");
  expect(seen).toEqual([]);
  await host.watchBundle("/b");
  host.setFile("/b/n/c.md", "c");
  host.setFile("/other/x.md", "x");
  host.deleteFile("/b/n/c.md");
  expect(seen).toEqual([
    { root: "/b", dirs: ["/b/n"] },
    { root: "/b", dirs: ["/b/n"] },
  ]);
  host.watchError = "boom";
  await expect(host.watchBundle("/c")).rejects.toThrow("boom");
  expect(host.watching).toBeNull();
  await host.unwatchBundle();
  expect(host.watching).toBeNull();
});
