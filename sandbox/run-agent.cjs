#!/usr/local/bin/node
// Runs Tirion in the sandbox and adds one line about the run to stderr: what the event stream does not say,
// such as the exit classification and the refused command. Root owns this file; the host trusts none of the line.
"use strict";

const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FINAL_TEXT_LIMIT = 4000;
const COMMAND_LIMIT = 500;

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function lastToolCall(file) {
  const lines = readText(file).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const record = lines[i].includes('"tool_call"') ? parseJson(lines[i]) : undefined;
    if (record?.kind === "tool_call") return record;
  }
  return undefined;
}

/** The command of the last tool call in the session's log: the one that was refused. */
function refusedCommand(tirionHome, sessionId) {
  if (!tirionHome || !/^[\w-][\w.-]*$/.test(sessionId)) return undefined;
  const workspaces = path.join(tirionHome, "workspaces");
  let names = [];
  try {
    names = fs.readdirSync(workspaces);
  } catch {
    return undefined;
  }
  for (const name of names) {
    const call = lastToolCall(path.join(workspaces, name, "state", "sessions", sessionId, "events.jsonl"));
    const command = call?.payload?.arguments?.command;
    if (typeof command === "string") return command.slice(0, COMMAND_LIMIT);
  }
  return undefined;
}

/** What is missing or unreadable is left out. */
function buildReport(resultFile, tirionHome) {
  const result = parseJson(readText(resultFile));
  const report = {};
  const text = (value) => (typeof value === "string" ? value : undefined);
  report.exitClassification = text(result?.exit_classification);
  report.sessionId = text(result?.session_id);
  report.finalText = text(result?.final_text)?.slice(-FINAL_TEXT_LIMIT);
  const cost = result?.usage?.turn?.estimated_usd_micros ?? result?.usage?.session?.estimated_usd_micros;
  if (typeof cost === "number") report.costMicros = cost;
  if (report.exitClassification === "permission_fail" && report.sessionId) {
    report.refusedCommand = refusedCommand(tirionHome, report.sessionId);
  }
  // Drops the fields that are undefined.
  return JSON.parse(JSON.stringify(report));
}

function writeReport(resultFile) {
  try {
    const report = buildReport(resultFile, process.env.TIRION_HOME);
    process.stderr.write(`\nBROWNOUT_REPORT ${JSON.stringify(report)}\n`);
  } catch {
    // The report never changes how the run ends.
  }
}

/** Runs `bin` with `args` and a result file, and resolves with its exit code. */
function run(bin, args) {
  const resultFile = path.join(os.tmpdir(), `brownout-result-${randomUUID()}.json`);
  const child = spawn(bin, [...args, "--result-file", resultFile], { stdio: "inherit", shell: false });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));

  return new Promise((resolve) => {
    let ended = false;
    const end = (code) => {
      if (ended) return;
      ended = true;
      writeReport(resultFile);
      resolve(code);
    };
    child.on("error", (error) => {
      process.stderr.write(`brownout: could not run ${bin}: ${error.message}\n`);
      end(127);
    });
    child.on("exit", (code, signal) => end(code ?? 128 + (os.constants.signals[signal] ?? 0)));
  });
}

module.exports = { buildReport, run };

if (require.main === module) {
  run("tirion", process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
