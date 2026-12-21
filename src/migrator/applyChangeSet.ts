import fs from "node:fs";
import path from "node:path";
import { ChangeSet } from "../boundary/types.js";
import { Ledger } from "../store/ledger.js";
import { resolveInside } from "../util/safePath.js";
import { runGit } from "../util/exec.js";

export interface ApplyChangeSetOptions {
  cleanDir: string;
  changeSet: ChangeSet;
  regeneratedLockfile?: string;
  baseSha: string;
  sha7: string;
  component: string;
  to: string;
  runKey: string;
  tirionVersion?: string;
  tirionSessionId?: string;
  tier?: "auto" | "human-review";
  tierReasons?: string[];
  /** First line of the commit message; by default the one of the fix. */
  subject?: string;
  ledger?: Ledger;
}

export interface ApplyChangeSetResult {
  outcome: "done" | "no-change";
  headSha: string;
  changeSet: ChangeSet;
  appliedFiles: string[];
}

export async function applyChangeSet(
  options: ApplyChangeSetOptions
): Promise<ApplyChangeSetResult> {
  const {
    cleanDir,
    changeSet,
    regeneratedLockfile,
    baseSha,
    sha7,
    component,
    to,
    runKey,
    tirionVersion = "0.5.0.983",
    tirionSessionId = "unknown",
    tier = "auto",
    tierReasons = [],
    ledger
  } = options;

  const cleanDirGit = cleanDir.replace(/\\/g, "/");

  const appliedFiles: string[] = [];

  for (const [relPath, content] of Object.entries(changeSet.added)) {
    const absPath = resolveInside(cleanDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
    appliedFiles.push(relPath);
  }

  for (const [relPath, content] of Object.entries(changeSet.modified)) {
    const absPath = resolveInside(cleanDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
    appliedFiles.push(relPath);
  }

  for (const relPath of changeSet.deleted) {
    const absPath = resolveInside(cleanDir, relPath);
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
      appliedFiles.push(relPath);
    }
  }

  if (regeneratedLockfile) {
    const lockAbs = resolveInside(cleanDir, "package-lock.json");
    fs.writeFileSync(lockAbs, regeneratedLockfile, "utf8");
    if (!appliedFiles.includes("package-lock.json")) {
      appliedFiles.push("package-lock.json");
    }
  }

  const uniqueApplied = Array.from(new Set(appliedFiles));

  if (uniqueApplied.length === 0) {
    ledger?.append("apply_changeset", "no_change", { runKey });
    return {
      outcome: "no-change",
      headSha: baseSha,
      changeSet,
      appliedFiles: []
    };
  }

  await runGit(["add", "--", ...uniqueApplied], cleanDirGit);

  const reasonsText = tierReasons.length > 0 ? `\nTier-reasons: ${tierReasons.join(", ")}` : "";
  const subject = options.subject ?? `[brownout] fix ${component} for ${to} @ ${sha7}`;
  const commitMsg = `${subject}\n\nTier: ${tier}${reasonsText}\nGenerated-by: Tirion ${tirionVersion} (session ${tirionSessionId})\nBrownout-run: ${runKey}`;

  try {
    await runGit(
      [
        "-c",
        "core.hooksPath=",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=Brownout",
        "-c",
        "user.email=brownout@users.noreply.github.com",
        "commit",
        "--no-verify",
        "-m",
        commitMsg
      ],
      cleanDirGit
    );
  } catch (err: any) {
    const errStr = `${err?.stdout ?? ""} ${err?.stderr ?? ""} ${err?.message ?? ""}`;
    if (/nothing to commit|working tree clean/i.test(errStr)) {
      ledger?.append("apply_changeset", "no_change", { runKey });
      return {
        outcome: "no-change",
        headSha: baseSha,
        changeSet,
        appliedFiles: []
      };
    }
    throw err;
  }

  const { stdout: headShaOut } = await runGit(["rev-parse", "HEAD"], cleanDirGit);
  const headSha = headShaOut.trim();

  ledger?.append("apply_changeset", "completed", { cleanDir, headSha, tier, appliedFiles: uniqueApplied });

  return {
    outcome: "done",
    headSha,
    changeSet,
    appliedFiles: uniqueApplied
  };
}
