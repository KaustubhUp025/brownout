import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveInside } from "../src/util/safePath.js";

describe("resolveInside safePath validator", () => {
  it("allows relative paths inside baseDir", () => {
    const base = path.resolve("/tmp/base");
    const resolved = resolveInside(base, "sub/file.txt");
    expect(resolved).toBe(path.resolve("/tmp/base/sub/file.txt"));
  });

  it("allows baseDir itself", () => {
    const base = path.resolve("/tmp/base");
    const resolved = resolveInside(base, ".");
    expect(resolved).toBe(base);
  });

  it("rejects parent directory traversals (..)", () => {
    const base = path.resolve("/tmp/base");
    expect(() => resolveInside(base, "../other")).toThrow(/Path traversal denied/);
    expect(() => resolveInside(base, "sub/../../other")).toThrow(/Path traversal denied/);
  });

  it("rejects absolute paths outside baseDir", () => {
    const base = path.resolve("/tmp/base");
    const outside = path.resolve("/etc/passwd");
    expect(() => resolveInside(base, outside)).toThrow(/Path traversal denied/);
  });

  it("rejects prefix tricks (/tmp/foo vs /tmp/foobar)", () => {
    const base = path.resolve("/tmp/foo");
    const trick = path.resolve("/tmp/foobar/file.txt");
    expect(() => resolveInside(base, trick)).toThrow(/Path traversal denied/);
  });

  it("works with os.tmpdir()", () => {
    const tmp = os.tmpdir();
    const child = path.join(tmp, "brownout-test-dir");
    expect(resolveInside(tmp, child)).toBe(path.resolve(child));
  });

  if (process.platform === "win32") {
    it("handles Windows drive letter and backslash paths", () => {
      const base = "C:\\tmp\\base";
      expect(resolveInside(base, "sub\\file.txt")).toBe(path.resolve("C:\\tmp\\base\\sub\\file.txt"));
      expect(() => resolveInside(base, "D:\\tmp\\file.txt")).toThrow(/Path traversal denied/);
    });
  }
});
