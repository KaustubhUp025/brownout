// Ledgers and reports are published, so the local folders in them are replaced by short names.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface Rule {
  pattern: RegExp;
  name: string;
}

/** A folder name must not continue here: a separator, the end, punctuation or a sentence's full stop follows. */
const SEGMENT_END = String.raw`(?=$|[\\/\s"'\x60<>|:;,)\]}?*]|\.(?:$|[\s"'\x60<>|:;,)\]}]))`;

/** The folder as given and as the file system spells it (a symbolic link, or a Windows short name). */
function spellings(dir: string): string[] {
  const names = [path.resolve(dir)];
  try {
    names.push(fs.realpathSync.native(dir));
  } catch {
    // A folder that is gone has only the one spelling.
  }
  return [...new Set(names)].sort((a, b) => b.length - a.length);
}

function rule(dir: string, name: string): Rule[] {
  // Replacing a file system root would rewrite every path.
  if (path.parse(dir).root === dir) return [];
  const [first, ...rest] = dir.split(/[\\/]+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // A leading slash is matched once, so that `file:///home/...` keeps the slashes of the URL.
  const body = first === "" ? `[\\\\/]${rest.join("[\\\\/]+")}` : [first, ...rest].join("[\\\\/]+");
  const flags = process.platform === "win32" ? "giu" : "gu";
  return [{ pattern: new RegExp(`(?<![\\p{L}\\p{N}_.~-])${body}${SEGMENT_END}`, flags), name }];
}

/** The working directory first, then the temp directory, then the home directory, which usually holds both. */
function rules(): Rule[] {
  const folders: Array<[string, string]> = [
    [process.cwd(), "."],
    [os.tmpdir(), "<tmp>"],
    [os.homedir(), "~"]
  ];
  return folders.flatMap(([dir, name]) => spellings(dir).flatMap((spelling) => rule(spelling, name)));
}

const apply = (text: string, list: Rule[]) => list.reduce((out, { pattern, name }) => out.replace(pattern, () => name), text);

export function hideLocalPaths(text: string): string {
  return apply(text, rules());
}

/** A copy of `data` as JSON would hold it, with the local folders replaced in every string. */
export function hideLocalPathsInData(data: unknown): unknown {
  const json = JSON.stringify(data);
  if (json === undefined) return data;
  const list = rules();
  return JSON.parse(json, (_key, value) => (typeof value === "string" ? apply(value, list) : value));
}
