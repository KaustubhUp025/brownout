import fs from "node:fs";
import { ChangeSet } from "./types.js";
import { resolveInside, safeReadFile } from "../util/safePath.js";

export interface CheckSecretsResult {
  violations: string[];
}

const SECRET_PATTERNS = [
  /ghp_[a-zA-Z0-9]{20,}/,
  /gho_[a-zA-Z0-9]{20,}/,
  /github_pat_[a-zA-Z0-9_]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z-_]{35}/,
  /sk-ant-[A-Za-z0-9_-]{8,}/,
  /xox[bp]-[0-9a-zA-Z-]+/,
  /hooks\.slack\.com\/services\//,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/
];

// npm's own checksums are high-entropy but not secrets. The agent's lockfile is discarded and
// regenerated from the approved package.json, so text hidden here never reaches the pull request.
const NPM_INTEGRITY_LINE = /^\s*"integrity": "sha512-[A-Za-z0-9+/]{86}==",?$/;

export function calculateEntropy(str: string): number {
  if (!str) return 0;
  const len = str.length;
  const freqs: Record<string, number> = {};
  for (let i = 0; i < len; i++) {
    const char = str[i];
    freqs[char] = (freqs[char] || 0) + 1;
  }
  let entropy = 0;
  for (const char in freqs) {
    const p = freqs[char] / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function checkSecretRules(
  changeSet: ChangeSet,
  snapshotDir: string
): CheckSecretsResult {
  const violations: string[] = [];

  const filesToCheck = [
    ...Object.keys(changeSet.added),
    ...Object.keys(changeSet.modified)
  ];

  for (const file of filesToCheck) {
    const content = changeSet.added[file] ?? changeSet.modified[file] ?? "";
    let snapLinesSet = new Set<string>();

    if (changeSet.modified[file] !== undefined) {
      try {
        const snapAbs = resolveInside(snapshotDir, file);
        if (fs.existsSync(snapAbs)) {
          const snapLines = safeReadFile(snapAbs).split(/\r?\n/);
          snapLinesSet = new Set(snapLines);
        }
      } catch (err: unknown) {
        snapLinesSet = new Set();
      }
    }

    const curLines = content.split(/\r?\n/);

    for (let i = 0; i < curLines.length; i++) {
      const line = curLines[i];
      if (snapLinesSet.has(line)) continue;

      for (const pattern of SECRET_PATTERNS) {
        if (pattern.test(line)) {
          violations.push(`Secret pattern detected in line ${i + 1} of '${file}'.`);
          break;
        }
      }

      // Only the entropy check is skipped, and only for the root lockfile's checksum lines.
      if (file === "package-lock.json" && NPM_INTEGRITY_LINE.test(line)) continue;

      // Check high entropy tokens (base64 or hex tokens > 35 chars with entropy > 4.5)
      const tokens = line.split(/[\s"',;=]+/);
      for (const token of tokens) {
        if (token.length >= 35 && /^[a-zA-Z0-9+/_-]+$/.test(token)) {
          const entropy = calculateEntropy(token);
          if (entropy >= 4.5) {
            violations.push(`High-entropy secret candidate detected in line ${i + 1} of '${file}'.`);
            break;
          }
        }
      }
    }
  }

  return { violations };
}
