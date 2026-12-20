#!/usr/local/bin/node
// The `npm` command inside the sandbox. Tirion's rules give the network to `npm install`, `ci`, `view`,
// `update` and their aliases with any flag and spec, and other npm commands need no rule, so this decides
// what really reaches npm. It refuses everything it does not know. The image keeps the real npm at REAL_NPM.
"use strict";

const { spawnSync } = require("node:child_process");

const REAL_NPM = "/usr/local/lib/node_modules/npm/bin/npm-cli.js";

// The names and aliases from npm's lib/utils/cmd-list.js. npm also accepts unlisted
// abbreviations of them; those are unknown here and so refused.
const INSTALL = new Set(["install", "add", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "isntall"]);
const CI = new Set(["ci", "clean-install", "ic", "install-clean", "isntall-clean"]);
const VIEW = new Set(["view", "v", "info", "show"]);
const OFFLINE = new Set([
  "explain", "why", "help", "hlep", "help-search", "ls", "list", "ll", "la", "pkg", "prefix", "query", "root",
  "run", "run-script", "rum", "urn", "test", "t", "tst", "start", "stop", "restart", "version", "verison"
]);
const INFO_FLAGS = new Set(["-v", "--version", "-h", "--help"]);

const INSTALL_FLAGS = new Set([
  "--save", "--no-save", "--save-dev", "--save-prod", "--save-optional", "--save-peer", "--save-exact",
  "--save-bundle", "-D", "-E", "--package-lock-only", "--ignore-scripts"
]);
const SAVE_PREFIXES = new Set(["^", "~"]);

// A name with an optional scope. No ":" or "\" anywhere, and no "/" outside the scope, so a
// spec cannot be a URL, a git repository, a GitHub shorthand, an alias or a path.
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const VERSION_RANGE_OR_TAG = /^[a-z0-9 .+*^~<>=|_-]+$/i;
// npm reads these endings as a local tarball.
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/i;

function isRegistrySpec(spec) {
  const at = spec.indexOf("@", 1);
  const name = at > 0 ? spec.slice(0, at) : spec;
  if (!PACKAGE_NAME.test(name) || TARBALL.test(name)) return false;
  if (at <= 0) return true;
  const version = spec.slice(at + 1);
  return VERSION_RANGE_OR_TAG.test(version) && !version.startsWith(".") && !TARBALL.test(version);
}

const allow = (args) => ({ allow: true, args });
const refuse = (reason) => ({ allow: false, reason });
const quote = (value) => JSON.stringify(value);

function decideInstall(command, rest) {
  const kept = [];
  let flagsEnded = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!flagsEnded && arg === "--") {
      // Dropped, so that the appended --ignore-scripts stays a flag. No spec may start with "-".
      flagsEnded = true;
      continue;
    }
    if (!flagsEnded && arg.startsWith("-")) {
      const equals = arg.indexOf("=");
      const flag = equals === -1 ? arg : arg.slice(0, equals);
      const value = equals === -1 ? undefined : arg.slice(equals + 1);
      if (flag === "--save-prefix") {
        const prefix = value ?? rest[++i];
        if (!SAVE_PREFIXES.has(prefix)) return refuse("--save-prefix accepts only ^ or ~");
        kept.push(...(value === undefined ? [flag, prefix] : [arg]));
        continue;
      }
      if (!INSTALL_FLAGS.has(flag) || (value !== undefined && (value !== "true" || !flag.startsWith("--")))) {
        return refuse(`flag ${quote(arg)} is not allowed for npm ${command}`);
      }
      // npm would read a following true, false or null as this flag's value.
      if (["true", "false", "null"].includes(rest[i + 1])) {
        return refuse(`flag ${quote(arg)} takes no value`);
      }
      kept.push(arg);
      continue;
    }
    if (command === "ci") return refuse("npm ci takes no package specs");
    if (!isRegistrySpec(arg)) {
      return refuse(`${quote(arg)} is not a registry package spec (name, @scope/name, name@version, range or tag)`);
    }
    kept.push(arg);
  }
  return allow([command, ...kept, "--ignore-scripts"]);
}

function decideView(argv) {
  let flagsEnded = false;
  let spec;
  for (const arg of argv.slice(1)) {
    if (!flagsEnded && arg === "--") {
      flagsEnded = true;
    } else if (arg.startsWith("-")) {
      if (flagsEnded || arg !== "--json") return refuse(`flag ${quote(arg)} is not allowed for npm view`);
    } else if (spec === undefined) {
      // Whatever follows the spec names fields to print.
      spec = arg;
      if (!isRegistrySpec(spec)) return refuse(`${quote(spec)} is not a registry package spec`);
    }
  }
  if (spec === undefined) return refuse("npm view needs a registry package spec");
  return allow([...argv]);
}

/** Takes the arguments after `npm`. Returns the arguments for the real npm, or why not. */
function decide(argv) {
  if (argv.length === 0) return allow([]);
  const [command, ...rest] = argv;
  if (command.startsWith("-")) {
    if (rest.length === 0 && INFO_FLAGS.has(command)) return allow([command]);
    return refuse(`put the command first; flag ${quote(command)} is not allowed before it`);
  }
  if (INSTALL.has(command)) return decideInstall("install", rest);
  if (CI.has(command)) return decideInstall("ci", rest);
  if (VIEW.has(command)) return decideView(argv);
  if (OFFLINE.has(command)) return allow([...argv]);
  // Reading configuration is local; `config set` and the rest are not allowed.
  if (command === "get" || ((command === "config" || command === "c") && ["get", "list", "ls"].includes(rest[0]))) {
    return allow([...argv]);
  }
  return refuse(`npm ${quote(command)} is not allowed in the sandbox`);
}

function main() {
  const decision = decide(process.argv.slice(2));
  if (!decision.allow) {
    process.stderr.write(`brownout npm guard: refused: ${decision.reason}\n`);
    process.exitCode = 1;
    return;
  }
  const child = spawnSync(process.execPath, [REAL_NPM, ...decision.args], { stdio: "inherit", shell: false });
  if (child.error) {
    process.stderr.write(`brownout npm guard: could not start npm: ${child.error.message}\n`);
  }
  process.exitCode = child.status ?? 1;
}

module.exports = { decide };

if (require.main === module) {
  main();
}
