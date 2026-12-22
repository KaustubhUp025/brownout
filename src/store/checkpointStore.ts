import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { resolveInside } from "../util/safePath.js";

export interface CheckpointSaverOptions {
  stateDir?: string;
}

export interface SavedCheckpointData {
  workflowRunId?: string;
  checkpoint?: AgentWorkflowCheckpoint;
}

export class CheckpointStore {
  private stateDir: string;

  constructor(options?: CheckpointSaverOptions) {
    const rawDir = options?.stateDir ?? ".brownout-state";
    try {
      this.stateDir = resolveInside(process.cwd(), rawDir);
    } catch {
      this.stateDir = resolveInside(os.tmpdir(), rawDir);
    }
  }

  public getDir(): string {
    return this.stateDir;
  }

  private keyToFilename(key: string): string {
    return key.replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  public save(key: string, value: unknown): void {
    fs.mkdirSync(this.stateDir, { recursive: true });
    const safeKey = this.keyToFilename(key);
    const filePath = path.join(this.stateDir, `${safeKey}.json`);
    const tmpPath = path.join(
      this.stateDir,
      `${safeKey}.${Date.now()}.${Math.random().toString(36).substring(2, 8)}.tmp`
    );

    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  public load<T = SavedCheckpointData>(key: string): T | null {
    const safeKey = this.keyToFilename(key);
    const filePath = path.join(this.stateDir, `${safeKey}.json`);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const data = fs.readFileSync(filePath, "utf8");
    return JSON.parse(data) as T;
  }

  /** The last checkpoint saved under an Omega run key, or null when there is none. */
  public lastCheckpoint(runKey: string): { workflowRunId: string | null; checkpointId: string } | null {
    const saved = this.load(runKey);
    const checkpointId = saved?.checkpoint?.id;
    return checkpointId ? { workflowRunId: saved?.workflowRunId ?? null, checkpointId } : null;
  }

  /** Renames the saved state for a key, keeping it. Returns the new path, or undefined if there is none. */
  public archive(key: string, stamp: string): string | undefined {
    const filePath = path.join(this.stateDir, `${this.keyToFilename(key)}.json`);
    if (!fs.existsSync(filePath)) {
      return undefined;
    }
    const archivedPath = `${filePath.slice(0, -5)}.${stamp}.old`;
    fs.renameSync(filePath, archivedPath);
    return archivedPath;
  }

  public list(): string[] {
    if (!fs.existsSync(this.stateDir)) {
      return [];
    }
    const files = fs.readdirSync(this.stateDir);
    return files
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -5));
  }
}

export interface OmegaEvent {
  kind?: string;
  workflowRunId?: string;
  checkpoint?: unknown;
  superstep?: number;
  nodeId?: string;
}

export function omegaCheckpointSaver(store: CheckpointStore, key: string) {
  return (event: OmegaEvent) => {
    if (event?.kind === "workflow.checkpointed") {
      store.save(key, {
        workflowRunId: event.workflowRunId,
        checkpoint: event.checkpoint
      });
    }
  };
}
