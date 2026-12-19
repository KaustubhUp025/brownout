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

  if (mode === "exit-75") {
    process.exit(75);
  }

  if (mode === "exit-1") {
    console.error("Fatal agent error in fakeTirion");
    console.log(JSON.stringify({ exit_code: 1, exit_classification: "failed" }));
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
    console.log(JSON.stringify({
      exit_code: 0,
      exit_classification: "succeeded",
      session_id: "fake-tirion-session-999",
      final_text: '{"brownout":"no-forward-fix","reason":"No released version supports ubuntu-26.04"}'
    }));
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
        pkg.devDependencies["@playwright/test"] = "^1.61.0";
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

  const resultJson = {
    exit_code: 0,
    exit_classification: "succeeded",
    session_id: "fake-tirion-session-999",
    usage: {
      turn: {
        estimated_usd_micros: 4200
      }
    },
    final_text: (mode === "forbidden-runs-on" || mode === "forbidden-run-step")
      ? '{"brownout":"done","changed":[".github/workflows/ci.yml"],"summary":"Modified workflow in ci.yml"}'
      : '{"brownout":"done","changed":["package.json","package-lock.json"],"summary":"Upgraded @playwright/test to ^1.61.0"}'
  };

  console.log(JSON.stringify(resultJson));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
