// Only one night process may run: a lock file holding the process id.
import fs from "node:fs";
import path from "node:path";

export interface LockOptions {
  pid?: number;
  isAlive?: (pid: number) => boolean;
}

export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function tryCreate(file: string, pid: number): boolean {
  try {
    fs.writeFileSync(file, String(pid), { flag: "wx" });
    return true;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

const holderOf = (file: string) => Number.parseInt(fs.readFileSync(file, "utf8"), 10);

/** Moves a dead process's lock away. Puts it back if another process replaced it in the meantime. */
function removeStale(file: string, stalePid: number, pid: number): boolean {
  const aside = `${file}.${pid}.stale`;
  fs.renameSync(file, aside);
  const taken = holderOf(aside);
  if (!Object.is(taken, stalePid)) {
    fs.renameSync(aside, file);
    return false;
  }
  fs.rmSync(aside, { force: true });
  return true;
}

/** Takes the lock and returns the function that releases it. Throws while another live process holds it. */
export function acquireLock(file: string, options: LockOptions = {}): () => void {
  const { pid = process.pid, isAlive = processExists } = options;
  fs.mkdirSync(path.dirname(file), { recursive: true });

  if (!tryCreate(file, pid)) {
    const holder = holderOf(file);
    const alive = Number.isInteger(holder) && holder > 0 && holder !== pid && isAlive(holder);
    if (alive || !removeStale(file, holder, pid) || !tryCreate(file, pid)) {
      throw new Error(`Another night is running (process ${holder}). Lock file: ${file}`);
    }
  }

  return () => {
    if (fs.existsSync(file) && holderOf(file) === pid) fs.rmSync(file, { force: true });
  };
}
