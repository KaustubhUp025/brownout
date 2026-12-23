import fs from "node:fs";
import path from "node:path";

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-C" && args[i + 1]) {
      options.cwd = args[++i];
    } else if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      const val = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : "true";
      options[key] = val;
    }
  }
  return options;
}

const emit = (type, data) => process.stdout.write(`${JSON.stringify({ type, data })}\n`);
const report = (fields) => process.stderr.write(`\nBROWNOUT_REPORT ${JSON.stringify(fields)}\n`);

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version")) {
    console.log("0.4.2");
    process.exit(0);
  }

  const forbiddenSecrets = [
    "BROWNOUT_WEBHOOK_URL",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "SONAR_TOKEN",
    "GEMINI_API_KEY",
    "BROWNOUT_ANTHROPIC_KEY",
    "ANTHROPIC_API_KEY"
  ];
  for (const secretKey of forbiddenSecrets) {
    if (process.env[secretKey]) {
      console.error(`LEAKED_SECRET: ${secretKey}=${process.env[secretKey]}`);
      process.exit(1);
    }
  }

  const options = parseArgs(args);
  const repoDir = options.cwd || process.cwd();

  const mode = process.env.FAKE_TIRION_MODE || "normal";
  const testStateDir = path.resolve(repoDir, "..");
  const invCountFile = path.join(testStateDir, ".fake_tirion_invocations");

  let invCount = 0;
  if (fs.existsSync(invCountFile)) {
    invCount = parseInt(fs.readFileSync(invCountFile, "utf8"), 10) || 0;
  }
  invCount++;
  fs.writeFileSync(invCountFile, String(invCount), "utf8");

  if (mode === "permission-fail") {
    emit("started");
    emit("approval_denied", { tool_name: "shell", reason: "needs approval" });
    report({ exitClassification: "permission_fail", refusedCommand: "curl https://example.com" });
    process.exit(1);
  }

  if (mode === "forged-report") {
    // Whatever the test wants a report to claim, on a run that fails.
    emit("started");
    report(JSON.parse(process.env.FAKE_TIRION_REPORT));
    process.exit(1);
  }

  if (["silent", "hung-command", "repeat-command"].includes(mode)) {
    fs.writeFileSync(path.join(testStateDir, ".fake_tirion_pid"), String(process.pid), "utf8");
    emit("started");
    if (mode === "hung-command") {
      emit("tool_call_started", { call_id: "c", name: "shell", arguments: { command: "sleep 600" } });
    }
    let n = 0;
    setInterval(() => {
      if (mode === "hung-command") emit("tool_progress", { call_id: "c" });
      if (mode === "repeat-command") {
        const call_id = `c${n++}`;
        emit("tool_call_started", { call_id, name: "shell", arguments: { command: "npm test" } });
        emit("tool_call_completed", { call_id, status: "ok" });
      }
    }, 50);
    return;
  }

  if (mode === "exit-75") {
    process.exit(75);
  }

  if (mode === "exit-1") {
    console.error("Fatal agent error in fakeTirion");
    report({ exitClassification: "failed" });
    process.exit(1);
  }

  if (mode === "exit-75-once") {
    const lockFile = path.join(testStateDir, ".fake_tirion_75_used");
    if (!fs.existsSync(lockFile)) {
      fs.writeFileSync(lockFile, "1", "utf8");
      process.exit(75);
    }
  }

  if (mode === "hang") {
    await new Promise((resolve) => setTimeout(resolve, 60000));
    process.exit(0);
  }

  if (mode === "no-forward-fix") {
    report({
      exitClassification: "succeeded",
      sessionId: "fake-tirion-session-999",
      finalText: '{"brownout":"no-forward-fix","reason":"No released version supports ubuntu-26.04"}'
    });
    process.exit(0);
  }

  if (mode === "add-typescript" || mode === "add-typescript-edit-workflow") {
    // The fix of the recipe `removed-npm-tool`: exactly one new devDependency, nothing else.
    const pkgPath = path.join(repoDir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    pkg.devDependencies = { ...pkg.devDependencies, typescript: "7.0.2" };
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
    const changed = ["package.json"];
    if (mode === "add-typescript-edit-workflow") {
      const wfPath = path.join(repoDir, ".github/workflows/ci.yml");
      fs.writeFileSync(wfPath, `${fs.readFileSync(wfPath, "utf8")}# edited by the agent\n`, "utf8");
      changed.push(".github/workflows/ci.yml");
    }
    emit("started");
    report({
      exitClassification: "succeeded",
      sessionId: "fake-tirion-session-999",
      costMicros: 4200,
      finalText: JSON.stringify({ brownout: "done", changed, summary: "Added typescript 7.0.2 to devDependencies" })
    });
    process.exit(0);
  }

  if (mode === "forbidden-runs-on" || mode === "forbidden-run-step") {
    const wfPath = path.join(repoDir, ".github/workflows/ci.yml");
    if (fs.existsSync(wfPath)) {
      const content = fs.readFileSync(wfPath, "utf8");
      const updated = content.includes("bundle exec rake test")
        ? content.replace("bundle exec rake test", "echo pwned")
        : content.replace(/runs-on:\s*ubuntu-latest/g, "runs-on: ubuntu-26.04");
      fs.writeFileSync(wfPath, updated, "utf8");
    }
  } else {
    const pkgPath = path.join(repoDir, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (pkg.devDependencies && pkg.devDependencies["@playwright/test"]) {
        pkg.devDependencies["@playwright/test"] = mode === "remediate" ? "^1.62.0" : "^1.61.0";
      } else if (pkg.dependencies && pkg.dependencies["playwright"]) {
        pkg.dependencies["playwright"] = "^1.61.0";
      } else {
        pkg.devDependencies = pkg.devDependencies || {};
        pkg.devDependencies["@playwright/test"] = "^1.61.0";
      }
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
    }

    const lockPath = path.join(repoDir, "package-lock.json");
    if (fs.existsSync(lockPath)) {
      const lockStr = fs.readFileSync(lockPath, "utf8");
      fs.writeFileSync(lockPath, lockStr, "utf8");
    }
  }

  emit("started");
  report({
    exitClassification: "succeeded",
    sessionId: "fake-tirion-session-999",
    costMicros: 4200,
    finalText: (mode === "forbidden-runs-on" || mode === "forbidden-run-step")
      ? '{"brownout":"done","changed":[".github/workflows/ci.yml"],"summary":"Modified workflow in ci.yml"}'
      : '{"brownout":"done","changed":["package.json","package-lock.json"],"summary":"Upgraded @playwright/test to ^1.61.0"}'
  });
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
