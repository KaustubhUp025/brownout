import { describe, expect, it, vi } from "vitest";
import { findOldToolVersion, imageBuildDate, newestReleaseBefore } from "../src/diagnoser/oldToolVersion.js";

const TS = "2026-12-22T06:41:27.8011287Z ";
const REAL_LOG = [
  "##[group]Runner Image Provisioner",
  "Hosted Compute Agent",
  "Version: 20261111.635",
  "Commit: abc",
  "##[endgroup]",
  "##[group]Runner Image",
  "Image: ubuntu-24.04",
  "Version: 20261129.29.1",
  "Included Software: https://github.com/actions/runner-images/blob/ubuntu24/20261129.29/images/ubuntu/Ubuntu2404-Readme.md"
]
  .map((line) => `${TS}${line}`)
  .join("\n");

const REGISTRY = {
  versions: {
    "5.9.9": {},
    "6.0.3": {},
    "7.0.0-beta.1": {},
    "7.0.1": { deprecated: "do not use" },
    "7.0.2": {},
    "7.0.3": {},
    "7.1.2": {}
  },
  time: {
    "5.9.9": "2026-11-01T00:00:00.000Z",
    "6.0.3": "2026-04-16T09:00:00.000Z",
    "7.0.0-beta.1": "2026-06-01T00:00:00.000Z",
    "7.0.1": "2026-07-01T00:00:00.000Z",
    "7.0.2": "2026-07-08T09:00:00.000Z",
    "7.0.3": "2026-11-29T10:00:00.000Z",
    "7.0.9": "2026-08-01T00:00:00.000Z",
    "7.1.2": "2026-12-17T09:00:00.000Z"
  }
};

describe("imageBuildDate", () => {
  it("takes the version line directly after the image line, never the runner's own", () => {
    expect(imageBuildDate(REAL_LOG, "ubuntu-24.04")).toEqual({ date: "2026-11-29", version: "20261129.29.1" });
    expect(imageBuildDate(REAL_LOG.replaceAll(TS, ""), "ubuntu-24.04")?.version).toBe("20261129.29.1");
    expect(imageBuildDate("Image: ubuntu-24.04\nVersion: 20261129.29", "ubuntu-24.04")).toEqual({ date: "2026-11-29", version: "20261129.29" });
  });

  it.each([
    ["another label", REAL_LOG.replace("Image: ubuntu-24.04", "Image: ubuntu-22.04")],
    ["a label that only starts the same", REAL_LOG.replace("Image: ubuntu-24.04", "Image: ubuntu-24.04-arm")],
    ["no image line", "Version: 20261111.635\nsomething"],
    ["no date after the image line", "Image: ubuntu-24.04\nSomething else\nVersion: 20261129.29.1"],
    ["a line in between", "Image: ubuntu-24.04\nOS: x\nVersion: 20261129.29.1"],
    ["no real calendar date", "Image: ubuntu-24.04\nVersion: 20261332.1.1"],
    ["February 30", "Image: ubuntu-24.04\nVersion: 20260230.1.1"],
    ["a version that is no date", "Image: ubuntu-24.04\nVersion: 1.2.3"],
    ["two image lines", `${REAL_LOG}\nImage: ubuntu-24.04\nVersion: 20261201.1.1`],
    ["an image line only after line 200", `${"filler\n".repeat(200)}Image: ubuntu-24.04\nVersion: 20261129.29.1`],
    ["an empty log", ""]
  ])("gives undefined for %s", (_name, log) => {
    expect(imageBuildDate(log, "ubuntu-24.04")).toBeUndefined();
  });

  it("does not let a line after line 200 pose as a second image line", () => {
    const log = `${REAL_LOG}\n${"filler\n".repeat(200)}Image: ubuntu-24.04\nVersion: 20270101.1.1`;
    expect(imageBuildDate(log, "ubuntu-24.04")?.version).toBe("20261129.29.1");
  });
});

describe("newestReleaseBefore", () => {
  it("the image day 2026-11-29 gives 7.0.2: pre-releases, deprecated versions, a release on that day and later ones are skipped", () => {
    expect(newestReleaseBefore(REGISTRY, "2026-11-29")).toBe("7.0.2");
  });

  it("takes the highest version by number, not the latest by date", () => {
    expect(newestReleaseBefore(REGISTRY, "2026-11-29")).toBe("7.0.2");
    expect(newestReleaseBefore(REGISTRY, "2026-12-30")).toBe("7.1.2");
  });

  it("gives the release before 00:00 UTC of the day only", () => {
    expect(newestReleaseBefore(REGISTRY, "2026-07-08")).toBe("6.0.3");
    expect(newestReleaseBefore(REGISTRY, "2026-07-09")).toBe("7.0.2");
    expect(newestReleaseBefore(REGISTRY, "2026-04-16")).toBeUndefined();
  });

  it("skips a version that is not in `versions`, and one without a valid time", () => {
    expect(newestReleaseBefore(REGISTRY, "2026-12-30")).not.toBe("7.0.9");
    const noTime = { versions: { "7.0.2": {} }, time: { "7.0.2": "not a date" } };
    expect(newestReleaseBefore(noTime, "2026-12-30")).toBeUndefined();
    expect(newestReleaseBefore({ versions: { "7.0.2": {} }, time: {} }, "2026-12-30")).toBeUndefined();
  });

  it.each([["null", null], ["a string", "x"], ["no versions", { time: {} }], ["no time", { versions: {} }], ["an array", []]])(
    "gives undefined for %s",
    (_name, document) => {
      expect(newestReleaseBefore(document, "2026-11-29")).toBeUndefined();
    }
  );

  it("gives undefined for a date that is not yyyy-mm-dd", () => {
    expect(newestReleaseBefore(REGISTRY, "latest")).toBeUndefined();
  });
});

