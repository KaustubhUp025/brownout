import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Diagnosis } from "../src/crew/diagnoserWorkflow.js";
import { findFixSurface } from "../src/diagnoser/fixSurface.js";
import { renderTask } from "../src/migrator/taskTemplate.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";

const SAVED = "runs/2026-12-18/diagnosis-KaustubhUp025-keep-a-changelog-08d0df5.llm.json";

/** The fix surface of a project with these dependencies, and what the registry was asked for. */
async function surface(component: string, devDependencies: Record<string, string>) {
  const request = vi.fn(async (_url: string) => new Response(JSON.stringify({ version: "9.8.7" })));
  vi.stubGlobal("fetch", request);
  const gh = new FakeGitHubClient({ "package.json": JSON.stringify({ devDependencies }, null, 2) }, "a".repeat(40));
  const result = await findFixSurface("owner/repo", "main", component, gh);
  return { result, asked: request.mock.calls.map(([url]) => url) };
}

const task = (component: string, result: object) => renderTask({ component, ...result } as Diagnosis);

describe("candidate package", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives commands for @playwright/test, not for @axe-core/playwright declared before it", async () => {
    const { result } = await surface("playwright", { "@axe-core/playwright": "^4.11.3", "@playwright/test": "^1.60.0" });
    const text = task("playwright", result);

    expect(text).toContain('npm install "@playwright/test@^9.8.7"');
    expect(text).not.toContain("@axe-core/playwright@");
    expect(text).toContain("**Candidate Version**: `9.8.7` of `@playwright/test`");
  });

  it("finds a project that declares only playwright-core", async () => {
    const { result, asked } = await surface("playwright", { "playwright-core": "^1.60.0" });

    expect(result.fixSurface).toMatchObject([{ path: "package.json", kind: "dependency" }]);
    expect(result.candidatePackage).toBe("playwright-core");
    expect(asked).toEqual(["https://registry.npmjs.org/playwright-core/latest"]);
  });

  it("gives the saved diagnosis, which names no package, the fixed examples", () => {
    const [saved] = JSON.parse(fs.readFileSync(SAVED, "utf8")) as Diagnosis[];
    const text = renderTask(saved);

    expect(text).toContain('npm install --save-dev "@playwright/test@^1.66.1"');
    expect(text).not.toContain("@axe-core/playwright@");
  });

  it("gives another component its own version", async () => {
    const { result } = await surface("is-number", { "is-number": "^6.0.0" });

    expect(result).toMatchObject({ candidatePackage: "is-number", candidateVersion: "9.8.7" });
    expect(task("is-number", result)).toContain('npm install "is-number@^9.8.7"');
  });

  it.each([
    ["playwright", { "@axe-core/playwright": "^4.11.3" }],
    ["is-number", { "@types/is-number": "^6.0.0" }]
  ])("asks the registry nothing when %s has no package to upgrade", async (component, devDependencies) => {
    const { result, asked } = await surface(component, devDependencies);

    expect(result.fixSurface.length).toBeGreaterThan(0);
    expect(asked).toEqual([]);
    expect(result).not.toHaveProperty("candidatePackage");
    expect(result).not.toHaveProperty("candidateVersion");
  });
});
