// Ledgers and reports are published, so the local folders in them are replaced by short names.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Folder = [dir: string, name: string];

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
  // A leading separator is one slash, so that `file:///home/...` keeps the slashes of the URL, or a whole run of
  // backslashes, as JSON escaping doubles them. A match may not start partway through such a run.
  const body = first === "" ? `(?:/|(?<!\\\\)\\\\+)${rest.join("[\\\\/]+")}` : [first, ...rest].join("[\\\\/]+");
  const flags = process.platform === "win32" ? "giu" : "gu";
  return [{ pattern: new RegExp(`(?<![\\p{L}\\p{N}_.~-])${body}${SEGMENT_END}`, flags), name }];
}

/** The working directory first, then the temp directory, then the home directory, which usually holds both. */
function localFolders(): Folder[] {
  const folders: Folder[] = [
    [process.cwd(), "."],
    [os.tmpdir(), "<tmp>"],
    [os.homedir(), "~"]
  ];
  return folders.flatMap(([dir, name]) => spellings(dir).map((spelling): Folder => [spelling, name]));
}

const rules = (folders = localFolders()) => folders.flatMap(([dir, name]) => rule(dir, name));

const apply = (text: string, list: Rule[]) => list.reduce((out, { pattern, name }) => out.replace(pattern, () => name), text);

/** `folders` stands in for this machine's own, so that the tests can check a POSIX folder on every system. */
export function hideLocalPaths(text: string, folders?: Folder[]): string {
  return apply(text, rules(folders));
}

/** A path for a result file: relative to the working directory with `/`, or with its local folder hidden. */
export function portablePath(file: string): string {
  const absolute = path.resolve(file);
  const relative = path.relative(process.cwd(), absolute);
  const outside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return (outside ? hideLocalPaths(absolute) : relative).replace(/\\/g, "/");
}

/** Turns the short names of `portablePath` back into folders; any other path is returned as it is. */
export function openablePath(file: string): string {
  const match = /^(<tmp>|~)(?=$|[\\/])(.*)$/s.exec(file);
  return match ? path.join(match[1] === "~" ? os.homedir() : os.tmpdir(), match[2]) : file;
}

/** A copy of `data` as JSON would hold it, with the local folders replaced in every string. */
export function hideLocalPathsInData(data: unknown): unknown {
  const json = JSON.stringify(data);
  if (json === undefined) return data;
  const list = rules();
  return JSON.parse(json, (_key, value) => (typeof value === "string" ? apply(value, list) : value));
}