describe("findOldToolVersion", () => {
  const REPO = "owner/dba-master";
  const OLD = { conclusion: "success", url: `https://github.com/${REPO}/actions/runs/41/job/77` };
  const answer = (body: unknown, init?: ResponseInit) => vi.fn(async () => new Response(JSON.stringify(body), init));
  const ghWith = (log: string | Error) =>
    ({
      getJobLog: vi.fn(async () => {
        if (log instanceof Error) throw log;
        return log;
      })
    });

  it("finds 7.0.2 for image 20261129.29.1, from the log of the old job and the registry", async () => {
    const gh = ghWith(REAL_LOG);
    const fetchFn = answer(REGISTRY);
    const found = await findOldToolVersion(REPO, OLD, "ubuntu-24.04", gh, fetchFn as unknown as typeof fetch);

    expect(found).toEqual({ version: "7.0.2", imageVersion: "20261129.29.1" });
    expect(gh.getJobLog).toHaveBeenCalledWith(REPO, 77);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toBe("https://registry.npmjs.org/typescript");
  });

  it.each([
    ["no old job", null, REAL_LOG],
    ["an old job that failed", { ...OLD, conclusion: "failure" }, REAL_LOG],
    ["an old job without a conclusion", { ...OLD, conclusion: null }, REAL_LOG],
    ["a URL of another repository", { ...OLD, url: "https://github.com/other/repo/actions/runs/41/job/77" }, REAL_LOG],
    ["a URL without a job id", { ...OLD, url: `https://github.com/${REPO}/actions/runs/41` }, REAL_LOG],
    ["a log that cannot be read", OLD, new Error("HTTP 404")],
    ["a log without the image line", OLD, "nothing"]
  ])("gives a reason and never asks the registry for %s", async (_name, job, log) => {
    const fetchFn = answer(REGISTRY);
    const found = await findOldToolVersion(REPO, job, "ubuntu-24.04", ghWith(log), fetchFn as unknown as typeof fetch);

    expect(found).toEqual({ reason: expect.any(String) });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    ["an HTTP error", () => answer({}, { status: 503 })],
    ["a document that is no JSON", () => vi.fn(async () => new Response("<html>", { status: 200 }))],
    ["a network failure", () => vi.fn(async () => Promise.reject(new Error("offline")))],
    ["a redirect to another host", () => vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://evil.example/typescript" } }))],
    ["a redirect with no location", () => vi.fn(async () => new Response(null, { status: 302 }))],
    ["a document declared larger than 40 MB", () => answer(REGISTRY, { headers: { "content-length": String(41 * 1024 * 1024) } })],
    ["no release before the image date", () => answer({ versions: { "7.1.2": {} }, time: { "7.1.2": "2026-12-17T09:00:00.000Z" } })]
  ])("gives a reason, never `latest`, for %s", async (_name, make) => {
    const found = await findOldToolVersion(REPO, OLD, "ubuntu-24.04", ghWith(REAL_LOG), make() as unknown as typeof fetch);

    expect(found).toEqual({ reason: expect.any(String) });
  });

  it("follows a redirect inside the registry's own host", async () => {
    let calls = 0;
    const fetchFn = vi.fn(async () => {
      calls++;
      return calls === 1
        ? new Response(null, { status: 301, headers: { location: "/typescript/" } })
        : new Response(JSON.stringify(REGISTRY), { status: 200 });
    });
    const found = await findOldToolVersion(REPO, OLD, "ubuntu-24.04", ghWith(REAL_LOG), fetchFn as unknown as typeof fetch);

    expect(found).toMatchObject({ version: "7.0.2" });
  });

  it("asks without following redirects by itself", async () => {
    const fetchFn = answer(REGISTRY);
    await findOldToolVersion(REPO, OLD, "ubuntu-24.04", ghWith(REAL_LOG), fetchFn as unknown as typeof fetch);

    expect((fetchFn.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: "manual" });
  });
});
