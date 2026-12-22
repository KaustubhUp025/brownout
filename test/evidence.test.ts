import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeEvidence } from "../src/evidence/command.js";
import type { GitHubClient } from "../src/github/gh.js";

let root: string;
const gh = {} as GitHubClient;
const options = () => ({ root, runs: "runs", out: "evidence", offline: true, gh });
const listing = (dir: string) => fs.readdirSync(dir).sort((a, b) => a.localeCompare(b));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-evidence-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("brownout evidence writes", () => {
  it("writes every schema file with the envelope, and the same bytes twice", async () => {
    const names = await writeEvidence(options());
    expect(names).toContain("summary.json");
    expect(names).toContain("tables.md");
    const matrix = JSON.parse(fs.readFileSync(path.join(root, "evidence", "matrix.json"), "utf8"));
    expect(Object.keys(matrix)).toEqual(["schemaVersion", "generatedAt", "generatedFrom", "records"]);
    expect(matrix.records).toEqual([]);
    const first = names.map((n) => fs.readFileSync(path.join(root, "evidence", n), "utf8"));
    await writeEvidence({ ...options(), out: "evidence2" });
    expect(names.map((n) => fs.readFileSync(path.join(root, "evidence2", n), "utf8"))).toEqual(first);
  });

  it("leaves --out as it was when a file write fails halfway", async () => {
    const out = path.join(root, "evidence");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "summary.json"), "old summary");
    fs.writeFileSync(path.join(out, "notes.txt"), "mine");
    let writes = 0;
    const write = (file: string, content: string) => {
      if (++writes === 3) throw new Error("disk full");
      fs.writeFileSync(file, content, "utf8");
    };
    await expect(writeEvidence({ ...options(), write })).rejects.toThrow("disk full");
    expect(listing(out)).toEqual(["notes.txt", "summary.json"]);
    expect(fs.readFileSync(path.join(out, "summary.json"), "utf8")).toBe("old summary");
    expect(listing(root)).toEqual(["evidence"]);
  });

  it("leaves --out as it was when a rename fails halfway", async () => {
    const out = path.join(root, "evidence");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "matrix.json"), "old matrix");
    fs.writeFileSync(path.join(out, "summary.json"), "old summary");
    const rename = fs.renameSync.bind(fs);
    let moves = 0;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from).includes(".tmp-") && ++moves === 3) throw new Error("rename refused");
      rename(from, to);
    });
    await expect(writeEvidence(options())).rejects.toThrow("rename refused");
    vi.restoreAllMocks();
    expect(listing(out)).toEqual(["matrix.json", "summary.json"]);
    expect(fs.readFileSync(path.join(out, "matrix.json"), "utf8")).toBe("old matrix");
    expect(fs.readFileSync(path.join(out, "summary.json"), "utf8")).toBe("old summary");
    expect(listing(root)).toEqual(["evidence"]);
  });

  it("does not create --out when the first run fails", async () => {
    const write = () => {
      throw new Error("no space");
    };
    await expect(writeEvidence({ ...options(), write })).rejects.toThrow("no space");
    expect(listing(root)).toEqual([]);
  });
});
